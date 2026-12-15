/**
 * Send + request rails to a saved contact. Send is a ClaimFPC-sponsored
 * `TokenService.sendTokenSponsored` — the same gasless rail as withdraw and paylink, so a first-ever
 * send folds the subscription (and account setup) into its own batch; the recipient discovers the
 * transfer from the chain (`Transfer.meta` carries tag / memo / request id). Request is an XMTP
 * announce, persisted to the requests store only on confirmed delivery.
 */
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { bestEffort } from "@obsidion/core/errors"
import { RAIL_REGISTERED, nextOperationId } from "@obsidion/sdk"
import {
  accountContacts,
  trackSubmission,
  TxInFlightError,
  WalletError,
  type Contacts,
  accountKitOf,
  type AccountKit,
  type Page,
  type QueryEntry,
  type RegistryTagResolution,
  type Requests,
  type Session,
  type SponsorParts,
  RequestBroadcaster,
  noteSubscribed,
} from "@obsidion/front-core/headless"
import { parseUnits } from "viem"
import { runOperation, type OperationHandle } from "../../operations/operations"
import { flowCancelled } from "../../operations/flowCancelled"
import { messagingClient } from "./inbox"
import { resolveTagForCommit } from "./registryResolution"
import { payeeName } from "../../contactName"

export type PayStage = "resolving" | "proving" | "submitting"

/** The session a contact send runs in: its sponsor's parts and the front's page. */
export type SendSession = Session & SponsorParts & { page: Page }

/** The session a contact pay runs in: a send's, and the account's requests. */
export type ContactSession = SendSession & { requests: Requests }

type ContactPayKit = AccountKit & { session: SendSession; contacts: Contacts }

/** The wallet token's logo, which a send's row keeps. */
export type WalletAsset = { logo: string }

/** The front-core reads a contact send makes, which its tests replace. */
export interface ContactSendReads {
  /** Watches the send's proof for the hash the node was handed. */
  trackSubmission: typeof trackSubmission
}

const READS: ContactSendReads = { trackSubmission }

/** A page that reads a tag's Registry resolution through its one Query. */
export type TagResolutionPage = {
  page: { chain: { tagResolution(tag: string): QueryEntry<RegistryTagResolution> } }
}

/**
 * Whether `tag` has upgraded, read from the cached manifest before the user enters an amount. A
 * failed read answers true: the commit-time resolution is the guard.
 */
export async function recipientUpgraded(session: TagResolutionPage, tag: string): Promise<boolean> {
  const resolution = await bestEffort(
    "contact.unavailable",
    (async () => session.page.chain.tagResolution(tag).read())(),
  )
  return resolution?.status !== "staleRollup"
}

async function resolveContact(session: Pick<ContactSession, "page">, tag: string) {
  const resolved = await resolveTagForCommit(session.page, tag)
  // Still on a retired rollup, so funds sent now would not reach them.
  if (resolved.status === "staleRollup")
    throw new WalletError("contact.notUpgraded", undefined, { data: { tag } })
  if (resolved.status !== "resolved")
    throw new WalletError("contact.unregistered", `@${tag}`, { data: { tag } })
  return resolved
}

/**
 * Send `amountDisplay` to the contact's registry-resolved L2 address and wait for the mine. The
 * recipient discovers it from the chain — the send carries the sender tag / memo / request id in
 * `Transfer.meta`.
 *
 * The operation is the send's record: it takes what the row shows before the proof, because the
 * screen can close mid-flight and the contact chat is where the user lands. Its three states are
 * the tx's own: no hash while proving, the real hash, saved before the node takes the tx, then
 * settled. The chat draws them as a spinner, one tick, two ticks.
 */
export function sendToContact(
  session: SendSession,
  args: {
    tag: string
    senderTag: string
    amountDisplay: string
    /** The requester's L2 address, whole from a link or its first bytes from a Receive code. */
    requesterPin?: string
    note?: string
    /** Payment request this send fulfills; rides the on-chain `Transfer.meta`. */
    requestId?: string
    /**
     * Save the resolved tag as a contact. It is saved as `autoAdded` before the send's row shows, so
     * the send shows its name, and becomes a contact for requests only once the send lands.
     */
    saveContact?: boolean
    walletAsset: WalletAsset
    /**
     * Runs the send up to its passkey, then waits for this to resolve: the row shows and the
     * passkey asks only then. Reject it with `new Error("Cancelled")` to drop the send unseen.
     */
    confirmGate?: Promise<unknown>
  },
  onStage: (stage: PayStage) => void,
  reads: ContactSendReads = READS,
): Promise<{ txHash: string; contactUnsaved?: boolean }> {
  // Correlates the TEE and prove benchmark legs → one tx_timing analytics event, and keys the
  // operation that is this send's record (there is no txHash until the wallet reaches Mining).
  const operationId = nextOperationId("send")
  return runOperation(
    session,
    flowCancelled(session.page.platform),
    {
      operationId,
      flow: "send",
      summary: `$${args.amountDisplay} to ${payeeName(
        session.contacts?.view.get().records ?? [],
        args.tag,
      )}`,
    },
    (op) => sendToContactFlow(op, session, args, onStage, reads),
    (r) => r.txHash,
  )
}

