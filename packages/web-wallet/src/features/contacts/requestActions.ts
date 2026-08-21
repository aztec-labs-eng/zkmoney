/**
 * Request-row actions shared by the contact chat and the activity feed, wired to the web
 * singletons. Mirrors mobile's useRequestRowActions dispatch: decline signals the requester over
 * XMTP, remind re-announces the stored row, cancel is a local status flip.
 */
import { getActiveNetworkId, RequestStorage, resolveAssetConstants } from "@obsidion/front-core"
import { getConfig } from "../../config/env"
import { isDemoMode } from "../../dev/demoFlag"
import { fireEvent, requestAmountBucket } from "../../lib/analytics"
import { getRequestBroadcaster } from "../../platform/xmtp/xmtpLifecycle"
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

/** Join a pot invite: flip the local row and signal the creator; their invite row flips too. */
export async function acceptRequestById(id: string): Promise<boolean> {
  const store = RequestStorage.get()
  const target = await store.findById(id)
  const { applied } = await store.applyStatus(id, "accepted")
  if (!applied) return false
  const broadcaster = getRequestBroadcaster()
  if (!broadcaster || !target?.contactTag) return true
  try {
    const xmtpAddress = await resolveXmtpAddress(target.contactTag)
    if (!xmtpAddress) return true
    await broadcaster.signalAccepted({
      recipientXmtpAddress: xmtpAddress,
      requestId: id,
      networkId: target.networkId ?? getActiveNetworkId()!,
    })
  } catch (err) {
    console.warn("[requestActions] accept signal failed", err)
  }
  return true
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
