/**
 * The session's vault positions: the positions engine over this browser's account, L1 and
 * database. The engine builds routes, tracks burns and derives each move's state; this file only
 * gives it the account's L2 side and runs each burn as one user operation.
 */
import {
  WalletError,
  createPositionMoves,
  derivePositionMoveSalts,
  openPositions,
  positionYields,
  sdkVaultRoutes,
} from "@obsidion/front-core/positions"
import type {
  Database,
  PositionCatalog,
  PositionFigures,
  PositionMoveRecord,
  PositionMoves,
  PositionsAccount,
  PositionsService,
} from "@obsidion/front-core/positions"
import { resource } from "@obsidion/front-core"
import type { Resource, Store, Withdrawals } from "@obsidion/front-core"
import {
  VAULT_CONVERSIONS,
  nextOperationId,
  readExecutorSubsidy,
  recoverVaultMoveBurns,
} from "@obsidion/sdk"
import type { ContractService, ObsidionAccount, ObsidionWallet, TokenService } from "@obsidion/sdk"
import { PlainWithdrawalSubsidyAbi } from "@oxide/l1-contracts"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { Address } from "viem"
import { getConfig } from "../../config/env"
import { getOxideDeployment, getOxideTuple, l1PublicClient } from "../../config/oxideTuple"
import { runOperation } from "../operations/operations"
import { claimSponsorContext } from "../registration/claimSponsorship"
import { RAIL_REGISTERED } from "../registration/rails"
import { l2TokenService } from "../token/l2TokenService"
import { portalDomain, teeSignerOfToken } from "../token/oxideToken"
import { noteSponsoredMine, ownSwapRecoverer, withdrawalOptions } from "../withdraw/withdrawGateway"
import { moveSummary } from "./savingsGateway"

const RETRY = { baseMs: 30_000, maxMs: 30_000 }

/** Whether a deployment position other than Sky's escrow is in the catalog. */
export const hasVaultPositions = (catalog: PositionCatalog | undefined): boolean =>
  !!catalog?.all.some((position) => position.kind !== "sky")

export interface PositionsSessionDeps {
  db: Database
  withdrawals: Withdrawals
  catalog: Resource<PositionCatalog>
  wallet: Resource<ObsidionWallet>
  account: Resource<ObsidionAccount>
  token: Resource<TokenService>
  contractService: Resource<ContractService>
  /** Where the figures task writes. */
  figures: Store<PositionFigures>
  /** The account's master secret; undefined while the key is locked. */
  secretKey(): Promise<Fr | undefined>
  /** Reads the balances again: a claim moves them with no `Transfer` event. */
  refreshBalance(): Promise<void>
  wakeTracker(): void
}

