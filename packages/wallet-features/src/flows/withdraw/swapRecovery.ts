/**
 * The exits from a withdrawal on the `MultiStepExecutor` no relayer has finished, in the browser: it
 * is released yourself, or recovered through the executor's `recover` to an address you name, and
 * its release is simulated first. A bridge's refund is recovered from its escrow. A wallet's own
 * recovery is signed by its Oxide account with its passkey; a link cash-out's is signed by the
 * link's recovery key. front-core's runners own the calls, the commitment check and the store
 * write; this file supplies the browser collaborators: the L1 channel shared with the deposit
 * exits, and the account, salt and passkey the recovery opens with.
 */
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { displayTokenSymbol } from "@obsidion/core/constants"
import { isAddress, type Address, type Hex, type PublicClient } from "viem"
import {
  buildBurnReleaseArgs,
  decodePaylinkInline,
  derivePaylinkRecoveryKey,
  L1RecoveryEscrowReader,
  releaseSimulates,
  type EscrowRecovery,
  type WithdrawArgs,
} from "@obsidion/sdk"
import {
  createOxideL1Reader,
  deriveExecutorRecoverySalt,
  executorRecoveryNonce,
  canBuildRelease,
  opensRecordRecovery,
  refundEscrow,
  runExecutorWithdrawalRecovery,
  runRefundRecovery,
  oxideAccountPasskey,
  signAccountDigestWithPasskey,
  WalletError,
  type WithdrawalRecord,
  type L1ExitChannel,
  type L1ExitStage,
  type QueryEntry,
  type QueryFactory,
  type QueryState,
} from "@obsidion/front-core/headless"
import { burnOwner } from "./burnOwner"
import { sessionSwapRecoverer, type SwapRecoverer, type WithdrawSession } from "./withdrawGateway"

/**
 * The front-core calls a recovery makes: front-core's own, unless a suite passes its fakes. The
 * runners own the L1 calls and the store write; the reader and the passkey open the recovery.
 */
export const SWAP_EXIT_RAILS = {
  runExecutorWithdrawalRecovery,
  runRefundRecovery,
  createOxideL1Reader,
  oxideAccountPasskey,
}
export type SwapExitRails = typeof SWAP_EXIT_RAILS

export interface SwapExitOptions {
  /** Recovery only: where the funds go. Defaults to the withdrawal's own recipient. */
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
 * Where the transaction is signed. The recovery pays the signed `target` whoever submits it, so the
 * desktop launcher's helper page is handed the paid address purely to show it.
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
  const nonce = executorRecoveryNonce(record)
  if (!nonce || !record.l2TxHash || !record.deployment?.executor || !canBuildRelease(record)) {
    throw new WalletError("withdraw.detailsUnstored", record.localId)
  }
  const signed = await openRecovery(record, nonce, opts, rails)
  const { target } = signed
  return await rails.runExecutorWithdrawalRecovery({
    ...signed,
    release: async () =>
      payoutRelease(
        record,
        target,
        opts.session.page.chain,
        await releaseServices(opts.session, record),
      ),
  })
}

/**
 * Send a bridge's refund of `record` to `opts.destination` (the recipient by default), signed as
 * {@link recoverExecutorWithdrawal} is. Resolves to its tx, and what it moved.
 */
export async function recoverRefund(
  record: WithdrawalRecord,
  opts: SwapExitOptions,
  rails: SwapExitRails = SWAP_EXIT_RAILS,
): Promise<EscrowRecovery> {
  const nonce = refundEscrow(record)?.nonce
  if (!nonce) throw new WalletError("withdraw.detailsUnstored", record.localId)
  return await rails.runRefundRecovery({
    ...(await openRecovery(record, nonce, opts, rails)),
    reader: new L1RecoveryEscrowReader(opts.session.page.chain.l1Client()),
  })
}

/** What a recovery of `record` is signed and sent with, its salt derived from `nonce`. */
async function openRecovery(
  record: WithdrawalRecord,
  nonce: Hex,
  opts: SwapExitOptions,
  rails: SwapExitRails,
) {
  const target = opts.destination ?? record.recipient
  if (!isAddress(target)) throw new WalletError("recovery.destinationMissing")
  const { config, chain } = opts.session.page
  const l1 = chain.l1Client()
  const { account, secret, signAccount } = opts.linkFragment
    ? linkRecoverySigner(record, opts.linkFragment, nonce, opts)
    : await walletRecoverer(opts.session, l1, rails)
  return {
    record,
    recovery: { account, salt: deriveExecutorRecoverySalt(secret, nonce) },
    signAccount,
    target,
    chainId: config.l1ChainId,
    chainNow: async () => (await l1.getBlock()).timestamp,
    channel: await swapExitChannel(
      record,
      { label: "Recovered to", address: target },
      "Recover your zk.money withdrawal",
      [account],
      opts,
    ),
    store: opts.session.withdrawals,
  }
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
    { ...args, owner: burnOwner(record, account!) },
  )
}

/** What a sheet follows a move's L1 send by: the account it sends from, and the channel's progress. */
export type MoveSendWatch = Pick<SwapExitOptions, "from" | "onHelperOpened" | "onStage"> & {
  /** The move's burn, where this device holds its record. */
  burn?: Pick<WithdrawalRecord, "amount" | "tokenSymbol">
}

/**
 * The channel a move's L1 call goes out on; the desktop helper page shows `paid`, under the
 * amount of `watch.burn`. It reports to `watch` as a swap exit's channel does.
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
  nonce: Hex,
  opts: Pick<SwapExitOptions, "session" | "from">,
): Recoverer {
  const link = linkRecoverer(decodePaylinkInline(fragment).secret)
  const opens = { account: link.account, salt: deriveExecutorRecoverySalt(link.secret, nonce) }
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
    // ponytail: EOA personal_sign only (what the executor checks for an address with no code); a smart-wallet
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
