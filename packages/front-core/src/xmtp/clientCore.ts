/**
 * SDK-neutral core shared by the platform XMTP clients (mobile's
 * `XmtpClientManager` over `@xmtp/react-native-sdk`, web's `WebXmtpClient` over
 * `@xmtp/browser-sdk`). Owns the warm/cold start decision + inboxId
 * persistence, the receive consent set, canMessage result normalization, and
 * the connect-back send composition. Platform classes keep only the raw SDK
 * calls (client construction, signer plumbing, conversation ops) and inject
 * them here as closures.
 */

import { buildConnectBack } from "@obsidion/sdk"

// Bumped v1 → v2 alongside the switch to a deterministic, master-secret-derived
// dbEncryptionKey: a device with a v1 inboxId has a local DB under the old
// random key, which the derived key can't open. The v2 key makes such a device
// ignore the stale inboxId and cold-start cleanly instead of failing warm-start.
export const XMTP_INBOX_ID_STORAGE_KEY = "xmtp.v2.inboxId"

/**
 * Consent states the receive path streams/syncs over: the inbox's allowed +
 * unknown set, denied excluded. String names per the RN SDK; web maps them to
 * its numeric enum.
 */
export const XMTP_RECEIVE_CONSENT_STATES = ["allowed", "unknown"] as const

/** Minimal async KV surface; AsyncStorage and `IStorageAdapter` both satisfy it. */
export interface XmtpInboxIdStore {
  getItem(key: string): Promise<string | null>
  setItem(key: string, value: string): Promise<void>
}

export interface XmtpStartAdapter<C> {
  /** `Client.create` — registers a fresh installation (network + signature). */
  cold(): Promise<C>
  /** `Client.build` — offline warm start from the cached inbox/DB. */
  warm(cachedInboxId: string): Promise<C>
}

/**
 * Warm/cold start decision + inboxId persistence: warm-start when an inboxId is
 * cached, cold-start otherwise, then persist the client's inboxId for the next
 * launch (cold writes a fresh id; warm re-writes the same id — idempotent).
 */
export async function startXmtpClient<C extends { inboxId?: string | null }>(
  storage: XmtpInboxIdStore,
  adapter: XmtpStartAdapter<C>,
): Promise<{ client: C; isFirstInstallation: boolean }> {
  const cachedInboxId = await storage.getItem(XMTP_INBOX_ID_STORAGE_KEY)
  const client = cachedInboxId ? await adapter.warm(cachedInboxId) : await adapter.cold()
  if (client.inboxId) await storage.setItem(XMTP_INBOX_ID_STORAGE_KEY, client.inboxId)
  return { client, isFirstInstallation: !cachedInboxId }
}

/**
 * Normalize a raw `canMessage` result to the port's `Record` contract: the
 * browser SDK returns a `Map`, the RN SDK a `Record` (lower-cased-address keys
 * in both). Key casing is left to the SDK — consumers look up via
 * {@link isXmtpReachable}, which checks both forms.
 */
export function normalizeCanMessage(
  result: Map<string, boolean> | Record<string, boolean>,
): Record<string, boolean> {
  return result instanceof Map ? Object.fromEntries(result) : result
}

/**
 * Reachability lookup in a `canMessage` result map. The SDKs key by lowercased
 * address; the exact key is also checked so a non-lowercased handle resolves.
 */
export function isXmtpReachable(map: Record<string, boolean>, address: string): boolean {
  return map[address.toLowerCase()] === true || map[address] === true
}

/**
 * Result of a connect-back send. Discriminated so the caller can tell a
 * delivered connect-back apart from a peer with no XMTP inbox without a
 * try/catch — the scanner-side flow treats an unreachable sharer as a benign
 * fire-and-forget miss. Errors from a ready client mid-send still throw.
 */
export type SendConnectBackResult =
  | { ok: true; messageId: string }
  | { ok: false; reason: "recipient-not-reachable" }

/**
 * Connect-back composition: reachability pre-check, then build + send the
 * connect-back payload through the platform's codec-typed DM send.
 */
export async function sendConnectBackCore(
  transport: {
    canMessage(addresses: string[]): Promise<Record<string, boolean>>
    send(peerXmtp: string, payload: ReturnType<typeof buildConnectBack>): Promise<string>
  },
  peerXmtp: string,
  content: { version: number; uuid: string },
): Promise<SendConnectBackResult> {
  const reachability = await transport.canMessage([peerXmtp])
  if (!isXmtpReachable(reachability, peerXmtp)) {
    return { ok: false, reason: "recipient-not-reachable" }
  }
  const payload = buildConnectBack({ version: content.version, uuid: content.uuid })
  const messageId = await transport.send(peerXmtp, payload)
  return { ok: true, messageId }
}
