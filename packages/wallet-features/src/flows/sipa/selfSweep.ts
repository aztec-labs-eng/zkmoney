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

export interface SelfSweepPage extends DepositTokenFacts {
  config: DepositTokenFacts["config"] & Pick<PageChainConfig, "l1RpcUrl">
  chain: DepositTokenFacts["chain"] & Pick<ChainFacts, "oxideTuple">
  platform: Pick<WalletPlatform, "l1">
}

export interface SelfSweepOptions {
  session: Pick<Session, "sipaDeposits" | "sipaProcessingObserver"> & { page: SelfSweepPage }
  destination?: Address
  from?: Hex
  onHelperOpened?: (submitUrl: string) => void
  onStage?: (stage: L1ExitStage) => void
}

export async function sweepChannel(params: {
  l1: L1Exits
  chainId: number
  record: Pick<SipaDeposit, "sipaAddress" | "tokenSymbol" | "amountAtomic" | "netAmount" | "fee">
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

const noRouteError = (symbol: string | undefined, cause?: unknown) =>
  symbol
    ? new WalletError("sweep.noRoute", undefined, { cause, data: { symbol } })
    : new WalletError("sweep.noRouteUnnamed", undefined, { cause })

export function readSweepTerms(
  client: PublicClient,
  route: Parameters<typeof readSipaPortalTerms>[1],
  symbol: string | undefined,
) {
  return readSipaPortalTerms(client, route).catch((err: unknown) => {
    throw err instanceof SipaRouteMissingError ? noRouteError(symbol, err) : err
  })
}

export async function selfSweep(record: SipaDeposit, opts: SelfSweepOptions): Promise<Hex> {
  const { config, chain } = opts.session.page
  const publicClient = createPublicClient({ transport: l1Transport(config) })
  const tuple = await chain.oxideTuple.read()
  const manifest = { ...sweepManifestFrom(tuple), token: bridgeUnderlying(tuple) as Address }
  const recorded = sipaRecordRoute(record)
  const intent = sipaRecordIntent(record.intent)
  const route = recorded ?? {
    forwardingTable: manifest.forwardingTable,
    intent,
    rowKey: sipaRowKey(tuple, intent),
  }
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

  const swept = { ...record, tokenDecimals: record.tokenDecimals ?? row.decimals }
  return await selfSweepDeposit(swept, {
    channel,
    manifest,
    implementation,
    txAmountCap: cap,
    readDeployed: (sipa) => readSipaDeployed(publicClient, sipa),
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
