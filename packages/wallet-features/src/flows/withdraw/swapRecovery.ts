import { displayTokenSymbol } from "@obsidion/core/constants"
import { isAddress, type Address, type Hex, type PublicClient } from "viem"
import {
  buildBurnReleaseArgs,
  decodePaylinkInline,
  L1SwapEscrowReader,
  L1WithdrawalFinalizationReader,
  releaseSimulates,
  type SwapEscrowRecovery,
  type WithdrawArgs,
} from "@obsidion/sdk"
import {
  createOxideL1Reader,
  deriveStablecoinPayoutRecoverySalt,
  deriveSwapEscrowRecoverySalt,
  escrowLeg,
  executorRecoveryNonce,
  canBuildRelease,
  runExecutorWithdrawalRecovery,
  runStablecoinPayoutRecovery,
  runSwapEscrowExecute,
  runSwapEscrowRecovery,
  oxideAccountPasskey,
  requireTupleField,
  resolveWithdrawalWiring,
  signAccountDigestWithPasskey,
  WalletError,
  type WithdrawalRecord,
  type L1ExitChannel,
  type L1ExitStage,
  type QueryEntry,
  type QueryFactory,
  type QueryState,
} from "@obsidion/front-core/headless"
import { sessionSwapRecoverer, type SwapRecoverer, type WithdrawSession } from "./withdrawGateway"

export const SWAP_EXIT_RAILS = {
  runSwapEscrowExecute,
  runSwapEscrowRecovery,
  runStablecoinPayoutRecovery,
  runExecutorWithdrawalRecovery,
  createOxideL1Reader,
  oxideAccountPasskey,
}
export type SwapExitRails = typeof SWAP_EXIT_RAILS

export interface SwapExitOptions {
  destination?: Address
  from?: Hex
  linkFragment?: string
  onHelperOpened?: (submitUrl: string) => void
  onStage?: (stage: L1ExitStage) => void
  session: Pick<WithdrawSession, "withdrawals" | "auth" | "page">
}

type ExitPage = Pick<WithdrawSession["page"], "platform" | "chain" | "config">

const amountLine = (burn: Pick<WithdrawalRecord, "amount" | "tokenSymbol">): [string, string] => [
  "Amount",
  `${burn.amount} ${displayTokenSymbol(burn.tokenSymbol)}`,
]

async function swapExitChannel(
  record: WithdrawalRecord,
  paid: { label: string; address: Address },
  title: string,
  opts: SwapExitOptions,
): Promise<L1ExitChannel> {
  const { config, chain, platform } = opts.session.page
  if (!platform.l1.viaHelperPage())
    return await platform.l1.walletChannel({ from: opts.from, onStage: opts.onStage })
  return platform.l1.helperPageChannel({
    destination: paid.address,
    chainId: config.l1ChainId,
    publicClient: chain.l1Client(),
    display: {
      title,
      lines: [amountLine(record), [paid.label, paid.address]],
    },
    onHelperOpened: opts.onHelperOpened,
    onStage: opts.onStage,
  })
}

async function escrowReaders(record: WithdrawalRecord, page: Pick<ExitPage, "chain">) {
  const tuple = await page.chain.oxideTuple.read()
  const dai = requireTupleField(tuple, "token") as Address
  const l1 = page.chain.l1Client()
  const portal = record.deployment?.portal ?? resolveWithdrawalWiring(tuple)?.portal
  return {
    reader: new L1SwapEscrowReader(l1, { dai }),
    finalization: portal && new L1WithdrawalFinalizationReader(l1, { portal }),
    dai,
  }
}

export async function executeSwapWithdrawal(
  record: WithdrawalRecord,
  opts: SwapExitOptions,
  rails: SwapExitRails = SWAP_EXIT_RAILS,
): Promise<Hex> {
  const { reader, finalization, dai } = await escrowReaders(record, opts.session.page)
  const channel = await swapExitChannel(
    record,
    { label: "Recipient", address: record.recipient },
    "Run your zk.money swap",
    opts,
  )
  return await rails.runSwapEscrowExecute({
    record,
    channel,
    reader,
    finalization,
    dai,
    store: opts.session.withdrawals,
  })
}

export async function recoverSwapWithdrawal(
  record: WithdrawalRecord,
  opts: SwapExitOptions,
  rails: SwapExitRails = SWAP_EXIT_RAILS,
): Promise<SwapEscrowRecovery> {
  const target = opts.destination ?? record.recipient
  if (!isAddress(target)) throw new WalletError("recovery.destinationMissing")
  const nonce = escrowLeg(record)?.nonce
  if (!nonce) throw new WalletError("withdraw.escrowUnstored", record.localId)
  const { config, chain } = opts.session.page
  const l1 = chain.l1Client()
  const { account, secret, signAccount } = opts.linkFragment
    ? bearerRecoverer(record, opts.linkFragment, opts)
    : await walletRecoverer(opts.session, l1, rails)
  const { reader, finalization, dai } = await escrowReaders(record, opts.session.page)
  const channel = await swapExitChannel(
    record,
    { label: "Recovered to", address: target },
    "Recover your zk.money withdrawal",
    opts,
  )
  return await rails.runSwapEscrowRecovery({
    record,
    channel,
    reader,
    finalization,
    store: opts.session.withdrawals,
    recovery: { account, salt: deriveSwapEscrowRecoverySalt(secret, nonce) },
    signAccount,
    target,
    dai,
    chainId: config.l1ChainId,
    chainNow: async () => (await l1.getBlock()).timestamp,
  })
}

