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

export type ContactSession = Session & SponsorParts & { page: Page; requests: Requests }

type ContactPayKit = AccountKit & { session: ContactSession; contacts: Contacts }

export type WalletAsset = { logo: string }

export interface ContactSendReads {
  trackSubmission: typeof trackSubmission
}

const READS: ContactSendReads = { trackSubmission }

export type TagResolutionPage = {
  page: { chain: { tagResolution(tag: string): QueryEntry<RegistryTagResolution> } }
}

export async function recipientUpgraded(session: TagResolutionPage, tag: string): Promise<boolean> {
  const resolution = await bestEffort(
    "contact.unavailable",
    (async () => session.page.chain.tagResolution(tag).read())(),
  )
  return resolution?.status !== "staleRollup"
}

async function resolveContact(session: Pick<ContactSession, "page">, tag: string) {
  const resolved = await resolveTagForCommit(session.page, tag)
  if (resolved.status === "staleRollup")
    throw new WalletError("contact.notUpgraded", undefined, { data: { tag } })
  if (resolved.status !== "resolved")
    throw new WalletError("contact.unregistered", `@${tag}`, { data: { tag } })
  return resolved
}

export function sendToContact(
  session: ContactSession,
  args: {
    tag: string
    senderTag: string
    amountDisplay: string
    requesterPin?: string
    note?: string
    requestId?: string
    saveContact?: boolean
    walletAsset: WalletAsset
  },
  onStage: (stage: PayStage) => void,
  reads: ContactSendReads = READS,
): Promise<{ txHash: string; contactUnsaved?: boolean }> {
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
  session: ContactSession,
  args: {
    tag: string
    senderTag: string
    amountDisplay: string
    requesterPin?: string
    note?: string
    requestId?: string
    saveContact?: boolean
    walletAsset: WalletAsset
  },
  onStage: (stage: PayStage) => void,
  reads: ContactSendReads,
): Promise<{ txHash: string; contactUnsaved?: boolean }> {
  onStage("resolving")
  const deps = { ...(await accountKitOf(session)), session, contacts: accountContacts(session) }
  const resolved = await resolveContact(session, args.tag)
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
      (await bestEffort("contact.unsaved", deps.contacts.mergeContact(unapproved))) === unapproved
  }
  return sendResolved(op, deps, args, resolved.l2Address, onStage, reads).catch(async (err) => {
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
  await op.transfer({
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
      ...(args.requestId ? { requestId: args.requestId } : {}),
    },
  })
  const submission = reads.trackSubmission(deps.session.page.prover.progress, operationId)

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
        onTxHash: op.sent,
      },
    )
  } catch (err) {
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
  if (!args.saveContact) {
    void bestEffort("contact.unsaved", deps.contacts.approveContact(l2Address))
    return { txHash }
  }
  const saved = await bestEffort(
    "contact.unsaved",
    deps.contacts.addEntry(contact).then(() => true),
  )
  return saved ? { txHash } : { txHash, contactUnsaved: true }
}

export interface ContactRequest {
  tag: string
  requesterTag: string
  amountDisplay: string
  note?: string
}

export async function requestFromContact(
  session: ContactSession,
  args: ContactRequest,
  signal: AbortSignal,
): Promise<void> {
  const { tokenService, wallet } = await accountKitOf(session, signal)
  const broadcaster = new RequestBroadcaster(await messagingClient(session, signal))
  const resolved = await resolveContact(session, args.tag)
  const token = await tokenService.fetchTokenInformation()
  const requestId = Fr.random().toString()
  const amountAtomic = parseUnits(args.amountDisplay, token.decimals).toString()

  const status = await broadcaster.announce(
    {
      recipientXmtpAddress: resolved.xmtpAddress,
      requestId,
      requesterTag: args.requesterTag,
      amountAtomic,
      token: { address: token.address, symbol: token.symbol, decimals: token.decimals },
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
      signal: AbortSignal
    }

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
