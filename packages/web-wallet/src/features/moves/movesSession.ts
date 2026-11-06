/**
 * The session's moves: the moves engine over this browser's account, L1 and database. The engine
 * builds routes, tracks burns and derives each move's state; this file only gives it the account's
 * L2 side and runs each burn as one user operation of the product that shows its holding.
 */
import { holdingYields } from "@obsidion/front-core/holdings"
import type { HoldingCatalog, HoldingFigures } from "@obsidion/front-core/holdings"
import {
  WalletError,
  createMoveStore,
  deriveMoveSalts,
  deriveSkyEscrowSalts,
  openMoves,
  sdkMoveRoutes,
  skyEscrowRoutes,
} from "@obsidion/front-core/moves"
import type {
  Database,
  MoveRoutes,
  MoveStore,
  MovesAccount,
  MovesService,
} from "@obsidion/front-core/moves"
import { resource } from "@obsidion/front-core"
import type { Resource, Store, Withdrawals } from "@obsidion/front-core"
import {
  HOLDING_ADAPTERS,
  nextOperationId,
  readExecutorSubsidy,
  recoverMoveBurns,
  recoverSkyEscrowBurns,
} from "@obsidion/sdk"
import type { ContractService, ObsidionAccount, ObsidionWallet, TokenService } from "@obsidion/sdk"
import { PlainWithdrawalSubsidyAbi } from "@oxide/l1-contracts"
import type { MoveRail } from "@obsidion/core/oxide"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import type { Address } from "viem"
import { getConfig } from "../../config/env"
import { getOxideTuple, l1PublicClient } from "../../config/oxideTuple"
import { runOperation } from "../operations/operations"
import { claimSponsorContext } from "../registration/claimSponsorship"
import { RAIL_REGISTERED } from "../registration/rails"
import { l2TokenService } from "../token/l2TokenService"
import { portalDomain, teeSignerOfToken } from "../token/oxideToken"
import { exitChannel, walletRecoverer } from "../withdraw/swapRecovery"
import { noteSponsoredMine, ownSwapRecoverer, withdrawalOptions } from "../withdraw/withdrawGateway"
import { productOf } from "./moveProduct"
import type { MoveProduct } from "./moveProduct"
import copy from "./movesSession.copy"
import { moveSummary } from "./moveView"

const RETRY = { baseMs: 30_000, maxMs: 30_000 }

/** Whether the catalog has a deployment holding. */
export const hasHoldings = (catalog: HoldingCatalog | undefined): boolean => !!catalog?.all.length

export interface MovesSessionDeps {
  db: Database
  withdrawals: Withdrawals
  catalog: Resource<HoldingCatalog>
  /** The products whose holdings the moves go into and out of. */
  products: readonly [MoveProduct, ...MoveProduct[]]
  wallet: Resource<ObsidionWallet>
  account: Resource<ObsidionAccount>
  token: Resource<TokenService>
  contractService: Resource<ContractService>
  /** Where the figures task writes. */
  figures: Store<HoldingFigures>
  /** The account's master secret; undefined while the key is locked. */
  secretKey(): Promise<Fr | undefined>
  /** Reads the balances again: a claim moves them with no `Transfer` event. */
  refreshBalance(): Promise<void>
  wakeTracker(): void
}

/**
 * The account's L2 side: sponsored burns as user operations, claims of the route's deposits, and
 * a recovery signed by the account's passkey and sent through the connected L1 wallet.
 */