async function sendToContactFlow(
  op: OperationHandle,
  session: SendSession,
  args: {
    tag: string
    senderTag: string
    amountDisplay: string
    requesterPin?: string
    note?: string
    /** Payment request this send fulfills; rides the on-chain `Transfer.meta`. */
    requestId?: string
    saveContact?: boolean
    walletAsset: WalletAsset
    confirmGate?: Promise<unknown>
  },
  onStage: (stage: PayStage) => void,
  reads: ContactSendReads,
): Promise<{ txHash: string; contactUnsaved?: boolean }> {
  onStage("resolving")
  const deps = { ...(await accountKitOf(session)), session, contacts: accountContacts(session) }
  const resolved = await resolveContact(session, args.tag)
  // The tag must still name the account the request was made for, or the funds go to its new one.
  if (
    args.requesterPin &&
    !resolved.l2Address.toLowerCase().startsWith(args.requesterPin.toLowerCase())
  ) {
    throw new WalletError("contact.requestMismatch", `@${args.tag}`, { data: { tag: args.tag } })
  }
  const contact = { name: args.tag, address: resolved.l2Address, verified: true, tag: args.tag }
  let added = false
  if (args.saveContact) {
    const unapproved = { ...contact, autoAdded: true }
    added =
      (await bestEffort("contact.unsaved", deps.contacts.addOrMergeContact(unapproved))) ===
      unapproved
  }
  return sendResolved(op, deps, args, resolved.l2Address, onStage, reads).catch(async (err) => {
    // A send that may still land keeps the row; one that cannot takes back the row it added.
    if (added && !(err instanceof TxInFlightError)) {
      await bestEffort(
        "storage.unavailable",
        deps.contacts.removeEntry({ address: contact.address }),
      )
    }
    throw err
  })
}

async function sendResolved(
  op: OperationHandle,
  deps: ContactPayKit,
  args: Parameters<typeof sendToContactFlow>[2],
  l2Address: string,
  onStage: (stage: PayStage) => void,
  reads: ContactSendReads,
): Promise<{ txHash: string; contactUnsaved?: boolean }> {
  const contact = { name: args.tag, address: l2Address, verified: true, tag: args.tag }
  const [sponsor, token, resolveSpendMetadata] = await Promise.all([
    deps.session.page.sponsors.context(deps, RAIL_REGISTERED),
    deps.tokenService.fetchTokenInformation(),
    deps.account.makeSpendMetadataResolver(),
  ])

  onStage("proving")
  const { operationId } = op
  const { walletAsset } = args
  const transfer = () =>
    op.transfer({
      kind: "send",
      payload: {
        networkId: deps.wallet.networkId.toLowerCase(),
        token: {
          address: token.address,
          name: token.name,
          symbol: token.symbol,
          decimals: token.decimals,
          logo: walletAsset.logo,
        },
        amountAtomic: parseUnits(args.amountDisplay, token.decimals).toString(),
        to: l2Address,
        toTag: args.tag,
        ...(args.note ? { memo: args.note } : {}),
        // Lets the feed hide the request this send pays while it is pending.
        ...(args.requestId ? { requestId: args.requestId } : {}),
      },
    })
  // A prepared send shows its row once the person confirms it.
  const confirmGate = args.confirmGate?.then(transfer)
  // A send that fails before its gate leaves the gate's rejection to no one.
  if (confirmGate) void Promise.allSettled([confirmGate])
  if (!confirmGate) await transfer()
  const submission = reads.trackSubmission(deps.session.page.prover.progress, operationId)

  // Resolves on the L2 receipt: the sponsored rail owns simulate/attest/prove/submit as one step,
  // so there is no pre-mine handle to broadcast against.
  let result
  try {
    result = await deps.tokenService.sendTokenSponsored(
      AztecAddress.fromStringUnsafe(l2Address),
      args.amountDisplay,
      sponsor,
      {
        resolveSpendMetadata,
        userAccount: deps.account,
        operationId,
        requestId: args.requestId,
        senderTag: args.senderTag,
        recipientTag: args.tag,
        memo: args.note,
        // The operation is the send's record: one that did not save the hash sends nothing.
        onTxHash: op.sent,
        ...(confirmGate && { confirmGate, signAfterConfirm: true }),
      },
    )
  } catch (err) {
    // Failed only if the send never reached the node or a receipt says so; past the submit boundary
    // the operation stays sent for the chain to settle.
    const inFlight = await submission.survived(deps.wallet.node)
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
    if (inFlight) throw new TxInFlightError(inFlight, err)
    throw err
  } finally {
    submission.stop()
  }
  if (sponsor.subscribe) noteSubscribed(deps, sponsor.fpcAddress, sponsor.railId)
  deps.session.oweFpcRefuel({ address: sponsor.fpcAddress, artifact: sponsor.fpcArtifact })
  const txHash = result.txHash
  onStage("submitting")
  // Paying someone makes them a contact whose requests show as a contact's.
  if (!args.saveContact) {
    void bestEffort("contact.unsaved", deps.contacts.approveAutoAdded(l2Address))
    return { txHash }
  }
  const saved = await bestEffort(
    "contact.unsaved",
    deps.contacts.addEntry(contact).then(() => true),
  )
  return saved ? { txHash } : { txHash, contactUnsaved: true }
}

