/**
 * The self-finalize exit in the browser: when no relayer has released a proven withdrawal, the user
 * submits its `OxidePortal.withdraw` call themselves, for one of its messages at a time: the
 * `ReleaseTarget` that {@link openRelease} chose as its exit opened. Nobody chooses the payee: the
 * burn named the recipient before it was ever signed. The call names who takes the relayer tip the
 * burn offered, plus the deployment's withdrawal subsidy: the channel's `target`.
 *
 * The sdk owns the calldata (`buildWithdrawFinalizationCall`), from the finalization request the
 * message kept or the burn's recovery events; this file supplies the browser collaborators — the
 * portal domain and the record's executor, the pre-submit already-released read, and the submission
 * channel the front's L1 exits give it. A paylink cash-out's burn is the link escrow's, whose
 * recovery events this wallet can't read, so it finalizes only from its request.
 *
 * The node and the TEE signer live in React context, so the call site hands them in — or hands in
 * nothing, which is what a locked or still-connecting wallet looks like from here.
 */
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { Wallet } from "@aztec-labs/aztec.js/wallet"
import { displayTokenSymbol } from "@obsidion/core/constants"
import { diagnosticText, type ErrorCode } from "@obsidion/core/errors"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  BaseError,
  ExecutionRevertedError,
  formatUnits,
  type Address,
  type Hex,
  type PublicClient,
} from "viem"
import {
  buildWithdrawFinalizationCall,
  isWithdrawalSpent,
  L1WithdrawalFinalizationReader,
  WithdrawFinalizationError,
  type PortalDomain,
  type RegisteredTeeSigner,
  type WithdrawFinalizationCall,
  type WithdrawFinalizationFailure,
} from "@obsidion/sdk"
import {
  bestEffort,
  burnSeen,
  releaseTarget,
  resolveWithdrawalWiring,
  sameHash,
  WalletError,
  withdrawalMessages,
  withdrawalRecipients,
  type ManualRelease,
  type ReleaseTarget,
  type WithdrawalRecord,
  type Withdrawals,
  type WithdrawalWiring,
  type L1ExitChannel,
  type L1ExitStage,
  type PageChainConfig,
} from "@obsidion/front-core/headless"
import type { WithdrawSession } from "./withdrawGateway"

/** The wallet the finalization needs, held in React context rather than reachable from a module. */
export interface FinalizeWallet {
  node: AztecNode
  signer: RegisteredTeeSigner
  /** Reads the burn's recovery events. A message with its request needs no `wallet` or `owner`. */
  wallet?: Pick<Wallet, "getPrivateEvents">
  /** The account the burn spent from. */
  owner?: AztecAddress
}

/** Which of the page's services are ready, as the exit sheet reads them. */
export interface FinalizeReady {
  wallet: boolean
  /** The account is unlocked. */
  account: boolean
  signer: boolean
}

/**
 * What releasing `target` of `record` needs from this page, null until it is ready: the node, the
 * co-signer of the deployment the burn named, and, for a message with no finalization request, the
 * unlocked account that burned. `own` is the burn's deployment and co-signer where the caller
 * resolved it.
 */
export async function finalizeWalletFor(
  session: Pick<WithdrawSession, "wallet" | "account" | "teeSigner" | "page">,
  record: Pick<WithdrawalRecord, "deployment">,
  target: Pick<ReleaseTarget, "finalizationRequest"> | undefined,
  ready: FinalizeReady,
  own?: { signer: RegisteredTeeSigner },
): Promise<FinalizeWallet | null> {
  const account = ready.account ? session.account : undefined
  const l2Token = record.deployment?.l2Token
  if (!ready.wallet || !(account || target?.finalizationRequest)) return null
  if (!own?.signer && !l2Token && !ready.signer) return null
  const [built, unlocked, signer] = await Promise.all([
    session.wallet.ready(),
    account?.ready(),
    own?.signer ??
      (l2Token ? session.page.chain.teeSignerOfToken(l2Token) : session.teeSigner.ready()),
  ])
  return {
    node: built.node,
    signer,
    ...(unlocked ? { wallet: built, owner: unlocked.getAddress() } : {}),
  }
}

/** The calldata builder, already bound to whatever chain access it needs. */
export type FinalizationBuilder = (
  burnTxHash: Hex,
  tipRecipient: Address,
) => Promise<WithdrawFinalizationCall>

export interface SelfFinalizeDeps {
  channel: L1ExitChannel
  build: FinalizationBuilder
  /** The L1 portal that releases the withdrawal. */
  portal: Address
  l1: PublicClient
  store: Pick<Withdrawals, "apply" | "get">
  /** Injectable for tests. */
  isSpent?: typeof isWithdrawalSpent
}