export async function recoverStablecoinPayout(
  record: WithdrawalRecord,
  opts: SwapExitOptions & { session: WithdrawSession },
  rails: SwapExitRails = SWAP_EXIT_RAILS,
): Promise<Hex> {
  return await recoverRelease(
    record,
    record.stablecoinPayout?.nonce,
    deriveStablecoinPayoutRecoverySalt,
    rails.runStablecoinPayoutRecovery,
    opts,
    rails,
  )
}

export async function recoverExecutorWithdrawal(
  record: WithdrawalRecord,
  opts: SwapExitOptions & { session: WithdrawSession },
  rails: SwapExitRails = SWAP_EXIT_RAILS,
): Promise<Hex> {
  return await recoverRelease(
    record,
    executorRecoveryNonce(record),
    deriveSwapEscrowRecoverySalt,
    rails.runExecutorWithdrawalRecovery,
    opts,
    rails,
  )
}

async function recoverRelease(
  record: WithdrawalRecord,
  nonce: Hex | undefined,
  salt: typeof deriveSwapEscrowRecoverySalt,
  run: SwapExitRails["runStablecoinPayoutRecovery"],
  opts: SwapExitOptions & { session: WithdrawSession },
  rails: SwapExitRails,
): Promise<Hex> {
  const target = opts.destination ?? record.recipient
  if (!isAddress(target)) throw new WalletError("recovery.destinationMissing")
  if (!nonce || !record.l2TxHash || !record.deployment?.executor || !canBuildRelease(record)) {
    throw new WalletError("withdraw.detailsUnstored", record.localId)
  }
  const { config, chain } = opts.session.page
  const l1 = chain.l1Client()
  const { account, secret, signAccount } = opts.linkFragment
    ? bearerRecoverer(record, opts.linkFragment, opts)
    : await walletRecoverer(opts.session, l1, rails)
  const channel = await swapExitChannel(
    record,
    { label: "Recovered to", address: target },
    "Recover your zk.money withdrawal",
    opts,
  )
  return await run({
    record,
    release: async () =>
      payoutRelease(
        record,
        target,
        opts.session.page.chain,
        await releaseServices(opts.session, record),
      ),
    recovery: { account, salt: salt(secret, nonce) },
    signAccount,
    target,
    chainId: config.l1ChainId,
    chainNow: async () => (await l1.getBlock()).timestamp,
    channel,
    store: opts.session.withdrawals,
  })
}

export type ExecutorRelease = "checking" | "runs" | "reverts" | "unknown" | "gone"

export function executorReleaseState(
  record: WithdrawalRecord,
  check: QueryState<boolean>,
): ExecutorRelease {
  if (record.phase !== "finalizing_l1") return "gone"
  if (check.refreshing || check.status === "pending") return "checking"
  if (check.status === "failed" || check.error !== undefined) return "unknown"
  return check.value ? "runs" : "reverts"
}

export type ExecutorReleases = (record: WithdrawalRecord) => QueryEntry<boolean>

export function executorReleases(
  query: QueryFactory,
  {
    wallet,
    account,
    withdrawals,
    chain,
  }: Pick<WithdrawSession, "wallet" | "account" | "withdrawals"> & {
    chain: WithdrawSession["page"]["chain"]
  },
): ExecutorReleases {
  const load = async (localId: string, services: ReleaseServices) => {
    const stored = await withdrawals.get(localId)
    if (!stored) throw new WalletError("withdraw.detailsUnstored", localId)
    return await executorReleaseRuns(stored, chain, services)
  }
  const kept = { wallet }
  const byRequest = query<[string], boolean, typeof kept>("executorReleaseRuns", {
    needs: kept,
    load: (localId, _signal, services) => load(localId, services),
    stale: 0,
  })
  const needs = account && { wallet, account }
  const byAccount =
    needs &&
    query<[string], boolean, typeof needs>("executorReleaseRunsByAccount", {
      needs,
      load: (localId, _signal, services) => load(localId, services),
      stale: 0,
    })
  return (record) =>
    (record.finalizationRequest || !byAccount ? byRequest : byAccount)(record.localId)
}

