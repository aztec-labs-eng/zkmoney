/**
 * The Hyperliquid route for the browser. A funding burns DAI into a CCTP escrow that credits the wallet's own
 * Hyperliquid account on HyperCore; a return signs a Hyperliquid withdrawal through CCTP to a fresh deposit address.
 * The Hyperliquid account is a key the wallet derives from its secret, never the account's own L1 key.
 */
import { Network } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  CCTP_HYPEREVM_DOMAIN,
  CctpBridgeRoute,
  nextOperationId,
  registerBroadcaster,
  type ContractService,
  type ObsidionAccount,
  type ObsidionWallet,
  type TokenService,
} from "@obsidion/sdk"
import {
  buildPerpsFunding,
  deriveHyperliquidKey,
  deriveHyperliquidPrivateKey,
  fetchHyperliquidAccountState,
  hyperliquidApi,
  fetchPerpsReturnFees,
  hyperliquidFarSide,
  PerpsReturnStorage,
  quotePerpsFunding,
  quotePerpsReturn,
  sendPerpsReturn,
  signUsdClassTransfer,
  submitHyperliquidAction,
  type HyperliquidAccountState,
  type HyperliquidApi,
  type PerpsAccessDeclaration,
  type PerpsFundingDeployment,
  type PerpsFundingFarSide,
  type PerpsFundingQuote,
  type PerpsReturnQuote,
  type PerpsReturnRecord,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import { formatUnits, type Address, type Hex, type PrivateKeyAccount } from "viem"
import { getConfig } from "../../config/env"
import { getOxideTuple, l1PublicClient } from "../../config/oxideTuple"
import { WebStorageAdapter } from "../../platform/storage/WebStorageAdapter"
import { walletStorage } from "../../platform/storage/walletStorage"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { assertWithinWithdrawalLimit } from "../limits/withdrawalLimit"
import { claimSponsorContext } from "../onboarding/claimSponsorship"
import { RAIL_REGISTERED } from "../onboarding/rails"
import { runOperation } from "../operations/operations"
import { getSipaDepositGateway } from "../deposit/sipaGateway"
import { txAmountCap } from "../token/oxideToken"
import {
  noteSponsoredMine,
  ownSwapRecoverer,
  runBurn,
  withdrawalOptions,
} from "../withdraw/withdrawGateway"

/** The route ships dark: a build turns it on with `VITE_PERPS=true`. */
export const PERPS_ENABLED = import.meta.env.VITE_PERPS === "true"

/** Mainnet also needs `VITE_PERPS_MAINNET=true`: its launch is a separate decision from the route's. */
export const PERPS_MAINNET_ENABLED = import.meta.env.VITE_PERPS_MAINNET === "true"

/** Whether the build offers the route on `network`. */
export function perpsEnabledOn(
  network: Network,
  flags = { enabled: PERPS_ENABLED, mainnet: PERPS_MAINNET_ENABLED },
): boolean {
  return flags.enabled && (network !== Network.MAINNET || flags.mainnet)
}

/** The wallet keeps one Hyperliquid account per secret. */
export const HYPERLIQUID_ACCOUNT_INDEX = 0

/** Mainnet funds Hyperliquid's mainnet; every other network reads its testnet. */
export function perpsHyperliquidApi(network = getConfig().network): HyperliquidApi {
  return hyperliquidApi(network === Network.MAINNET ? "Mainnet" : "Testnet")
}

/** Whether the deployment carries every contract a funding reads and pays. */
export function perpsDeployment(
  tuple: OxideEnvTuple | null | undefined,
): PerpsFundingDeployment | undefined {
  const field = (value: string | undefined) => (value?.trim() ? (value as Address) : undefined)
  const deployment = {
    portal: field(tuple?.portal),
    dai: field(tuple?.token),
    plainWithdrawalExecutor: field(tuple?.plainWithdrawalExecutor),
    cctpBridgeEscrowFactory: field(tuple?.cctpBridgeEscrowFactory),
    operationExecutor: field(tuple?.operationExecutor),
    withdrawalSubsidy: field(tuple?.withdrawalSubsidy),
  }
  if (!tuple?.l2Broadcaster?.trim() || !tuple.accountFactory?.trim()) return undefined
  return Object.values(deployment).every(Boolean)
    ? (deployment as PerpsFundingDeployment)
    : undefined
}

/**
 * Circle and Hyperliquid on a real network. The sandbox has neither: its escrow burns into a mock token messenger,
 * so it prices a fixed fee and an existing account.
 */
export function perpsFarSide(network = getConfig().network): PerpsFundingFarSide {
  if (network === Network.SANDBOX) {
    return {
      destination: async () => ({
        name: "HyperCore",
        domain: CCTP_HYPEREVM_DOMAIN,
        route: CctpBridgeRoute.HyperCoreSpot,
        minReceived: 1_000_000n,
        deliveryFee: 0n,
      }),
      fees: async () => [
        { finalityThreshold: 1000, minimumFee: 1, forwardFee: { low: 0n, med: 0n, high: 0n } },
      ],
    }
  }
  return hyperliquidFarSide(perpsHyperliquidApi(network).baseUrl)
}

/** The key behind the wallet's Hyperliquid account. Unlocks the passkey secret when it is not held. */
export async function hyperliquidKey(): Promise<PrivateKeyAccount> {
  const msk = await getAuthService().getSecretKey()
  if (!msk) throw new Error("Unlock your wallet with your passkey and try again.")
  return deriveHyperliquidKey(msk, HYPERLIQUID_ACCOUNT_INDEX)
}

/** The account's key, for the user to import into a wallet that trades on Hyperliquid. */
export async function exportHyperliquidKey(): Promise<{ address: Address; privateKey: Hex }> {
  const msk = await getAuthService().getSecretKey()
  if (!msk) throw new Error("Unlock your wallet with your passkey and try again.")
  const privateKey = deriveHyperliquidPrivateKey(msk, HYPERLIQUID_ACCOUNT_INDEX)
  return { address: deriveHyperliquidKey(msk, HYPERLIQUID_ACCOUNT_INDEX).address, privateKey }
}

export function readHyperliquidAccount(account: Address): Promise<HyperliquidAccountState> {
  return fetchHyperliquidAccountState(perpsHyperliquidApi(), account)
}

async function requireDeployment(): Promise<{
  tuple: OxideEnvTuple
  deployment: PerpsFundingDeployment
}> {
  const tuple = await getOxideTuple(getConfig())
  const deployment = perpsDeployment(tuple)
  if (!deployment) throw new Error("Hyperliquid funding isn't available on this network.")
  return { tuple, deployment }
}

export async function quoteHyperliquidFunding(
  account: Address,
  amount: bigint,
): Promise<PerpsFundingQuote> {
  const { deployment } = await requireDeployment()
  return quotePerpsFunding(
    { l1: l1PublicClient(getConfig()), deployment, farSide: perpsFarSide() },
    { account, amount },
  )
}

export interface PerpsDeps {
  wallet: ObsidionWallet
  account: ObsidionAccount
  contractService: ContractService
  tokenService: TokenService
}

/** A funding whose fees rose since its review: the sheet shows the new quote to confirm. */
export class PerpsQuoteChangedError extends Error {
  constructor(readonly quote: PerpsFundingQuote) {
    super("Fees changed since you reviewed this funding. Check the new amount and confirm again.")
  }
}

export type PerpsFundingStage = "building" | "proving" | "submitting"

/** Burns `amount` DAI into the escrow that credits `reviewed.account` on HyperCore. */
export function fundHyperliquid(
  deps: PerpsDeps,
  reviewed: PerpsFundingQuote,
  onStage: (stage: PerpsFundingStage) => void,
): Promise<WithdrawalRecord> {
  const { amount } = reviewed
  return runOperation(
    {
      operationId: nextOperationId("withdraw"),
      flow: "withdraw",
      summary: `$${formatUnits(amount, 18)} to Hyperliquid`,
    },
    async (op) => {
      onStage("building")
      const { tuple, deployment } = await requireDeployment()
      assertWithinWithdrawalLimit(
        amount,
        await txAmountCap(l1PublicClient(getConfig()), deployment.portal),
      )
      if ((await deps.tokenService.getBalance()) < amount) throw new Error("Balance not enough")
      const priced = await quoteHyperliquidFunding(reviewed.account, amount)
      if (priced.minReceived < reviewed.minReceived) throw new PerpsQuoteChangedError(priced)
      const recoverer = await ownSwapRecoverer(tuple)
      const broadcaster = await registerBroadcaster(
        deps.wallet,
        deps.contractService,
        tuple.l2Broadcaster!,
      )
      const build = buildPerpsFunding(
        {
          broadcaster,
          deployment,
          masterSecret: recoverer.secret,
          from: deps.account.getAddress(),
          recoveryAccount: recoverer.account,
        },
        priced,
      )
      const sponsor = await claimSponsorContext(deps, RAIL_REGISTERED)
      const token = await deps.tokenService.fetchTokenInformation()
      const { record, result } = await runBurn({
        op,
        wallet: deps.wallet,
        record: {
          recipient: build.escrow,
          recipientProvenance: "saved-recipient",
          recipientAlias: "Hyperliquid",
          amount: formatUnits(amount, token.decimals),
          rawAmount: amount.toString(),
          relayerTip: priced.releaseTip.toString(),
          ...(priced.withdrawalFee ? { withdrawalFee: priced.withdrawalFee.toString() } : {}),
          tokenSymbol: token.symbol,
          tokenDecimals: token.decimals,
          phase: "submitting",
          startTime: Date.now(),
          deployment: {
            portal: tuple.portal as Hex,
            l2Token: tuple.l2Token,
            executor: deployment.plainWithdrawalExecutor,
          },
          cctpBridge: build.cctpBridge,
        },
        burn: () => {
          onStage("proving")
          return deps.tokenService.exitToL1PrivateSponsored(
            build.escrowOptions.escrow,
            amount.toString(),
            sponsor,
            {
              operationId: op.operationId,
              userAccount: deps.account,
              useRawAmount: true,
              withdrawal: { ...withdrawalOptions(tuple), escrow: build.escrowOptions },
            },
          )
        },
      })
      if (result) {
        onStage("submitting")
        noteSponsoredMine(deps, sponsor, "Hyperliquid funding")
      }
      return record
    },
  )
}

/** Moves `amount` USDC units from the account's spot balance, where fundings land, to its trading balance. */
export async function moveSpotToPerp(amount: bigint): Promise<void> {
  const api = perpsHyperliquidApi()
  const signed = await signUsdClassTransfer(api, await hyperliquidKey(), {
    amount,
    toPerp: true,
    nonce: Date.now(),
  })
  await submitHyperliquidAction(api, signed)
}

export async function quoteHyperliquidReturn(amount: bigint): Promise<PerpsReturnQuote> {
  return quotePerpsReturn(amount, await fetchPerpsReturnFees())
}

let returns: PerpsReturnStorage | undefined
export function getPerpsReturnStore(): PerpsReturnStorage {
  returns ??= new PerpsReturnStorage(new WebStorageAdapter())
  return returns
}

/**
 * Sends `amount` USDC units from the Hyperliquid account to a fresh deposit address of `tag`, which the relayer
 * sweeps into the private balance. The address is published before the USDC leaves, so the sweep finds it.
 */
export async function returnFromHyperliquid(
  deps: Pick<PerpsDeps, "wallet" | "contractService">,
  args: { tag: string; amount: bigint; from: "perp" | "spot" },
): Promise<PerpsReturnRecord> {
  const key = await hyperliquidKey()
  const deposit = await getSipaDepositGateway().depositAddress(
    deps.wallet,
    deps.contractService,
    args.tag,
  )
  await deposit.publish?.()
  const nonce = Date.now()
  await sendPerpsReturn(
    { api: perpsHyperliquidApi(), key },
    { amount: args.amount, from: args.from, depositAddress: deposit.address, nonce },
  )
  return getPerpsReturnStore().put({
    id: String(nonce),
    account: key.address,
    amount: args.amount.toString(),
    from: args.from,
    depositAddress: deposit.address,
    startTime: nonce,
  })
}

const accessKey = (account: string) => `zkm:perps:access:${account.toLowerCase()}`

export function readPerpsAccess(account: string): PerpsAccessDeclaration | null {
  try {
    const raw = walletStorage.getItem(accessKey(account))
    return raw ? (JSON.parse(raw) as PerpsAccessDeclaration) : null
  } catch {
    return null
  }
}

export function writePerpsAccess(account: string, declaration: PerpsAccessDeclaration): void {
  walletStorage.setItem(accessKey(account), JSON.stringify(declaration))
}