function browserAccount(
  ready: {
    wallet: ObsidionWallet
    account: ObsidionAccount
    contractService: ContractService
    /** The session's Main token, wired with its co-signer. */
    main: TokenService
  },
  keys: {
    secret: Parameters<typeof deriveMoveSalts>[0]
    recoveryAccount: Address
    mainPortal: string
  },
  refreshBalance: () => Promise<void>,
  products: MovesSessionDeps["products"],
): MovesAccount {
  const { wallet, account, main } = ready
  const l1 = l1PublicClient(getConfig())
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
    recovery: {
      sign: async (digest) => {
        const { account: signer, signAccount } = await walletRecoverer(l1)
        return signAccount(signer, digest)
      },
      send: async (call, to) => {
        const channel = await exitChannel(
          { label: copy.recovery.paid, address: to },
          { title: copy.recovery.title, lines: [] },
        )
        const txHash = await channel.sendTransaction(call.to, call.data)
        if (!(await channel.waitForReceipt(txHash))) {
          throw new WalletError("tx.failed", `recovery ${txHash} reverted`)
        }
        return txHash
      },
    },
    salts: (nonce, rail) =>
      rail === "skyEscrow"
        ? deriveSkyEscrowSalts(keys.secret, nonce)
        : deriveMoveSalts(keys.secret, nonce),
    balance: async (bridge) => (await tokenOf(bridge.l2Token)).getBalance(),
    burn: (burn, onTxHash) => {
      const { source, amount, direction, kind } = burn
      const onMain = source.portal.toLowerCase() === keys.mainPortal.toLowerCase()
      const product = productOf(products, kind)
      const summary = moveSummary(direction, amount, product)
      const operation = { operationId: burn.operationId, flow: product.flow, summary }
      return runOperation(operation, async () => {
        const token = await tokenOf(source.l2Token)
        // A burn of a holding's token needs its co-signer; Main's token has its own.
        if (!onMain) token.setTeeSigner(await teeSignerOfToken(source.l2Token))
        const sponsor = await claimSponsorContext(ready, RAIL_REGISTERED)
        const sent = await token.exitToL1PrivateSponsored(
          EthAddress.fromString(burn.target),
          amount.toString(),
          sponsor,
          {
            operationId: burn.operationId,
            userAccount: account,
            useRawAmount: true,
            withdrawal: { ...withdrawalOptions(source.tuple), ...burn.withdrawal },
            onTxHash,
          },
        )
        noteSponsoredMine(ready, sponsor, "move")
        return { txHash: sent.txHash, blockNumber: sent.blockNumber }
      })
    },
    async claim(bridge, deposit) {
      // A local `store_deposit` simulation: no transaction, no proof. A later spend consumes it.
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
    async moveBurns(bridge, rail) {
      // Reading the token's events syncs it, which needs its immutables in this PXE.
      await (await tokenOf(bridge.l2Token)).getTokenContract()
      const portal = await portalDomain(bridge.portal as Address)
      const owner = account.getAddress()
      return rail === "skyEscrow"
        ? recoverSkyEscrowBurns({ wallet, l1, portal, owner })
        : recoverMoveBurns({ wallet, portal, owner })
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

/** The L1 port of each rail the catalog has a holding on. */
function routesOf(
  catalog: HoldingCatalog,
  l1: ReturnType<typeof l1PublicClient>,
  feed: Address,
): (rail: MoveRail) => MoveRoutes | undefined {
  const executor = sdkMoveRoutes(l1, { feed })
  const escrow = catalog.all.some((h) => h.rail === "skyEscrow") ? skyEscrowRoutes(l1) : undefined
  return (rail) => (rail === "executor" ? executor : escrow)
}

/** Moves of the session's account, in its database, whatever the deployment serves. */
export const moveStoreOf = (db: Database): MoveStore => createMoveStore({ db })

/**
 * The account's moves, once its wallet is up; null where the deployment has no holding. A locked
 * key fails the build, which retries.
 */
export function movesResource(
  deps: MovesSessionDeps,
  moves: MoveStore,
): Resource<MovesService | null> {
  const { wallet, account, token, contractService, catalog } = deps
  return resource(
    "moves",
    { from: [wallet, account, token, contractService, catalog], backoff: RETRY },
    async ([wallet, account, main, contractService, catalog]) => {
      if (!hasHoldings(catalog)) return null
      const config = getConfig()
      const [pinned, secret] = await Promise.all([getOxideTuple(config), deps.secretKey()])
      if (!secret) throw new WalletError("account.locked", "moves need the unlocked key")
      const l1 = l1PublicClient(config)
      const { account: recoveryAccount } = await ownSwapRecoverer(pinned, secret)
      const feed = await ethUsdFeed(pinned.plainWithdrawalExecutor as Address)
      return openMoves({
        catalog,
        adapters: HOLDING_ADAPTERS,
        routesFor: routesOf(catalog, l1, feed),
        yields: holdingYields(l1, { l1ChainId: config.l1ChainId }),
        figures: deps.figures,
        account: browserAccount(
          { wallet, account, contractService, main },
          { secret, recoveryAccount, mainPortal: pinned.portal },
          deps.refreshBalance,
          deps.products,
        ),
        db: deps.db,
        moves,
        withdrawals: deps.withdrawals,
        node: wallet.node,
        operationId: () => nextOperationId("withdraw"),
        wake: deps.wakeTracker,
      })
    },
  )
}
