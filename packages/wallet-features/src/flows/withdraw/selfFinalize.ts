/**
 * The self-finalize exit in the browser: when no relayer has released a proven withdrawal, the user
 * submits its `OxidePortal.withdraw` call themselves. Nobody chooses the payee: the burn named the
 * recipient before it was ever signed. The call names who takes the relayer tip the burn offered,
 * plus the deployment's withdrawal subsidy: the channel's `target`.
 *
 * The sdk owns the calldata (`buildWithdrawFinalizationCall`), from the finalization request the
 * record kept or the burn's recovery events; this file supplies the browser collaborators — the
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
import { BaseError, ExecutionRevertedError, type Address, type Hex, type PublicClient } from "viem"
import {
  buildWithdrawFinalizationCall,
  isWithdrawalSpent,
  WithdrawFinalizationError,
  type PortalDomain,
  type RegisteredTeeSigner,
  type WithdrawFinalizationCall,
  type WithdrawFinalizationFailure,
} from "@obsidion/sdk"
import {
  bestEffort,
  canBuildRelease,
  resolveWithdrawalWiring,
  WalletError,
  withdrawalMessageFacts,
  withdrawalMessageFields,
  withdrawalRecipients,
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
  /** Reads the burn's recovery events. A record that kept its finalization request needs neither this nor `owner`. */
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
 * What finalizing `record` needs from this page, null until it is ready: the node, the co-signer of
 * the deployment the burn named, and, for a record with no finalization request, the unlocked
 * account that burned. `own` is the burn's deployment and co-signer where the caller resolved it.
 */
export async function finalizeWalletFor(
  session: Pick<WithdrawSession, "wallet" | "account" | "teeSigner" | "page">,
  record: WithdrawalRecord,
  ready: FinalizeReady,
  own?: { signer: RegisteredTeeSigner },
): Promise<FinalizeWallet | null> {
  const account = ready.account ? session.account : undefined
  const l2Token = record.deployment?.l2Token
  if (!ready.wallet || !(account || withdrawalMessageFacts(record).finalizationRequest)) return null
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
    /** The record's finalization request, else the owner's recovery events give the burn's data. */
    finalizationRequest?: Hex
  },
): FinalizationBuilder {
  const { finalizationRequest } = ctx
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
        : { burnTxHash, owner: owner!, tipRecipient },
    )
}

/**
 * Guard the finalization, then submit it. The already-released read is the cheap honest refusal:
 * the signature behind the calldata replays the burn checkpoint's blocks, which is too expensive
 * to spend on a withdrawal that is already done. A relayer can still win the race after it, and
 * then the portal reverts this transaction.
 */
export async function selfFinalizeWithdrawal(
  record: WithdrawalRecord,
  deps: SelfFinalizeDeps,
): Promise<Hex> {
  if (!record.l2TxHash) throw new WalletError("withdraw.notSubmitted", record.localId)
  const isSpent = deps.isSpent ?? isWithdrawalSpent
  const { withdrawalId } = withdrawalMessageFacts(record)
  if (withdrawalId && (await isSpent(deps.l1, deps.portal, withdrawalId))) {
    throw new WalletError("withdraw.alreadyReleased", withdrawalId)
  }

  let call
  try {
    call = await deps.build(record.l2TxHash, deps.channel.target)
  } catch (err) {
    if (!(err instanceof WithdrawFinalizationError)) throw err
    throw new WalletError(FINALIZATION_FAILURES[err.reason], undefined, { cause: err })
  }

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
  if (!(await deps.channel.waitForReceipt(hash)))
    throw await reverted(`finalization ${hash} reverted`)
  // Deliberately phase-preserving: only the tracker's `isSpent` pass may write `done`, and it needs
  // to see the release on chain. Read the phase and the epoch back rather than echoing the
  // snapshot: the tracker can write `done` or demote the record while the receipt is awaited, and
  // the snapshot would rewind the one and un-fence the other.
  const current = (await deps.store.get(record.l2TxHash)) ?? record
  await deps.store.apply(record.l2TxHash, {
    type: "patch",
    fields: {
      phase: current.phase,
      ...withdrawalMessageFields({ finalizeTxHash: hash }),
      reorgEpoch: current.reorgEpoch,
    },
  })
  return hash
}

/** The code of each classified builder failure. */
const FINALIZATION_FAILURES: Readonly<Record<WithdrawFinalizationFailure, ErrorCode>> = {
  "already-finalized": "withdraw.alreadyReleased",
  "not-yet-finalizable": "withdraw.notFinalizable",
  "enclave-unavailable": "withdraw.enclaveUnreachable",
}

export interface SelfFinalizeOptions {
  /** Injected-wallet mode: pins the submitting (and tipped) account to the app's selection. */
  from?: Hex
  /** The deployment the burn was made on; Main's live one when absent. A Savings move out's is Savings'. */
  tuple?: OxideEnvTuple
  onHelperOpened?: (submitUrl: string) => void
  onStage?: (stage: L1ExitStage) => void
  /** The session whose burn this is. */
  session: Pick<WithdrawSession, "withdrawals" | "page">
  /** Stands in for the calldata where the front has neither a node nor an enclave: the dev demo's. */
  stubBuilder?: (portal: Address) => Promise<FinalizationBuilder | undefined>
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
  record: Pick<
    WithdrawalRecord,
    "recipient" | "amount" | "tokenSymbol" | "swapOutput" | "swapEscrow"
  >
  /** App-owned client: the helper page's wallet is not ours to poll. */
  publicClient: PublicClient
  opts: SelfFinalizeOptions
}): Promise<L1ExitChannel> {
  const { config, record, opts } = params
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
        ["Amount", `${record.amount} ${displayTokenSymbol(record.tokenSymbol)}`],
        viaEscrow ? ["Released to", `Swap escrow for ${final}`] : ["Recipient", final],
      ],
    },
    onHelperOpened: opts.onHelperOpened,
    onStage: opts.onStage,
  })
}

/**
 * Finalize `record` over whichever channel this build has. Resolves to the L1 tx hash. A null
 * wallet is refused here — it means the session is locked or still connecting.
 */
export async function selfFinalize(
  record: WithdrawalRecord,
  wallet: FinalizeWallet | null,
  opts: SelfFinalizeOptions,
): Promise<Hex> {
  const { config, chain } = opts.session.page
  const publicClient = chain.l1Client()
  const wiring =
    recordWiring(record) ??
    legacyWiring(record, resolveWithdrawalWiring(opts.tuple ?? (await chain.oxideTuple.read())))
  if (!wiring) throw new WalletError("withdraw.finalizeUnavailable", record.localId)
  if (!canBuildRelease(record)) throw new WalletError("withdraw.linkRelayerOnly", record.localId)
  const ctx = { portal: wiring.portal, l1: publicClient }
  const build =
    (await opts.stubBuilder?.(wiring.portal)) ??
    walletFinalizationBuilder(needWallet(wallet), {
      portal: await chain.portalDomain(wiring.portal).read(),
      executor: wiring.plainWithdrawalExecutor,
      l1: publicClient,
      finalizationRequest: withdrawalMessageFacts(record).finalizationRequest,
    })
  const channel = await finalizeChannel({ config, record, publicClient, opts })

  return await selfFinalizeWithdrawal(record, {
    channel,
    build,
    ...ctx,
    store: opts.session.withdrawals,
  })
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