/** A payment request to a contact, as its screen typed it. */
export interface ContactRequest {
  tag: string
  requesterTag: string
  amountDisplay: string
  note?: string
}

/**
 * Announce a payment request over XMTP and persist the outgoing row on delivery. It waits for the
 * account's services, then its client, until `signal`, the screen's, aborts, and once it has, it
 * rejects `aborted` without sending. The services come first because waiting for them asks for the
 * wallet, and the client builds only from a built account.
 */
export async function requestFromContact(
  session: ContactSession,
  args: ContactRequest,
  signal: AbortSignal,
): Promise<void> {
  const { tokenService, wallet } = await accountKitOf(session, signal)
  const broadcaster = new RequestBroadcaster(await messagingClient(session, signal))
  const resolved = await resolveContact(session, args.tag)
  const token = await tokenService.fetchTokenInformation()
  // A field: the fulfilling send carries it in the on-chain `Transfer.meta`.
  const requestId = Fr.random().toString()
  const amountAtomic = parseUnits(args.amountDisplay, token.decimals).toString()

  const status = await broadcaster.announce(
    {
      recipientXmtpAddress: resolved.xmtpAddress,
      requestId,
      requesterTag: args.requesterTag,
      amountAtomic,
      token: { address: token.address, symbol: token.symbol, decimals: token.decimals },
      // The wire value a receiver compares: another network's packet is dropped.
      networkId: wallet.networkId,
      note: args.note,
    },
    signal,
  )
  if (status.status === "skipped") throw new WalletError("contact.cannotReceive", status.reason)
  if (status.status === "failed") throw new WalletError(status.failure.code, status.failure.detail)

  await session.requests.add({
    id: requestId,
    contactTag: args.tag,
    asset: token.symbol,
    direction: "outgoing",
    status: "pending",
    note: args.note,
    createdAt: session.page.now(),
    kind: "contact",
    tokenAddress: token.address,
    amountAtomic,
    tokenDecimals: token.decimals,
    networkId: wallet.networkId,
  })
}

export type ContactPayRequest = {
  id: string
  source?: "link"
  requesterPin?: string
}

type RunContactPayArgs =
  | {
      mode: "send"
      session: ContactSession
      tag: string
      senderTag: string
      amountDisplay: string
      note?: string
      request?: ContactPayRequest
      saveUnsavedRequester?: boolean
      walletAsset: WalletAsset
    }
  | {
      mode: "request"
      session: ContactSession
      tag: string
      senderTag: string
      amountDisplay: string
      note?: string
      /** The screen's: the request stops waiting for its client once it aborts. */
      signal: AbortSignal
    }

/** Confirm-CTA body: send or request, then fulfill if this send closes a request. */
export async function runContactPay(
  args: RunContactPayArgs,
  onStage: (stage: PayStage) => void,
  reads: ContactSendReads = READS,
): Promise<{ txHash?: string; contactUnsaved?: boolean }> {
  if (args.mode === "send") {
    return sendToContact(
      args.session,
      {
        tag: args.tag,
        senderTag: args.senderTag,
        amountDisplay: args.amountDisplay,
        requesterPin: args.request?.requesterPin,
        note: args.note,
        requestId: args.request?.id,
        saveContact: !!args.request && args.saveUnsavedRequester,
        walletAsset: args.walletAsset,
      },
      onStage,
      reads,
    )
  }
  onStage("submitting")
  await requestFromContact(
    args.session,
    {
      tag: args.tag,
      requesterTag: args.senderTag,
      amountDisplay: args.amountDisplay,
      note: args.note,
    },
    args.signal,
  )
  return {}
}