/** Where the real calldata comes from: the wallet's node and the enclave signature over the burn. */
export function walletFinalizationBuilder(
  wallet: FinalizeWallet,
  ctx: {
    portal: PortalDomain
    /** The executor the burn's record names. */
    executor: Hex
    l1: PublicClient
    /** The message to release, from its own request or else the owner's recovery events. */
    target: Pick<ReleaseTarget, "withdrawalId" | "finalizationRequest">
  },
): FinalizationBuilder {
  const { withdrawalId, finalizationRequest } = ctx.target
  const { owner } = wallet
  const deps = {
    node: wallet.node,
    wallet: wallet.wallet,
    signer: wallet.signer,
    portal: ctx.portal,
    executor: ctx.executor,
    l1: ctx.l1,
  }
  return (burnTxHash, tipRecipient) =>
    buildWithdrawFinalizationCall(
      deps,
      finalizationRequest
        ? { burnTxHash, finalizationRequest, tipRecipient }
        : { burnTxHash, owner: owner!, withdrawalId, tipRecipient },
    )
}

/**
 * Guard the release of `target`, submit it, and keep what became of it on the message. Resolves to
 * the hash it mined under, which is another than was sent where the wallet sped it up. The
 * already-released read is the cheap honest refusal: the signature behind the calldata replays the
 * burn checkpoint's blocks, which is too expensive to spend on a withdrawal that is already done. A
 * relayer can still win the race after it, and then the portal reverts this transaction.
 */
export async function selfFinalizeWithdrawal(
  target: ReleaseTarget,
  deps: SelfFinalizeDeps,
): Promise<Hex> {
  const { localId, l2TxHash, withdrawalId } = target
  if (!l2TxHash) throw new WalletError("withdraw.notSubmitted", localId)
  const isSpent = deps.isSpent ?? isWithdrawalSpent
  if (withdrawalId && (await isSpent(deps.l1, deps.portal, withdrawalId))) {
    throw new WalletError("withdraw.alreadyReleased", withdrawalId)
  }

  let call
  try {
    call = await deps.build(l2TxHash, deps.channel.target)
  } catch (err) {
    if (!(err instanceof WithdrawFinalizationError)) throw err
    throw new WalletError(FINALIZATION_FAILURES[err.reason], undefined, { cause: err })
  }
  // The user agreed to release this message, so a call for another never reaches their wallet.
  if (withdrawalId && !sameHash(call.withdrawalId, withdrawalId))
    throw new WalletError(
      "invariant",
      `finalization: built for ${call.withdrawalId}, not ${withdrawalId}`,
    )

  // A relayer that released it first is the likely revert, otherwise the route the release runs
  // refused it.
  const reverted = async (detail: string) =>
    (await bestEffort("withdraw.releaseUnread", isSpent(deps.l1, deps.portal, call.withdrawalId)))
      ? new WalletError("withdraw.alreadyReleased", call.withdrawalId)
      : new WalletError("withdraw.finalizeReverted", detail)
  let hash: Hex
  try {
    hash = await deps.channel.sendTransaction(call.to, call.data)
  } catch (err) {
    // The injected wallet's channel estimates gas by running the release, so one that reverts fails
    // here, before anything is sent. Only the node's revert detail is kept: the errors around it
    // carry the calldata, which the error report would show.
    const revert = err instanceof BaseError && err.walk((e) => e instanceof ExecutionRevertedError)
    if (!(revert instanceof ExecutionRevertedError)) throw err
    throw await reverted(diagnosticText(revert, "details"))
  }
  // Read now, not as the exit opened: an earlier try from the same sheet may have changed it.
  const record = await bestEffort("storage.unavailable", deps.store.get(localId))
  const prior =
    record &&
    withdrawalMessages(record).find((m) => !withdrawalId || sameHash(m.withdrawalId, withdrawalId))
      ?.manualRelease?.hash
  // Only the submission: the tracker alone says the message is released, once it sees that on chain.
  // It is on L1 whether or not this is saved, so a failed save is not a failed release.
  const keep = (release: ManualRelease) =>
    bestEffort(
      "storage.unavailable",
      deps.store.apply(localId, {
        type: "manualRelease",
        withdrawalId,
        release,
        sent: hash,
        prior,
        ...burnSeen(target),
      }),
    )
  // Before the receipt, which a closed tab never reads.
  await keep({ hash, state: "pending" })
  let mined = hash
  let replaced = false
  const succeeded = await deps.channel.waitForReceipt(hash, (by) => {
    if (by.reason === "repriced") mined = by.hash
    else replaced = true
  })
  // The receipt is another call's then, so what was sent has none and stays `pending`.
  if (replaced) throw await reverted(`finalization ${hash} was replaced`)
  await keep({ hash: mined, state: succeeded ? "succeeded" : "failed" })
  if (!succeeded) throw await reverted(`finalization ${mined} reverted`)
  return mined
}

