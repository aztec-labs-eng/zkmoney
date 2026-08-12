/**
 * Request-row actions shared by the contact chat and the activity feed, wired to the web
 * singletons. Mirrors mobile's useRequestRowActions dispatch: decline signals the requester over
 * XMTP, remind re-announces the stored row, cancel is a local status flip.
 */
import { RequestBroadcaster, resolveAssetConstants } from "@obsidion/front-core"
import { getConfig } from "../../config/env"
import { WebStorageAdapter } from "../../platform/storage/WebStorageAdapter"
import { getRequestStorage } from "../../platform/xmtp/adapters"
import { getXmtpSender } from "../../platform/xmtp/xmtpLifecycle"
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
  const sender = getXmtpSender()
  return declineIncomingRequest(id, {
    store: getRequestStorage(new WebStorageAdapter()),
    broadcaster: sender ? new RequestBroadcaster(sender) : null,
    resolveXmtpAddress,
    networkId: getConfig().network,
  })
}

export async function cancelRequestById(id: string): Promise<boolean> {
  const { applied } = await getRequestStorage(new WebStorageAdapter()).applyStatus(id, "cancelled")
  return applied
}

/** Payer side after a fulfilling send lands: flip the local row and signal the requester. */
export async function fulfillRequestById(id: string, txHash: string): Promise<boolean> {
  const sender = getXmtpSender()
  return fulfillRequest(id, txHash, {
    store: getRequestStorage(new WebStorageAdapter()),
    broadcaster: sender ? new RequestBroadcaster(sender) : null,
    resolveXmtpAddress,
    networkId: getConfig().network,
  })
}

/** Payer side of a LINK request: no local row required; requester tag comes from the packet. */
export async function fulfillLinkRequestById(
  id: string,
  txHash: string,
  requesterTag: string,
): Promise<void> {
  const sender = getXmtpSender()
  return fulfillLinkRequest(id, txHash, requesterTag, {
    store: getRequestStorage(new WebStorageAdapter()),
    broadcaster: sender ? new RequestBroadcaster(sender) : null,
    resolveXmtpAddress,
    networkId: getConfig().network,
  })
}

/** Re-announce a stored outgoing request over XMTP. `tokenAddress` comes from the asset context. */
export async function remindRequestById(id: string, tokenAddress?: string): Promise<boolean> {
  const target = await getRequestStorage(new WebStorageAdapter()).findById(id)
  const sender = getXmtpSender()
  const requesterTag = loadWalletIdentity()?.handle
  if (!target || !sender || !requesterTag || !tokenAddress) return false
  const config = getConfig()
  const bold = resolveAssetConstants(config.network).BOLD
  await announceOutgoingRequest(target, {
    broadcaster: new RequestBroadcaster(sender),
    resolveXmtpAddress,
    requesterTag,
    networkId: config.network,
    token: { address: tokenAddress, symbol: bold.symbol, decimals: bold.decimals },
  })
  return true
}
