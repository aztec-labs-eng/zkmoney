/**
 * XmtpClientManager — singleton that owns the user's XMTP client lifecycle.
 *
 * Responsibilities:
 *   - Ensure an XMTP client exists for the user's Aztec secret. Idempotent.
 *   - `Client.create()` on cold start (first time for this user on this
 *     device — registers a fresh installation on the XMTP identity ledger),
 *     `Client.build()` on warm start (offline, loads the cached inbox/DB
 *     without touching the network or requesting a signature).
 *   - Persist the minimum state needed for warm start: `inboxId` + the 32-byte
 *     `dbEncryptionKey`. Stored in AsyncStorage for the prototype — moving to
 *     Keychain later is a drop-in replacement for the storage adapter.
 *   - Basic primitives the rest of the app needs: resolve reachability,
 *     open a DM, send a typed or text message.
 *
 * Concerns DEFERRED to a later patch:
 *   - AppState-driven stream cancel/restart. Exposed via `startStreams` /
 *     `stopStreams` hooks; callers wire them up as they become useful.
 *   - Installation rotation (10-cap management).
 *   - Cross-device history sync (manual `sendSyncRequest()` post 5.7.0).
 *
 * Compromise model: the XMTP identity is deterministic from the Aztec
 * secret, matching the accepted threat model in the XMTP brainstorm doc.
 */

import AsyncStorage from "@react-native-async-storage/async-storage"
import {
  Client,
  PublicIdentity,
  type ConsentState,
  type Conversation,
  type DecodedMessage,
  type InboxId,
} from "@xmtp/react-native-sdk"
import type { Fr } from "@aztec/aztec.js/fields"

import { AztecSendTransferContentTypeId, type AztecSendTransferContent } from "@obsidion/sdk"

import { xmtpCodecs } from "./codecs"
import { createXmtpSignerFromSecret, type XmtpSignerBundle } from "./XmtpSigner"

// ────────────────────────────────────────────────────────────────────────────
// Storage
// ────────────────────────────────────────────────────────────────────────────

const STORAGE_KEY_INBOX_ID = "xmtp.v1.inboxId"
const STORAGE_KEY_DB_ENCRYPTION_KEY = "xmtp.v1.dbEncryptionKeyHex"

type XmtpEnv = "dev" | "production" | "local"

// ────────────────────────────────────────────────────────────────────────────
// Types
// ────────────────────────────────────────────────────────────────────────────

// We intentionally don't parameterize the Client type with our codec tuple —
// the SDK's generic constraint is awkward to satisfy and we don't rely on
// per-codec type inference on the Client itself. Runtime codec dispatch
// works the same regardless.
type XmtpClient = Client<any>

export type ManagerStatus = "idle" | "initializing" | "ready" | "error"

export interface ManagerState {
  status: ManagerStatus
  inboxId?: string
  xmtpAddress?: string
  error?: string
}

type Listener = (state: ManagerState) => void

// ────────────────────────────────────────────────────────────────────────────
// Manager
// ────────────────────────────────────────────────────────────────────────────

export class XmtpClientManager {
  private static instance: XmtpClientManager | null = null

  static getInstance(env: XmtpEnv = "dev"): XmtpClientManager {
    if (!XmtpClientManager.instance) {
      XmtpClientManager.instance = new XmtpClientManager(env)
    }
    return XmtpClientManager.instance
  }

  private client: XmtpClient | null = null
  private signerBundle: XmtpSignerBundle | null = null
  private state: ManagerState = { status: "idle" }
  private listeners = new Set<Listener>()
  private ensureClientInFlight: Promise<XmtpClient | null> | null = null

  private constructor(private readonly env: XmtpEnv) {}

  // ── Public surface ──────────────────────────────────────────────────────

  getState(): Readonly<ManagerState> {
    return this.state
  }

  getClient(): XmtpClient | null {
    return this.client
  }

  isReady(): boolean {
    return this.state.status === "ready" && this.client !== null
  }

  /**
   * Stable XMTP installation id for the current client, or `null` when the
   * client isn't ready. Used by `XmtpInboxReceiverDriver` to bind the
   * persisted watermark map to an installation so a backup-restore (which
   * keeps the inboxId but rotates the installationId) triggers a watermark
   * reset rather than silently skipping unread messages.
   */
  get installationId(): string | null {
    return this.client?.installationId ?? null
  }

