/**
 * The self-sweep exit: the flow that reads the chain for a deposit no relayer picked up, signs its
 * deploy-and-sweep over the channel the front gives it, and records the sweep. Its parts, the
 * funding guard and the calldata, are front-core's `sipaSweep`.
 */
import { createPublicClient, isAddress, type Address, type Hex, type PublicClient } from "viem"
import { bridgeUnderlying } from "@obsidion/core/oxide"
import { WalletError } from "@obsidion/core/errors"
import {
  depositAmounts,
  l1Transport,
  loadDepositTokens,
  readSipaDeployed,
  readSipaTokenFunding,
  recordedSweepRow,
  selfSweepDeposit,
  sipaAddressFromArgs,
  sipaIntentName,
  sipaRecordIntent,
  sipaRecordRoute,
  sweepManifestFrom,
  sweepRowOf,
  tokenMetadata,
  type ChainFacts,
  type DepositTokenFacts,
  type L1ExitChannel,
  type L1ExitStage,
  type L1Exits,
  type PageChainConfig,
  type Session,
  type SipaDeposit,
  type WalletPlatform,
} from "@obsidion/front-core/headless"
import {
  readDepositSIPAImplementation,
  sipaRowKey,
  readSipaPortalTerms,
  SipaRouteMissingError,
} from "@obsidion/sdk"
import copy from "../../sipa/selfSweep.copy"

/** What a self-sweep reads of the page: its config, its manifest and token reads, and its L1 exits. */
export interface SelfSweepPage extends DepositTokenFacts {
  config: DepositTokenFacts["config"] & Pick<PageChainConfig, "l1RpcUrl">
  chain: DepositTokenFacts["chain"] & Pick<ChainFacts, "oxideTuple">
  platform: Pick<WalletPlatform, "l1">
}

export interface SelfSweepOptions {
  session: Pick<Session, "sipaDeposits" | "sipaProcessingObserver"> & { page: SelfSweepPage }
  /** Required when a helper page submits: the address the deposit fee is paid to. */
  destination?: Address
  /** A connected wallet: pins the submitting (and tipped) account to the app's selection. */
  from?: Hex
  onHelperOpened?: (submitUrl: string) => void
  onStage?: (stage: L1ExitStage) => void
}

/**
 * Where the sweep is signed. A connected wallet both pays the gas and takes the tip; where the
 * front has none, the prepared transaction goes to a helper page in the user's default browser and
 * the tip goes to the address they typed.
 */
export async function sweepChannel(params: {
  l1: L1Exits
  chainId: number
  record: Pick<SipaDeposit, "sipaAddress" | "tokenSymbol" | "amountAtomic" | "netAmount" | "fee">
  /** App-owned client: the helper page's wallet is not ours to poll. */
  publicClient: PublicClient
  opts: Omit<SelfSweepOptions, "session">
}): Promise<L1ExitChannel> {
  const { l1, record, opts } = params
  if (!l1.viaHelperPage()) {
    return await l1.walletChannel({ from: opts.from, onStage: opts.onStage })
  }
  const destination = opts.destination
  if (!destination || !isAddress(destination)) {
    throw new WalletError("sweep.tipDestinationMissing")
  }
  return l1.helperPageChannel({
    destination,
    chainId: params.chainId,
    publicClient: params.publicClient,
    display: {
      title: copy.helperPage.title,
      lines: [
        [copy.helperPage.amount, `${depositAmounts(record).grossDisplay} ${record.tokenSymbol}`],
        [copy.helperPage.depositAddress, record.sipaAddress],
        [copy.helperPage.tipTo, destination],
      ],
    },
    onHelperOpened: opts.onHelperOpened,
    onStage: opts.onStage,
  })
}

/** A sweep with no route for its token: named by the record's `symbol` where it holds one. */
const noRouteError = (symbol: string | undefined, cause?: unknown) =>
  symbol
    ? new WalletError("sweep.noRoute", undefined, { cause, data: { symbol } })
    : new WalletError("sweep.noRouteUnnamed", undefined, { cause })

/**
 * The portal terms a sweep on `route` pays and is capped by. A table with no row for the route's
 * token reads as no route; any other failure passes through.
 */
export function readSweepTerms(
  client: PublicClient,
  route: Parameters<typeof readSipaPortalTerms>[1],
  symbol: string | undefined,
) {
  return readSipaPortalTerms(client, route).catch((err: unknown) => {
    throw err instanceof SipaRouteMissingError ? noRouteError(symbol, err) : err
  })
}

/** Self-sweep `record` over whichever channel this build has. Resolves to the L1 sweep tx hash. */
export async function selfSweep(record: SipaDeposit, opts: SelfSweepOptions): Promise<Hex> {
  const { config, chain } = opts.session.page
  const publicClient = createPublicClient({ transport: l1Transport(config) })
  const tuple = await chain.oxideTuple.read()
  // A record that predates token tracking holds the pinned bridge's row token.
  const manifest = { ...sweepManifestFrom(tuple), token: bridgeUnderlying(tuple) as Address }
  const recorded = sipaRecordRoute(record)
  const intent = sipaRecordIntent(record.intent)
  const route = recorded ?? {
    forwardingTable: manifest.forwardingTable,
    intent,
    rowKey: sipaRowKey(tuple, intent),
  }
  // The swept token's own row prices the sweep and caps it, in the table the address was made under.
  const token = record.tokenAddress ?? manifest.token
  const row = recorded
    ? await recordedSweepRow(config.l1ChainId, token, (t) =>
        tokenMetadata(opts.session.page, t).then((m) => m.decimals),
      )
    : sweepRowOf(await loadDepositTokens(opts.session.page, sipaIntentName(route.intent)), token)
  if (!row) throw noRouteError(record.tokenSymbol)
  const [implementation, terms] = await Promise.all([
    record.origin
      ? Promise.resolve(record.origin.implementation)
      : readDepositSIPAImplementation(publicClient, tuple),
    readSweepTerms(
      publicClient,
      { forwardingTable: route.forwardingTable, rowKey: route.rowKey, token: row.rowToken },
      record.tokenSymbol,
    ),
  ])
  const cap = terms.txAmountCap
  const channel = await sweepChannel({
    l1: opts.session.page.platform.l1,
    chainId: config.l1ChainId,
    record,
    publicClient,
    opts,
  })

  // The row names the swept token's decimals where the record does not.
  const swept = { ...record, tokenDecimals: record.tokenDecimals ?? row.decimals }
  return await selfSweepDeposit(swept, {
    channel,
    manifest,
    implementation,
    txAmountCap: cap,
    readDeployed: (sipa) => readSipaDeployed(publicClient, sipa),
    // A swapped token's balance is measured against its row token's fee; ether with the row token it is forwarded with.
    readFunding: (sipa, token) =>
      readSipaTokenFunding(publicClient, {
        sipa,
        token,
        settlesIn: row.rowToken,
        fee: terms.depositFee,
        txAmountCap: cap,
        balanceScale: row.balanceScale,
      }),
    predict: (args) =>
      Promise.resolve(
        sipaAddressFromArgs(record.origin?.sipaFactory ?? manifest.sipaFactory, args),
      ),
    store: opts.session.sipaDeposits,
    checkCapacity: (live) =>
      opts.session.sipaProcessingObserver?.refreshForSweep(record.sipaAddress, live) ??
      Promise.resolve(undefined),
  })
}
