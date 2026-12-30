/**
 * The exits from a withdrawal no relayer has finished, in the browser. An escrow (a swap or a
 * bridge-out) is run yourself (`factory.deployAndExecute`, the tip comes back to you) or recovered
 * (`recoverERC20`, to an address you name). A burn that pays the `MultiStepExecutor` is released
 * yourself, or recovered through the executor's `recover`, and its release is simulated first. A
 * swapped stablecoin payout is recovered through its own executor's `recover`. A wallet's own
 * recovery is signed by its Oxide account with its passkey; a link cash-out's is signed by the
 * link's recovery key. front-core's runners own the calls, the commitment check
 * and the store write; this file supplies the browser collaborators: the L1 channel shared with the
 * deposit exits, the escrow reader, and the account, salt and passkey the recovery opens with.
 */
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { displayTokenSymbol } from "@obsidion/core/constants"
import { isAddress, type Address, type Hex, type PublicClient } from "viem"
import {
  buildBurnReleaseArgs,
  decodePaylinkInline,
  derivePaylinkRecoveryKey,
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
  escrowRecoveryNonce,
  executorRecoveryNonce,
  canBuildRelease,
  opensRecordRecovery,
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

/**
 * The front-core calls an exit makes: front-core's own, unless a suite passes its fakes. The
 * runners own the L1 calls and the store write; the reader and the passkey open a recovery.
 */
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
  /** Recovery only: where the DAI goes. Defaults to the withdrawal's own recipient. */
  destination?: Address
  /** Injected-wallet mode: pins the submitting account to the app's selection. */
  from?: Hex
  /** Recovery only: the paylink a visitor cashed out. Its recovery opens with the link's recovery key. */
  linkFragment?: string
  onHelperOpened?: (submitUrl: string) => void
  onStage?: (stage: L1ExitStage) => void
  /** The session whose burn this is. */
  session: Pick<WithdrawSession, "withdrawals" | "auth" | "page">
}

/** Where an exit's L1 call goes out, from the page's platform: its helper page, else the connected wallet. */
type ExitPage = Pick<WithdrawSession["page"], "platform" | "chain" | "config">

/** The helper page's line for what a burn took. */
const amountLine = (burn: Pick<WithdrawalRecord, "amount" | "tokenSymbol">): [string, string] => [
  "Amount",
  `${burn.amount} ${displayTokenSymbol(burn.tokenSymbol)}`,
]

/**
 * Where the transaction is signed. Neither exit asks who is paid by the submitter: the swap pays
 * the recipient the escrow committed to and tips whoever submits, and the recovery pays the signed
 * `target` — so the desktop launcher's helper page is handed the paid address purely to show it.
 * `publishes`: who the call names, which a recovery's is its signer.
 */