export async function executorReleaseRuns(
  record: WithdrawalRecord,
  chain: WithdrawSession["page"]["chain"],
  services: ReleaseServices,
): Promise<boolean> {
  const portal = record.deployment?.portal
  if (!portal || !record.l2TxHash || !record.deployment?.executor || !canBuildRelease(record)) {
    throw new WalletError("withdraw.detailsUnstored", record.localId)
  }
  const release = await payoutRelease(record, record.recipient, chain, services)
  return await releaseSimulates(chain.l1Client(), portal as Address, release)
}

export interface ReleaseServices {
  wallet: Awaited<ReturnType<WithdrawSession["wallet"]["ready"]>>
  account?: Awaited<ReturnType<NonNullable<WithdrawSession["account"]>["ready"]>>
}

async function releaseServices(
  session: WithdrawSession,
  record: WithdrawalRecord,
): Promise<ReleaseServices> {
  if (record.finalizationRequest) return { wallet: await session.wallet.ready() }
  const [wallet, account] = await Promise.all([session.wallet.ready(), session.account!.ready()])
  return { wallet, account }
}

async function payoutRelease(
  record: WithdrawalRecord,
  tipRecipient: Address,
  chain: WithdrawSession["page"]["chain"],
  { wallet, account }: ReleaseServices,
): Promise<WithdrawArgs> {
  const {
    portal: portalAddress,
    l2Token,
    executor,
  } = record.deployment as Required<NonNullable<WithdrawalRecord["deployment"]>>
  const l1 = chain.l1Client()
  const [portal, signer] = await Promise.all([
    chain.portalDomain(portalAddress).read(),
    chain.teeSignerOfToken(l2Token),
  ])
  const args = { burnTxHash: record.l2TxHash!, tipRecipient }
  if (record.finalizationRequest) {
    return buildBurnReleaseArgs(
      { node: wallet.node, signer, portal, executor, l1 },
      { ...args, finalizationRequest: record.finalizationRequest },
    )
  }
  return buildBurnReleaseArgs(
    { node: wallet.node, wallet, signer, portal, executor, l1 },
    { ...args, owner: account!.getAddress() },
  )
}

export type MoveSendWatch = Pick<SwapExitOptions, "from" | "onHelperOpened" | "onStage"> & {
  burn?: Pick<WithdrawalRecord, "amount" | "tokenSymbol">
}

export async function l1ExitChannel(
  session: { page: ExitPage },
  title: string,
  paid: { label: string; address: Address },
  watch: MoveSendWatch = {},
): Promise<L1ExitChannel> {
  const { config, chain, platform } = session.page
  const { from, onHelperOpened, onStage, burn } = watch
  if (!platform.l1.viaHelperPage()) return await platform.l1.walletChannel({ from, onStage })
  return platform.l1.helperPageChannel({
    destination: paid.address,
    chainId: config.l1ChainId,
    publicClient: chain.l1Client(),
    display: { title, lines: [...(burn ? [amountLine(burn)] : []), [paid.label, paid.address]] },
    onHelperOpened,
    onStage,
  })
}

type Recoverer = SwapRecoverer & { signAccount: (account: Address, digest: Hex) => Promise<Hex> }

export async function walletRecoverer(
  session: Pick<WithdrawSession, "auth" | "page">,
  l1: PublicClient,
  rails: Pick<SwapExitRails, "createOxideL1Reader" | "oxideAccountPasskey"> = SWAP_EXIT_RAILS,
): Promise<Recoverer> {
  const { config, chain } = session.page
  const keys = await session.auth.sessionKeys()
  if (!keys) throw new WalletError("account.unlockWithPasskey")
  const tuple = await chain.oxideTuple.read()
  const { account, secret } = await sessionSwapRecoverer(session, tuple, keys.secretKey)
  const passkey = await rails.oxideAccountPasskey(keys.authProvider)
  const reader = rails.createOxideL1Reader(l1)
  return {
    account,
    secret,
    signAccount: (signer, hash) =>
      signAccountDigestWithPasskey({
        account: signer,
        hash,
        chainId: config.l1ChainId,
        reader,
        passkey,
      }),
  }
}

function bearerRecoverer(
  record: WithdrawalRecord,
  fragment: string,
  { session, from }: Pick<SwapExitOptions, "session" | "from">,
): Recoverer {
  const { config, platform } = session.page
  if (platform.l1.viaHelperPage()) throw new WalletError("withdraw.linkRecoveryUnavailable")
  const account = record.recipient as Address
  return {
    account,
    secret: decodePaylinkInline(fragment).secret,
    signAccount: async (signer, digest) => {
      const { walletClient, account: connected } = await platform.l1Wallet.clients(
        config.l1ChainId,
        from,
      )
      if (connected.toLowerCase() !== signer.toLowerCase()) {
        throw new WalletError("withdraw.recoverySignerMismatch", connected, { data: { signer } })
      }
      return await walletClient.signMessage({ account: connected, message: { raw: digest } })
    },
  }
}

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    executorRelease: ExecutorReleases
  }
}