/** The code of each classified builder failure. */
const FINALIZATION_FAILURES: Readonly<Record<WithdrawFinalizationFailure, ErrorCode>> = {
  "already-finalized": "withdraw.alreadyReleased",
  "not-yet-finalizable": "withdraw.notFinalizable",
  "enclave-unavailable": "withdraw.enclaveUnreachable",
}

/** What one read of L1 says of a burn's messages, all at one block. */
async function readMessages(
  record: WithdrawalRecord,
  l1: PublicClient,
  portal: Address,
): Promise<{ unspent: Hex[]; allSpent: boolean }> {
  const messages = withdrawalMessages(record)
  const ids = messages.flatMap((m) => m.withdrawalId ?? [])
  const reads = await new L1WithdrawalFinalizationReader(l1, { portal }).spentMany(ids)
  const reading = (spent: boolean) =>
    ids.filter((_, i) => {
      const read = reads[i]
      return read.status === "success" && read.result === spent
    })
  return { unspent: reading(false), allSpent: reading(true).length === messages.length }
}

/**
 * The message the exit of `record` opens on. A burn of one opens on its own with no read. For one of
 * several, L1 is asked which are left: refused when all are released, which wakes the tracker to
 * save it, and when L1 did not answer for any that is left. `attempted`: the releases of this page
 * that failed, oldest first.
 */
export async function openRelease(
  record: WithdrawalRecord,
  attempted: readonly ReleaseTarget[],
  session: SelfFinalizeOptions["session"],
): Promise<ReleaseTarget> {
  const only = releaseTarget(record)
  if (only) return only
  const { l1Client } = session.page.chain
  const { portal } = await releaseWiring(record, session)
  const { unspent, allSpent } = await readMessages(record, l1Client(), portal).catch(
    (cause: unknown) => {
      throw new WalletError("withdraw.releaseUnread", record.localId, { cause })
    },
  )
  const target = releaseTarget(record, unspent, attempted)
  if (target) return target
  if (!allSpent) {
    const code = unspent.length ? "withdraw.linkRelayerOnly" : "withdraw.releaseUnread"
    throw new WalletError(code, record.localId)
  }
  void session.wake(session.withdrawalTracker)
  throw new WalletError("withdraw.alreadyReleased", record.localId)
}

export interface SelfFinalizeOptions {
  /** Injected-wallet mode: pins the submitting (and tipped) account to the app's selection. */
  from?: Hex
  /** The deployment the burn was made on; Main's live one when absent. A Savings move out's is Savings'. */
  tuple?: OxideEnvTuple
  onHelperOpened?: (submitUrl: string) => void
  onStage?: (stage: L1ExitStage) => void
  /** The session whose burn this is. */
  session: Pick<WithdrawSession, "withdrawals" | "page" | "wake" | "withdrawalTracker">
  /** Stands in for the calldata where the front has neither a node nor an enclave: the dev demo's. */
  stubBuilder?: (portal: Address, target: ReleaseTarget) => Promise<FinalizationBuilder | undefined>
}

/**
 * The amount an exit shows for `target`, in its summary, its confirmation and what the user signs
 * under. A burn's one message shows its record's own `amount`, which on a link is what the recipient
 * is paid. One of several shows what it takes from the balance.
 */
export function releaseAmount(
  record: Pick<WithdrawalRecord, "amount" | "messages" | "tokenDecimals" | "tokenSymbol">,
  target: Pick<ReleaseTarget, "amount"> | undefined,
): string {
  const shown =
    record.messages.length > 1 && target?.amount !== undefined
      ? formatUnits(target.amount, record.tokenDecimals)
      : record.amount
  return `${shown} ${displayTokenSymbol(record.tokenSymbol)}`
}

/**
 * Where the finalization is signed, and who takes the relayer tip. No destination is ever asked
 * for: the payee is fixed by the burn. An injected wallet submits and is tipped. The desktop
 * launcher's helper page picks its account only after the calldata is built — the bridge carries a
 * finished transaction and reports back only its hash — so there the tip and the subsidy go to the
 * withdrawal's own recipient instead of the submitter. On a swap the payee is the escrow, not the
 * recipient, and the helper says so rather than naming an address this transaction does not pay.
 */