/** The account's L2 side: sponsored burns as user operations, and claims of the route's deposits. */
function browserAccount(
  ready: {
    wallet: ObsidionWallet
    account: ObsidionAccount
    contractService: ContractService
    /** The session's Main token, wired with its co-signer. */
    main: TokenService
  },
  keys: {
    secret: Parameters<typeof derivePositionMoveSalts>[0]
    recoveryAccount: Address
    mainPortal: string
  },
  refreshBalance: () => Promise<void>,
): PositionsAccount {
  const { wallet, account, main } = ready
  const mainToken = main.tokenAddressOrNull?.toString().toLowerCase()
  const tokens = new Map<string, Promise<TokenService>>()
  const tokenOf = (l2Token: string) => {
    const key = l2Token.toLowerCase()
    if (key === mainToken) return Promise.resolve(main)
    let token = tokens.get(key)
    if (!token) {
      token = l2TokenService(wallet, account, l2Token)
      tokens.set(key, token)
      token.catch(() => tokens.delete(key))
    }
    return token
  }
  return {
    address: account.getAddress(),
    networkId: wallet.networkId,
    recoveryAccount: keys.recoveryAccount,
    salts: (nonce) => derivePositionMoveSalts(keys.secret, nonce),
    balance: async (bridge) => (await tokenOf(bridge.l2Token)).getBalance(),
    burn: (burn, onTxHash) => {
      const { source, amount, multiStep } = burn
      const out = source.portal.toLowerCase() !== keys.mainPortal.toLowerCase()
      const summary = moveSummary(out ? "out" : "in", amount)
      return runOperation({ operationId: burn.operationId, flow: "savings", summary }, async () => {
        const token = await tokenOf(source.l2Token)
        // A burn out of a position needs its co-signer; Main's token has its own.
        if (out) token.setTeeSigner(await teeSignerOfToken(source.l2Token))
        const sponsor = await claimSponsorContext(ready, RAIL_REGISTERED)
        const sent = await token.exitToL1PrivateSponsored(
          multiStep.operation.executor,
          amount.toString(),
          sponsor,
          {
            operationId: burn.operationId,
            userAccount: account,
            useRawAmount: true,
            withdrawal: { ...withdrawalOptions(source.tuple), multiStep },
            onTxHash,
          },
        )
        noteSponsoredMine(ready, sponsor, "move")
        return { txHash: sent.txHash, blockNumber: sent.blockNumber }
      })
    },
    async claim(bridge, deposit) {
      await (
        await tokenOf(bridge.l2Token)
      ).ensureSweptDeposit({
        inboxIndex: deposit.inboxIndex,
        amount: deposit.amount,
        recipient: account.getAddress(),
        sharedSecretSalt: deposit.secret,
      })
      await refreshBalance()
    },
    async moveBurns(bridge) {
      // Reading the token's events syncs it, which needs its immutables in this PXE.
      await (await tokenOf(bridge.l2Token)).getTokenContract()
      const portal = await portalDomain(bridge.portal as Address)
      return recoverVaultMoveBurns({ wallet, portal, owner: account.getAddress() })
    },
  }
}

/** The ETH/USD feed Main's withdrawal subsidy prices relayer tips with. */
async function ethUsdFeed(executor: Address): Promise<Address> {
  const client = l1PublicClient(getConfig())
  return client.readContract({
    address: await readExecutorSubsidy(client, executor),
    abi: PlainWithdrawalSubsidyAbi,
    functionName: "PRICE_FEED",
  })
}

/** Asks the move's executor to pay what it holds to the account's own recovery address. */
export async function recoverPositionMove(
  service: Pick<PositionsService, "recover">,
  move: Pick<PositionMoveRecord, "featureId" | "id">,
): Promise<void> {
  const { account } = await ownSwapRecoverer(await getOxideTuple(getConfig()))
  await service.recover(move.featureId, move.id, account)
}

/** Moves of the session's account, in its database, whatever the deployment serves. */
export const positionMovesOf = (db: Database): PositionMoves => createPositionMoves({ db })

/**
 * The account's positions, once its wallet is up; null where the deployment has no vault
 * position. A locked key fails the build, which retries.
 */
export function positionsResource(
  deps: PositionsSessionDeps,
  moves: PositionMoves,
): Resource<PositionsService | null> {
  const { wallet, account, token, contractService, catalog } = deps
  return resource(
    "positions",
    { from: [wallet, account, token, contractService, catalog], backoff: RETRY },
    async ([wallet, account, main, contractService, catalog]) => {
      if (!hasVaultPositions(catalog)) return null
      const config = getConfig()
      const [{ deployment }, pinned, secret] = await Promise.all([
        getOxideDeployment(config),
        getOxideTuple(config),
        deps.secretKey(),
      ])
      if (!secret) throw new WalletError("account.locked", "positions need the unlocked key")
      const l1 = l1PublicClient(config)
      const { account: recoveryAccount } = await ownSwapRecoverer(pinned, secret)
      const feed = await ethUsdFeed(pinned.plainWithdrawalExecutor as Address)
      return openPositions({
        listings: config.positions,
        deployment,
        pinned,
        conversions: VAULT_CONVERSIONS,
        routes: sdkVaultRoutes(l1, { feed }),
        yields: positionYields(l1, { l1ChainId: config.l1ChainId }),
        figures: deps.figures,
        account: browserAccount(
          { wallet, account, contractService, main },
          { secret, recoveryAccount, mainPortal: pinned.portal },
          deps.refreshBalance,
        ),
        db: deps.db,
        moves,
        withdrawals: deps.withdrawals,
        node: wallet.node,
        operationId: () => nextOperationId("withdraw"),
        wake: deps.wakeTracker,
        wallet: deps.wallet,
      })
    },
  )
}
