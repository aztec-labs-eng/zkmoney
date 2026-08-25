/**
 * Request-row actions shared by the contact chat and the activity feed, wired to the web
 * singletons. Mirrors mobile's useRequestRowActions dispatch: decline signals the requester over
 * XMTP, remind re-announces the stored row, cancel is a local status flip.
 */
import {
  getActiveNetworkId,
  potKindOf,
  RequestStorage,
  resolveAssetConstants,
} from "@obsidion/front-core"
import { buildPaymentRequestAccepted, derivePotSigningPubkey, encodePotPubkey } from "@obsidion/sdk"
import { getConfig } from "../../config/env"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import type { PotInvite } from "../paylink/potDraft"
import { potInviteRequestId } from "../paylink/potDraft"
import { isDemoMode } from "../../dev/demoFlag"
import { fireEvent, requestAmountBucket } from "../../lib/analytics"
import { getRequestBroadcaster, getXmtpSender } from "../../platform/xmtp/xmtpLifecycle"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { verifyTag } from "./registryResolution"
import {
  announceOutgoingRequest,
  declineIncomingRequest,
  fulfillLinkRequest,
  fulfillRequest,
} from "./requestFlow"

export async function resolveXmtpAddress(tag: string): Promise<string | null> {
  return (await verifyTag(tag))?.xmtpAddress ?? null
}

export async function declineRequestById(id: string): Promise<boolean> {
  const row = await RequestStorage.get().findById(id)
  const declined = await declineIncomingRequest(id, {
    store: RequestStorage.get(),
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

/** This account's pot-signing pubkey (wire form); the creator commits it into the roster at setup. */
export async function ownPotSigningPubkey(): Promise<string> {
  const masterSecret = await getAuthService().getSecretKey()
  if (!masterSecret) throw new Error("wallet is locked. Unlock to join")
  return encodePotPubkey(await derivePotSigningPubkey(masterSecret))
}

/**
 * The accept signal, sent directly rather than through the broadcaster so it can carry the
 * joiner's own account address. Only the joiner knows which account they joined with, and the
 * creator seats that address rather than whatever their contact entry holds.
 */
async function sendAccepted(
  recipientXmtpAddress: string,
  args: Parameters<typeof buildPaymentRequestAccepted>[0],
): Promise<void> {
  const sender = getXmtpSender()
  if (!sender) throw new Error("messaging is not ready. Try again in a moment")
  const reachable = await sender.canMessage([recipientXmtpAddress])
  const key = recipientXmtpAddress.toLowerCase()
  if (!(reachable[key] === true || reachable[recipientXmtpAddress] === true)) {
    throw new Error("join could not be delivered (recipient-not-reachable)")
  }
  await sender.sendRequest(recipientXmtpAddress, buildPaymentRequestAccepted(args))
}

/**
 * Join a pot or group invite: flip the local row and signal the creator with this account's
 * pot-signing pubkey and address. Without the signal landing, the creator cannot seat this
 * member — so a failed send is an error here, not a warning.
 */
export async function acceptRequestById(id: string): Promise<boolean> {
  const store = RequestStorage.get()
  const target = await store.findById(id)
  if (!target?.contactTag) return false
  const signingPubkey = await ownPotSigningPubkey()
  const xmtpAddress = await resolveXmtpAddress(target.contactTag)
  if (!xmtpAddress) throw new Error(`@${target.contactTag} has no messaging address`)
  await sendAccepted(xmtpAddress, {
    requestId: id,
    networkId: target.networkId ?? getActiveNetworkId()!,
    signingPubkey,
    potKind: potKindOf(target),
    ...(loadWalletIdentity()?.address ? { joinerL2Address: loadWalletIdentity()!.address } : {}),
  })
  const { applied } = await store.applyStatus(id, "accepted")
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
  const xmtpAddress = await resolveXmtpAddress(invite.creatorTag)
  if (!xmtpAddress) throw new Error(`@${invite.creatorTag} has no messaging address`)
  await sendAccepted(xmtpAddress, {
    requestId: potInviteRequestId(invite.draftId, myTag),
    networkId: getActiveNetworkId()!,
    signingPubkey,
    joinerTag: myTag,
    potKind: "pot",
    ...(loadWalletIdentity()?.address ? { joinerL2Address: loadWalletIdentity()!.address } : {}),
  })
}

export async function cancelRequestById(id: string): Promise<boolean> {
  const { applied } = await RequestStorage.get().applyStatus(id, "cancelled")
  return applied
}

/** Payer side after a fulfilling send lands: flip the local row and signal the requester. */
export async function fulfillRequestById(id: string, txHash: string): Promise<boolean> {
  return fulfillRequest(id, txHash, {
    store: RequestStorage.get(),
    broadcaster: getRequestBroadcaster(),
    resolveXmtpAddress,
    networkId: getActiveNetworkId()!,
  })
}

/** Payer side of a LINK request: no local row required; requester tag comes from the packet. */
export async function fulfillLinkRequestById(
  id: string,
  txHash: string,
  requesterTag: string,
): Promise<void> {
  return fulfillLinkRequest(id, txHash, requesterTag, {
    store: RequestStorage.get(),
    broadcaster: getRequestBroadcaster(),
    resolveXmtpAddress,
    networkId: getActiveNetworkId()!,
  })
}

/** Re-announce a stored outgoing request over XMTP. `tokenAddress` comes from the asset context. */
export async function remindRequestById(id: string, tokenAddress?: string): Promise<boolean> {
  // Demo mounts no XMTP; the reminder is acknowledged without a delivery.
  if (import.meta.env.DEV && isDemoMode()) return true
  const target = await RequestStorage.get().findById(id)
  const broadcaster = getRequestBroadcaster()
  const requesterTag = loadWalletIdentity()?.handle
  if (!target || !broadcaster || !requesterTag || !tokenAddress) return false
  const config = getConfig()
  const walletAsset = resolveAssetConstants(config.network).DAI
  await announceOutgoingRequest(target, {
    broadcaster,
    resolveXmtpAddress,
    requesterTag,
    networkId: getActiveNetworkId()!,
    token: { address: tokenAddress, symbol: walletAsset.symbol, decimals: walletAsset.decimals },
  })
  return true
}