  /**
   * Fetch messages newer than the given `sentNs` watermark for a single
   * conversation. Returns SDK `DecodedMessage` objects in ascending sentNs
   * order. Callers decide which content types to act on.
   *
   * Note: `MessageOrder` enum values are `"ASCENDING" | "DESCENDING"` and
   * the SDK default is `DESCENDING` — ascending order must be requested
   * explicitly. Callers may pass `limit` to bound the batch size; omitted
   * lets the SDK choose.
   *
   * IMPORTANT: `client.conversations.sync()` only refreshes the conversation
   * *list*; it does NOT pull message bodies for existing conversations. We
   * `await conversation.sync()` here so `messages(...)` returns messages
   * that have actually arrived on the network since the watermark, not just
   * whatever was previously cached on this installation. Per
   * `@xmtp/react-native-sdk` 5.7.0 `Conversation.d.ts`:
   *   "Synchronizes the conversation with the network to fetch the latest
   *    messages. To get the latest messages from the network, call sync()
   *    first."
   */
  async messagesAfter(
    conversation: Conversation<any>,
    sentNs: number,
    limit?: number,
  ): Promise<DecodedMessage<any>[]> {
    await conversation.sync()
    return conversation.messages({
      direction: "ASCENDING",
      afterNs: sentNs,
      limit,
    }) as Promise<DecodedMessage<any>[]>
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener)
    listener(this.state)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /**
   * Ensure an XMTP client is available for the current app account. Safe to
   * call repeatedly: once initialized, it returns the cached client without
   * touching the network. Concurrent callers share the same in-flight setup.
   */
  async ensureClient(secret: Fr): Promise<XmtpClient | null> {
    if (this.client) return this.client
    if (this.ensureClientInFlight) return this.ensureClientInFlight

    this.ensureClientInFlight = this.initializeClient(secret).finally(() => {
      this.ensureClientInFlight = null
    })
    return this.ensureClientInFlight
  }

  /** Tear down the in-memory client. Does NOT wipe on-disk XMTP state. */
  async reset(): Promise<void> {
    this.client = null
    this.signerBundle = null
    this.setState({ status: "idle" })
  }

  // ── Messaging primitives ────────────────────────────────────────────────

  /**
   * Check whether one or more Ethereum addresses have an XMTP inbox registered.
   * Returns a map keyed by lowercased address to reachability boolean.
   */
  async canMessage(addresses: string[]): Promise<Record<string, boolean>> {
    const client = this.requireClient()
    const identities = addresses.map((a) => new PublicIdentity(a, "ETHEREUM"))
    return client.canMessage(identities)
  }

  /**
   * Open or find the existing DM conversation for the given peer address.
   * Rejects if the peer has no XMTP inbox — check `canMessage` first.
   */
  async findOrCreateDm(peerAddress: string) {
    const client = this.requireClient()
    const peer = new PublicIdentity(peerAddress, "ETHEREUM")
    return client.conversations.findOrCreateDmWithIdentity(peer)
  }

  /**
   * Send an `AztecSendTransferContent` payload to `peerAddress` as a DM.
   * Returns the XMTP message id. Throws if the client isn't ready or if the
   * peer has no XMTP inbox (use `canMessage` first to short-circuit with a
   * user-facing fallback).
   */
  async sendTransfer(peerAddress: string, content: AztecSendTransferContent): Promise<string> {
    const dm = await this.findOrCreateDm(peerAddress)
    console.log("[XmtpClientManager] sendTransfer", {
      peerAddress,
      dmId: (dm as any).id,
      clientInboxId: this.state.inboxId,
    })
    return dm.send(content, { contentType: AztecSendTransferContentTypeId })
  }

  /**
   * Send a plain-text reply to `peerAddress`. Returns the XMTP message id.
   * Used by the Contact Payment History chat input — see Unit 8.
   */
  async sendText(peerAddress: string, text: string): Promise<string> {
    const dm = await this.findOrCreateDm(peerAddress)
    return dm.send(text)
  }

  // ── Inbox / consent ─────────────────────────────────────────────────────

  /**
   * Sync from the network then return all known conversations. Includes
   * DMs and groups; the inbox UI filters down to DMs for v1.
   */
  async listConversations(): Promise<Conversation<any>[]> {
    const client = this.requireClient()
    await client.conversations.sync()
    return client.conversations.list() as Promise<Conversation<any>[]>
  }

  /**
   * Update the consent state for a conversation (allowed / denied / unknown).
   * Used by the Messages inbox Accept / Block actions — allowed surfaces the
   * conversation in the Accepted bucket, denied hides it entirely.
   *
   * Falls back gracefully if the iOS SDK build lacks `updateConsent` on the
   * Conversation surface: callers get a warning and the bucket filtering
   * degrades to "everything visible". Tracked as a follow-up in the plan.
   */
  async updateConsent(conversation: Conversation<any>, state: ConsentState): Promise<void> {
    const asAny = conversation as unknown as {
      updateConsent?: (state: ConsentState) => Promise<void>
    }
    if (typeof asAny.updateConsent !== "function") {
      console.warn(
        "[XmtpClientManager] updateConsent not available on Conversation — " +
          "SDK fork may need upgrade; skipping",
      )
      return
    }
    await asAny.updateConsent(state)
  }