async function swapExitChannel(
  record: WithdrawalRecord,
  paid: { label: string; address: Address },
  title: string,
  publishes: readonly Address[],
  opts: SwapExitOptions,
): Promise<L1ExitChannel> {
  const { config, chain, platform } = opts.session.page
  if (!platform.l1.viaHelperPage())
    return await platform.l1.walletChannel({ from: opts.from, onStage: opts.onStage, publishes })
  return platform.l1.helperPageChannel({
    destination: paid.address,
    publishes,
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

/** The escrow's reader, and the reader of where `record`'s release logged, on the portal it burned on. */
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

/** Run `record`'s swap yourself. Resolves to the L1 tx hash. */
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
    [record.recipient],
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

/**
 * Send what `record`'s escrow holds to `opts.destination` (the recipient by default). The account's
 * installed passkey signs, and an account still on its bootstrap key is refused; with
 * `opts.linkFragment` the link's recovery key signs. Resolves to the escrow's recovery log: its
 * tx, and what it moved.
 */
export async function recoverSwapWithdrawal(
  record: WithdrawalRecord,
  opts: SwapExitOptions,
  rails: SwapExitRails = SWAP_EXIT_RAILS,
): Promise<SwapEscrowRecovery> {
  const target = opts.destination ?? record.recipient
  if (!isAddress(target)) throw new WalletError("recovery.destinationMissing")
  const nonce = escrowRecoveryNonce(record)
  if (!nonce) throw new WalletError("withdraw.escrowUnstored", record.localId)
  const { config, chain } = opts.session.page
  const l1 = chain.l1Client()
  const { account, secret, signAccount } = opts.linkFragment
    ? linkRecoverySigner(record, opts.linkFragment, deriveSwapEscrowRecoverySalt, nonce, opts)
    : await walletRecoverer(opts.session, l1, rails)
  const { reader, finalization, dai } = await escrowReaders(record, opts.session.page)
  const channel = await swapExitChannel(
    record,
    { label: "Recovered to", address: target },
    "Recover your zk.money withdrawal",
    [account],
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

/**
 * Send the DAI of a delayed payout on the stablecoin withdrawal executor to `opts.destination` (the
 * recipient by default): that executor's `recover` releases the withdrawal itself. The account's
 * passkey signs, or with `opts.linkFragment` the link's recovery key.
 */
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

/**
 * Send the DAI of a delayed bridge-out, withdrawal as ETH or swapped payout on the `MultiStepExecutor` to
 * `opts.destination` (the recipient by default): the executor's `recover` releases the withdrawal
 * itself. The account's passkey signs, or with `opts.linkFragment` the link's recovery key.
 */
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

/** An executor's `recover` of `record`, with the recovery salt `salt` derives from its `nonce`. */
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
    ? linkRecoverySigner(record, opts.linkFragment, salt, nonce, opts)
    : await walletRecoverer(opts.session, l1, rails)
  const channel = await swapExitChannel(
    record,
    { label: "Recovered to", address: target },
    "Recover your zk.money withdrawal",
    [account],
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

/** What a sheet knows of a late executor release; {@link executorReleaseState} reads it. */
export type ExecutorRelease = "checking" | "runs" | "reverts" | "unknown" | "gone"

/**
 * What an exit sheet says of `record`'s release, from its check. `gone`: the record left
 * `finalizing_l1` while the sheet was open, so there is no release left to send or recover. A
 * check read again shows as `checking`, so a sheet that opens never shows an earlier sheet's answer.
 */
export function executorReleaseState(
  record: WithdrawalRecord,
  check: QueryState<boolean>,
): ExecutorRelease {
  if (record.phase !== "finalizing_l1") return "gone"
  if (check.refreshing || check.status === "pending") return "checking"
  if (check.status === "failed" || check.error !== undefined) return "unknown"
  return check.value ? "runs" : "reverts"
}

/** The release check of each late withdrawal on the `MultiStepExecutor`, one entry per record. */
export type ExecutorReleases = (record: WithdrawalRecord) => QueryEntry<boolean>

/**
 * The Session's release checks. A record that kept its finalization request needs only the wallet, so
 * a locked account fails only the checks that read its recovery data. Each subscribe reads afresh,
 * so a sheet checks the route as it stands when it opens.
 */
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
  // A visitor has no account: its burns kept their finalization request.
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

/**
 * Whether the committed release of `record`, a withdrawal on the `MultiStepExecutor`, runs its route
 * now. Building the release asks the enclave to sign.
 */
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

/**
 * What a release's arguments are built with: the wallet, and the account only for a burn whose
 * record kept no finalization request.
 */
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

/**
 * A payout's release arguments: from the finalization request its record kept, else from the account's recovery data
 * for its burn. The enclave signer is the one of the deployment the burn named, which may no longer be the active one.
 */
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

/** What a sheet follows a move's L1 send by: the account it sends from, and the channel's progress. */
export type MoveSendWatch = Pick<SwapExitOptions, "from" | "onHelperOpened" | "onStage"> & {
  /** The move's burn, where this device holds its record. */
  burn?: Pick<WithdrawalRecord, "amount" | "tokenSymbol">
}

/**
 * The channel a move's L1 call goes out on; the desktop helper page shows `paid`, under the
 * amount of `watch.burn`. It reports to `watch` as a swap exit's channel does. `publishes`: who the
 * call names, which a recovery's is its signer.
 */
export async function l1ExitChannel(
  session: { page: ExitPage },
  title: string,
  paid: { label: string; address: Address },
  watch: MoveSendWatch = {},
  publishes?: readonly Address[],
): Promise<L1ExitChannel> {
  const { config, chain, platform } = session.page
  const { from, onHelperOpened, onStage, burn } = watch
  if (!platform.l1.viaHelperPage())
    return await platform.l1.walletChannel({ from, onStage, publishes })
  return platform.l1.helperPageChannel({
    destination: paid.address,
    publishes,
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

/** A link cash-out's recovery owner and signer: the link's recovery key, salted from the link secret. */
export function linkRecoverer(secret: Fr): Recoverer {
  const key = derivePaylinkRecoveryKey(secret)
  return {
    account: key.address,
    secret,
    signAccount: (_account, digest) => key.signMessage({ message: { raw: digest } }),
  }
}

/** A link cash-out's signer: the link's recovery key, or the recipient's wallet where the burn committed to it. */
function linkRecoverySigner(
  record: WithdrawalRecord,
  fragment: string,
  salt: typeof deriveSwapEscrowRecoverySalt,
  nonce: Hex,
  opts: Pick<SwapExitOptions, "session" | "from">,
): Recoverer {
  const link = linkRecoverer(decodePaylinkInline(fragment).secret)
  const opens = { account: link.account, salt: salt(link.secret, nonce) }
  return opensRecordRecovery(record, opens)
    ? link
    : destinationRecoverySigner(record, link.secret, opts)
}

/** The recipient's own wallet signs: a link cash-out whose burn committed its recovery to the recipient. */
function destinationRecoverySigner(
  record: WithdrawalRecord,
  secret: SwapRecoverer["secret"],
  { session, from }: Pick<SwapExitOptions, "session" | "from">,
): Recoverer {
  const { config, platform } = session.page
  if (platform.l1.viaHelperPage()) throw new WalletError("withdraw.linkRecoveryUnavailable")
  const account = record.recipient as Address
  return {
    account,
    secret,
    // ponytail: EOA personal_sign only (what the escrow checks for an address with no code); a smart-wallet
    // recipient would need its own ERC-1271 signing flow.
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