export async function finalizeChannel(params: {
  config: Pick<PageChainConfig, "l1ChainId">
  record: Parameters<typeof releaseAmount>[0] &
    Pick<WithdrawalRecord, "recipient" | "swapOutput" | "swapEscrow">
  target: Pick<ReleaseTarget, "amount">
  /** App-owned client: the helper page's wallet is not ours to poll. */
  publicClient: PublicClient
  opts: SelfFinalizeOptions
}): Promise<L1ExitChannel> {
  const { config, record, target, opts } = params
  const { l1 } = opts.session.page.platform
  if (!l1.viaHelperPage()) return await l1.walletChannel({ from: opts.from, onStage: opts.onStage })
  const { final, viaEscrow } = withdrawalRecipients(record)
  return l1.helperPageChannel({
    destination: final,
    chainId: config.l1ChainId,
    publicClient: params.publicClient,
    display: {
      title: "Finalize your zk.money withdrawal",
      lines: [
        ["Amount", releaseAmount(record, target)],
        viaEscrow ? ["Released to", `Swap escrow for ${final}`] : ["Recipient", final],
      ],
    },
    onHelperOpened: opts.onHelperOpened,
    onStage: opts.onStage,
  })
}

/**
 * Release `target`, the message of `record` its exit opened on, over whichever channel this build
 * has. Resolves to the L1 tx hash, or to undefined where a relayer released it first and L1 does not
 * show the burn's others all released: the exit's next opening takes one of those. A null wallet is
 * refused here — it means the session is locked or still connecting — and so is a link's record that
 * kept no message this wallet can release.
 */
export async function selfFinalize(
  record: WithdrawalRecord,
  target: ReleaseTarget | undefined,
  wallet: FinalizeWallet | null,
  opts: SelfFinalizeOptions,
): Promise<Hex | undefined> {
  const { config, chain } = opts.session.page
  const publicClient = chain.l1Client()
  const wiring = await releaseWiring(record, opts.session, opts.tuple)
  if (!target) throw new WalletError("withdraw.linkRelayerOnly", record.localId)
  const ctx = { portal: wiring.portal, l1: publicClient }
  const build =
    (await opts.stubBuilder?.(wiring.portal, target)) ??
    walletFinalizationBuilder(needWallet(wallet), {
      portal: await chain.portalDomain(wiring.portal).read(),
      executor: wiring.plainWithdrawalExecutor,
      l1: publicClient,
      target,
    })
  const channel = await finalizeChannel({ config, record, target, publicClient, opts })

  try {
    return await selfFinalizeWithdrawal(target, {
      channel,
      build,
      ...ctx,
      store: opts.session.withdrawals,
    })
  } catch (error) {
    const released = error instanceof WalletError && error.code === "withdraw.alreadyReleased"
    if (!released || withdrawalMessages(record).length === 1) throw error
    void opts.session.wake(opts.session.withdrawalTracker)
    const read = await bestEffort(
      "withdraw.releaseUnread",
      readMessages(record, publicClient, wiring.portal),
    )
    // "Already released" is said of the whole withdrawal.
    if (read?.allSpent) throw error
    return undefined
  }
}

/** What releases `record`'s burn: its own deployment, else the one `tuple` or the page lists. */
async function releaseWiring(
  record: WithdrawalRecord,
  session: Pick<SelfFinalizeOptions["session"], "page">,
  tuple?: OxideEnvTuple,
): Promise<WithdrawalWiring> {
  const wiring =
    recordWiring(record) ??
    legacyWiring(
      record,
      resolveWithdrawalWiring(tuple ?? (await session.page.chain.oxideTuple.read())),
    )
  if (!wiring) throw new WalletError("withdraw.finalizeUnavailable", record.localId)
  return wiring
}

/** The deployment and executor the record's burn paid, which release it whatever the bridge lists now. */
function recordWiring(record: WithdrawalRecord): WithdrawalWiring | null {
  const deployment = record.deployment
  if (!deployment?.executor) return null
  return {
    portal: deployment.portal,
    l2Token: deployment.l2Token,
    plainWithdrawalExecutor: deployment.executor,
  }
}

/**
 * A record from before executor stamps paid the executor its bridge listed. Only `listed`'s portal can
 * release it, so a burn on another deployment is refused before the enclave signs.
 */
function legacyWiring(
  record: WithdrawalRecord,
  listed: WithdrawalWiring | null,
): WithdrawalWiring | null {
  const portal = record.deployment?.portal
  if (listed && portal && portal.toLowerCase() !== listed.portal.toLowerCase()) {
    throw new WalletError("withdraw.earlierDeployment", portal)
  }
  return listed
}

function needWallet(wallet: FinalizeWallet | null): FinalizeWallet {
  if (!wallet) throw new WalletError("account.unlockWithPasskey")
  return wallet
}