  /**
   * Return the peer's XMTP Ethereum address for a DM. The RN SDK exposes
   * `peerInboxId()` directly on DMs; we resolve it to an identity via
   * `inboxStates` so the inbox UI can reverse-resolve a tag via ens-gateway.
   */
  async getDmPeerAddress(conversation: Conversation<any>): Promise<string | null> {
    const asAny = conversation as unknown as { peerInboxId?: () => Promise<string> }
    if (typeof asAny.peerInboxId !== "function") return null
    const peerInboxId = await asAny.peerInboxId()
    if (!peerInboxId) return null

    const client = this.requireClient()
    try {
      const states = await client.inboxStates(false, [peerInboxId as InboxId])
      const state = states?.[0]
      const ethIdentity = state?.identities?.find((i: any) => i.kind === "ETHEREUM")
      return ethIdentity?.identifier ?? null
    } catch (err) {
      console.warn("[XmtpClientManager] getDmPeerAddress failed:", err)
      return null
    }
  }

  /**
   * Hooks for the app to wire stream lifecycle into AppState events.
   * Implementations left as no-ops for Unit 4 — Unit 7/9 will supply the
   * real streaming / rendering hookup against the Contact Payment History
   * screen.
   */
  async startStreams(): Promise<void> {
    // Intentional no-op — stream management lands in a later unit.
  }

  async stopStreams(): Promise<void> {
    // Intentional no-op — stream management lands in a later unit.
  }

  // ── Internal ────────────────────────────────────────────────────────────

  private async initializeClient(secret: Fr): Promise<XmtpClient | null> {
    this.setState({ status: "initializing" })
    try {
      const signerBundle = createXmtpSignerFromSecret(secret)
      this.signerBundle = signerBundle

      const dbEncryptionKey = await loadOrCreateDbEncryptionKey()
      const cachedInboxId = await AsyncStorage.getItem(STORAGE_KEY_INBOX_ID)

      const client = cachedInboxId
        ? await this.warmStart(signerBundle, dbEncryptionKey, cachedInboxId as InboxId)
        : await this.coldStart(signerBundle, dbEncryptionKey)

      // Persist for next launch regardless of path (cold writes a fresh id;
      // warm writes the same id — cheap and idempotent).
      await AsyncStorage.setItem(STORAGE_KEY_INBOX_ID, client.inboxId)

      this.client = client
      this.setState({
        status: "ready",
        inboxId: client.inboxId,
        xmtpAddress: signerBundle.material.address,
      })
      return client
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      console.error("[XmtpClientManager] client initialization failed:", err)
      this.setState({ status: "error", error: message })
      return null
    }
  }

  private async coldStart(
    { signer, material }: XmtpSignerBundle,
    dbEncryptionKey: Uint8Array,
  ): Promise<XmtpClient> {
    console.log("[XmtpClientManager] cold start — Client.create()")
    return Client.create(signer, {
      env: this.env,
      dbEncryptionKey,
      codecs: xmtpCodecs,
    })
  }

  private async warmStart(
    { material }: XmtpSignerBundle,
    dbEncryptionKey: Uint8Array,
    inboxId: InboxId,
  ): Promise<XmtpClient> {
    console.log("[XmtpClientManager] warm start — Client.build()")
    const identity = new PublicIdentity(material.address, "ETHEREUM")
    return Client.build(
      identity,
      {
        env: this.env,
        dbEncryptionKey,
        codecs: xmtpCodecs,
      },
      inboxId,
    )
  }

  private requireClient(): XmtpClient {
    if (!this.client) {
      throw new Error("XMTP client not ready — call ensureClient(secret) first")
    }
    return this.client
  }

  private setState(next: Partial<ManagerState>) {
    this.state = { ...this.state, ...next }
    for (const l of this.listeners) l(this.state)
  }
}

// ────────────────────────────────────────────────────────────────────────────
// dbEncryptionKey handling
// ────────────────────────────────────────────────────────────────────────────

/**
 * Load the 32-byte DB encryption key from AsyncStorage, generating + persisting
 * one on first run. XMTP's `Client.create / build` enforces exactly 32 bytes.
 *
 * TODO(prototype → production): move this to the iOS Keychain via a generic
 * `SecureKeys.storeSecret(label, hex)` API once we extend the native bridge.
 * AsyncStorage is acceptable today because iOS Data Protection already
 * encrypts the AsyncStorage file at rest when the device is locked.
 */
async function loadOrCreateDbEncryptionKey(): Promise<Uint8Array> {
  const existingHex = await AsyncStorage.getItem(STORAGE_KEY_DB_ENCRYPTION_KEY)
  if (existingHex) {
    const bytes = hexToBytes(existingHex)
    if (bytes.length === 32) return bytes
    console.warn("[XmtpClientManager] stored dbEncryptionKey is not 32 bytes — regenerating")
  }

  const fresh = randomBytes32()
  await AsyncStorage.setItem(STORAGE_KEY_DB_ENCRYPTION_KEY, bytesToHex(fresh))
  return fresh
}

function randomBytes32(): Uint8Array {
  // `react-native-get-random-values` is already a global polyfill in the
  // app entry (side-effect import), so `crypto.getRandomValues` is available.
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  return bytes
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.startsWith("0x") ? hex.slice(2) : hex
  const out = new Uint8Array(clean.length / 2)
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.substring(i * 2, i * 2 + 2), 16)
  }
  return out
}
