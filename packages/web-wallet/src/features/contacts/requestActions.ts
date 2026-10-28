/**
 * Request-row actions shared by the contact chat and the activity feed, over the session's
 * requests. Decline signals the requester over
 * XMTP, remind re-announces the stored row, cancel is a local status flip.
 */
import {
  getActiveNetworkId,
  potKindOf,
  resolveAssetConstants,
  type SignalAcceptedInput,
} from "@obsidion/front-core"
import { buildPaymentRequestAccepted } from "@obsidion/sdk"
import { getConfig } from "../../config/env"
import type { PotInvite } from "../paylink/potDraft"
import { potInviteRequestId } from "../paylink/potDraft"
import { isDemoMode } from "../../dev/demoFlag"
import { fireEvent, requestAmountBucket } from "../../lib/analytics"
import { session } from "../../platform/session"
import { getRequestBroadcaster } from "../../platform/xmtp/xmtpLifecycle"
import { sendOrQueue } from "../group/messageOutbox"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { verifyTag } from "./registryResolution"
import { ownPotSigningPubkey } from "./ownPotKey"
import { announceOutgoingRequest, declineIncomingRequest } from "./requestFlow"

export { ownPotSigningPubkey }

export async function resolveXmtpAddress(tag: string): Promise<string | null> {
  return (await verifyTag(tag))?.xmtpAddress ?? null
}

export async function declineRequestById(id: string): Promise<boolean> {
  const { requests } = session()
  const row = await requests.get(id)
  const declined = await declineIncomingRequest(id, {
    store: requests,
    broadcaster: getRequestBroadcaster(),
    resolveXmtpAddress,
    // The rollup address published at boot — the wire value peers compare on receive.
    networkId: getActiveNetworkId()!,
  })
  if (declined) {
    fireEvent("request_declined", {
      source: "contact",
      amount_bucket: requestAmountBucket(row?.amount ?? 0),
    })
  }
  return declined
}

/**
 * The accept signal. Without it landing the creator cannot seat this member, so anything short of
 * a delivery is raised rather than returned as a status. Before this tab's messaging starts it
 * waits in the outbox instead.
 */
async function sendAccepted(
  creatorTag: string,
  args: Omit<SignalAcceptedInput, "recipientXmtpAddress">,
): Promise<void> {
  const recipientXmtpAddress = await resolveXmtpAddress(creatorTag)
  if (!recipientXmtpAddress) throw new Error(`@${creatorTag} has no messaging address`)
  const broadcaster = getRequestBroadcaster()
  if (!broadcaster) {
    await sendOrQueue(args.requestId, [creatorTag], buildPaymentRequestAccepted(args))
    return
  }
  const result = await broadcaster.signalAccepted({ ...args, recipientXmtpAddress })
  if (result.status !== "sent") {
    throw new Error(`join could not be delivered (${result.reason})`)
  }
}

/**
 * Join a pot or group invite: flip the local row and signal the creator with this account's
 * pot-signing pubkey and address.
 */
export async function acceptRequestById(id: string): Promise<boolean> {
  const store = session().requests
  const target = await store.get(id)
  if (!target?.contactTag) return false
  const signingPubkey = await ownPotSigningPubkey()
  await sendAccepted(target.contactTag, {
    requestId: id,
    networkId: target.networkId ?? getActiveNetworkId()!,
    signingPubkey,
    potKind: potKindOf(target),
    ...(loadWalletIdentity()?.address ? { joinerL2Address: loadWalletIdentity()!.address } : {}),
  })
  const { applied } = await store.accept(id)
  return applied
}

/**
 * Join from an invite link: same accept signal a contact invite sends, addressed by the
 * creator's tag and carrying this account's tag (the creator holds no row for us yet).
 */
export async function joinPotByInviteLink(invite: PotInvite): Promise<void> {
  const myTag = loadWalletIdentity()?.handle
  if (!myTag) throw new Error("wallet identity not ready")
  if (myTag.toLowerCase() === invite.creatorTag) throw new Error("this is your own invite")
  const signingPubkey = await ownPotSigningPubkey()
  await sendAccepted(invite.creatorTag, {
    requestId: potInviteRequestId(invite.draftId, myTag),
    networkId: getActiveNetworkId()!,
    signingPubkey,
    joinerTag: myTag,
    potKind: "pot",
    ...(loadWalletIdentity()?.address ? { joinerL2Address: loadWalletIdentity()!.address } : {}),
  })
}

export async function cancelRequestById(id: string): Promise<boolean> {
  const { applied } = await session().requests.cancel(id)
  return applied
}

/**
 * Re-announce a stored outgoing request over XMTP, recording the reminder once it is delivered.
 * `tokenAddress` comes from the asset context.
 */
export async function remindRequestById(id: string, tokenAddress?: string): Promise<boolean> {
  const store = session().requests
  // Demo mounts no XMTP; the reminder is acknowledged without a delivery.
  if (import.meta.env.DEV && isDemoMode()) {
    await store.markReminded(id, Date.now())
    return true
  }
  const target = await store.get(id)
  const broadcaster = getRequestBroadcaster()
  const requesterTag = loadWalletIdentity()?.handle
  if (!target || !broadcaster || !requesterTag || !tokenAddress) return false
  const config = getConfig()
  const walletAsset = resolveAssetConstants(config.network).DAI
  const delivered = await announceOutgoingRequest(target, {
    broadcaster,
    resolveXmtpAddress,
    requesterTag,
    networkId: getActiveNetworkId()!,
    token: { address: tokenAddress, symbol: walletAsset.symbol, decimals: walletAsset.decimals },
  })
  if (delivered) await store.markReminded(id, Date.now())
  return delivered
}
