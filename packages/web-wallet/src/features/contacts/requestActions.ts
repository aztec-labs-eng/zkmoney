/**
 * Request-row actions shared by the contact chat and the activity feed, wired to the web
 * singletons. Mirrors mobile's useRequestRowActions dispatch: decline signals the requester over
 * XMTP, remind re-announces the stored row, cancel is a local status flip.
 */
import { getActiveNetworkId, RequestBroadcaster, resolveAssetConstants } from "@obsidion/front-core"
import { getConfig } from "../../config/env"
import { WebStorageAdapter } from "../../platform/storage/WebStorageAdapter"
import { getRequestStorage } from "../../platform/xmtp/adapters"
import { getXmtpSender } from "../../platform/xmtp/xmtpLifecycle"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { verifyTag } from "./registryResolution"
import { announceOutgoingRequest, declineIncomingRequest, fulfillRequest } from "./requestFlow"

export async function resolveXmtpAddress(tag: string): Promise<string | null> {
  return (await verifyTag(tag))?.xmtpAddress ?? null
}

export async function declineRequestById(id: string): Promise<boolean> {
  const sender = getXmtpSender()
  return declineIncomingRequest(id, {
    store: getRequestStorage(new WebStorageAdapter()),
    broadcaster: sender ? new RequestBroadcaster(sender) : null,
    resolveXmtpAddress,
    // The rollup address published at boot — the wire value peers compare on receive.
    networkId: getActiveNetworkId()!,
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
    networkId: getActiveNetworkId()!,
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
    networkId: getActiveNetworkId()!,
    token: { address: tokenAddress, symbol: bold.symbol, decimals: bold.decimals },
  })
  return true
}
