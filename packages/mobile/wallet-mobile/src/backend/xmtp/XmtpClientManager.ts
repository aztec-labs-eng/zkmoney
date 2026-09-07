/**
 * XmtpClientManager — singleton that owns the user's XMTP client lifecycle.
 *
 * Responsibilities:
 *   - Ensure an XMTP client exists for the user's Aztec secret. Idempotent.
 *   - `Client.create()` on cold start (first time for this user on this
 *     device — registers a fresh installation on the XMTP identity ledger),
 *     `Client.build()` on warm start (offline, loads the cached inbox/DB
 *     without touching the network or requesting a signature).
 *   - Persist the minimum state needed for warm start: `inboxId` (in
 *     AsyncStorage). The 32-byte `dbEncryptionKey` is NOT persisted — it is
 *     derived deterministically from the master secret on every launch via
 *     `deriveKeyFromSecret(secret, "xmtp-store")`.
 *   - Basic primitives the rest of the app needs: resolve reachability,
 *     open a DM, send a typed or text message.
 *
 * Concerns DEFERRED to a later patch:
 *   - Installation rotation (10-cap management).
 *   - Cross-device history sync (manual `sendSyncRequest()` post 5.7.0).
 *
 * Streaming: AppState-gated stream cancel/restart is owned by
 * `XmtpInboxReceiverDriver` (startStream / stopStream). This manager exposes the
 * raw `subscribeAllMessages` / `syncAllConversations` primitives it builds on.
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
  type ConversationId,
  type DecodedMessage,
  type GroupSyncSummary,
  type InboxId,
} from "@xmtp/react-native-sdk"
import type { Fr } from "@aztec/aztec.js/fields"

import {
  ConnectBackContentTypeId,
  buildConnectBack,
  AztecPaymentRequestContentTypeId,
  type AztecPaymentRequestContent,
} from "@obsidion/sdk"
import {
  deriveBootstrapKey,
  deriveKeyFromSecret,
  type KnownDerivedKeyDomain,
} from "@obsidion/front-core"

import { xmtpCodecs } from "./codecs"
import {
  createBootstrapSigner,
  createXmtpSignerFromSecret,
  type BootstrapAccount,
  type XmtpSignerBundle,
} from "./XmtpSigner"
import { logger } from "@/utils/logger"

// ────────────────────────────────────────────────────────────────────────────
// Storage
// ────────────────────────────────────────────────────────────────────────────

// Bumped v1 → v2 alongside the switch to a deterministic, master-secret-derived
// dbEncryptionKey: a device that cached a v1 inboxId also has a local DB
// encrypted under the OLD random key, which the new derived key can't open. The
// v2 key makes such a device ignore the stale inboxId and cold-start cleanly
// (Client.create rebuilds the DB) instead of failing warm-start (Client.build).
const STORAGE_KEY_INBOX_ID = "xmtp.v2.inboxId"
/** Per-inbox flag: the bootstrap EOA is already an identity on this inbox. */
const STORAGE_KEY_BOOTSTRAP_LINKED = "xmtp.v2.bootstrapLinked"

// Derived-key domain for the XMTP local-store encryption key. Typed against
// KnownDerivedKeyDomain so renaming/removing the domain is a compile error.
const XMTP_STORE_KEY_DOMAIN: KnownDerivedKeyDomain = "xmtp-store"

// Consent states the receive path streams/syncs over — the inbox poll's
// allowed + unknown set (denied conversations excluded). streamAllMessages also
// defaults to [allowed, unknown]; we pass it explicitly so the choice lives in
// one place.
const XMTP_RECEIVE_CONSENT_STATES: ConsentState[] = ["allowed", "unknown"]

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

/**
 * Result of `sendConnectBack`. Discriminated so the caller can tell a
 * delivered connect-back (`ok: true`) apart from a peer that has no XMTP
 * inbox (`ok: false`, `recipient-not-reachable`) without a try/catch.
 */
export type SendConnectBackResult =
  | { ok: true; messageId: string }
  | { ok: false; reason: "recipient-not-reachable" }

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
   * persisted cursor map to an installation so a backup-restore (which
   * keeps the inboxId but rotates the installationId) triggers a cursor
   * reset rather than silently skipping unread messages.
   */
  get installationId(): string | null {
    return this.client?.installationId ?? null
  }

  /**
   * Fetch messages newer than the given `sentNs` cursor for a single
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
   * that have actually arrived on the network since the cursor, not just
   * whatever was previously cached on this installation. Per
   * `@xmtp/react-native-sdk` 5.7.0 `Conversation.d.ts`:
   *   "Synchronizes the conversation with the network to fetch the latest
   *    messages. To get the latest messages from the network, call sync()
   *    first."
   */
  async messagesAfter(
    conversation: Conversation<any>,
    sentNs: number | bigint,
    limit?: number,
  ): Promise<DecodedMessage<any>[]> {
    await conversation.sync()
    return conversation.messages({
      direction: "ASCENDING",
      // The RN SDK takes number ns. Lossless for any cursor this installation
      // wrote (they originate as RN numbers).
      afterNs: Number(sentNs),
      limit,
    }) as Promise<DecodedMessage<any>[]>
  }

  /**
   * Like {@link messagesAfter} but WITHOUT the per-conversation `sync()`. Reads
   * messages newer than `sentNs` straight from the local DB — for the receive
   * driver's probe path, where `syncAllConversations` (or the live stream) has
   * already pulled the network state and a second per-conversation network
   * round-trip would defeat the O(changed) goal.
   */
  async messagesAfterLocal(
    conversation: Conversation<any>,
    sentNs: number | bigint,
    limit?: number,
  ): Promise<DecodedMessage<any>[]> {
    return conversation.messages({
      direction: "ASCENDING",
      afterNs: Number(sentNs),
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
   * Send an `AztecPaymentRequestContent` payload (announce / fulfilled /
   * declined) to `peerAddress` as a DM. Returns the XMTP message id. Throws if
   * the client isn't ready or the peer has no XMTP inbox (use `canMessage`
   * first).
   */
  async sendRequest(peerAddress: string, content: AztecPaymentRequestContent): Promise<string> {
    const dm = await this.findOrCreateDm(peerAddress)
    logger.log("[XmtpClientManager] sendRequest", {
      peerAddress,
      kind: content.kind,
      dmId: (dm as any).id,
      clientInboxId: this.state.inboxId,
    })
    return dm.send(content, { contentType: AztecPaymentRequestContentTypeId })
  }

  /**
   * Send a handshake connect-back to `peerXmtp` as a DM, carrying the redeemed
   * UUID back to the sharer.
   *
   * Unlike `sendRequest`, this checks `canMessage` first and returns a
   * discriminated result rather than throwing when the peer is unreachable —
   * the scanner-side flow (Unit 8) treats an unreachable sharer as a benign,
   * fire-and-forget miss, not an error to surface. A successful send returns
   * `{ ok: true, messageId }`; an unreachable peer returns
   * `{ ok: false, reason: "recipient-not-reachable" }`. Errors from a ready
   * client mid-send (network etc.) still throw.
   */
  async sendConnectBack(
    peerXmtp: string,
    content: { version: number; uuid: string; tag?: string },
  ): Promise<SendConnectBackResult> {
    const reachability = await this.canMessage([peerXmtp])
    if (!isReachable(reachability, peerXmtp)) {
      return { ok: false, reason: "recipient-not-reachable" }
    }

    const payload = buildConnectBack({
      version: content.version,
      uuid: content.uuid,
      tag: content.tag,
    })
    const dm = await this.findOrCreateDm(peerXmtp)
    logger.log("[XmtpClientManager] sendConnectBack", {
      peerXmtp,
      dmId: (dm as any).id,
      clientInboxId: this.state.inboxId,
    })
    const messageId = await dm.send(payload, { contentType: ConnectBackContentTypeId })
    return { ok: true, messageId }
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
      logger.warn(
        "[XmtpClientManager] updateConsent not available on Conversation — " +
          "SDK fork may need upgrade; skipping",
      )
      return
    }
    await asAny.updateConsent(state)
  }

  /**
   * Every Ethereum address on the DM peer's inbox. The RN SDK exposes `peerInboxId()` directly
   * on DMs; `inboxStates` resolves it to its identities.
   */
  async getDmPeerAddresses(conversation: Conversation<any>): Promise<string[]> {
    const asAny = conversation as unknown as { peerInboxId?: () => Promise<string> }
    if (typeof asAny.peerInboxId !== "function") return []
    const peerInboxId = await asAny.peerInboxId()
    if (!peerInboxId) return []

    const client = this.requireClient()
    try {
      // Sender verification must see identities linked or revoked since the inbox was cached.
      const states = await client.inboxStates(true, [peerInboxId as InboxId])
      return (states?.[0]?.identities ?? [])
        .filter((i: any) => i.kind === "ETHEREUM")
        .map((i: any) => i.identifier as string)
    } catch (err) {
      logger.warn("[XmtpClientManager] getDmPeerAddresses failed:", err)
      return []
    }
  }

  // ── Streaming / bulk-sync primitives ────────────────────────────────────
  //
  // Low-level wrappers the receive driver builds its stream fast-path and ~5s
  // probe on. The driver owns the AppState-gated lifecycle (startStream /
  // stopStream); this manager only exposes the raw SDK surface, encapsulating
  // the positional signature and the consent-state choice in one place.

  /**
   * Subscribe to every incoming message across allowed + unknown conversations.
   * The callback fires per delivered message; the receive path only ever reads
   * `message.topic` (the stream is a signal, not a trusted content source —
   * verification happens on the authoritative cursor re-read). Returns a cancel
   * handle; the SDK's cancellation is the separate `cancelStreamAllMessages()`,
   * so callers get a tidy `() => void` instead of juggling two calls.
   */
  async subscribeAllMessages(
    onMessage: (message: DecodedMessage<any>) => void,
    onClose?: () => void,
  ): Promise<() => void> {
    const client = this.requireClient()
    await client.conversations.streamAllMessages(
      async (message) => {
        onMessage(message as DecodedMessage<any>)
      },
      "all",
      XMTP_RECEIVE_CONSENT_STATES,
      onClose,
    )
    return () => {
      client.conversations.cancelStreamAllMessages()
    }
  }

  /**
   * Network-sync only the allowed + unknown conversations that have unread
   * messages (the receive driver's cheap ~5s probe). Returns a {numEligible,
   * numSynced} summary; the driver discovers *which* conversations changed via
   * `list(lastActivityAfterNs)` + the per-conversation cursor.
   */
  async syncAllConversations(
    consentStates: ConsentState[] = XMTP_RECEIVE_CONSENT_STATES,
  ): Promise<GroupSyncSummary> {
    const client = this.requireClient()
    return client.conversations.syncAllConversations(consentStates)
  }

  /**
   * Resolve a conversation id (the receive driver's cursor-map key) to a live
   * `Conversation`, or `undefined` if the local DB doesn't know it yet.
   */
  async findConversation(conversationId: string): Promise<Conversation<any> | undefined> {
    const client = this.requireClient()
    return client.conversations.findConversation(conversationId as ConversationId) as Promise<
      Conversation<any> | undefined
    >
  }

  // ── Internal ────────────────────────────────────────────────────────────

  private async initializeClient(secret: Fr): Promise<XmtpClient | null> {
    this.setState({ status: "initializing" })
    try {
      const signerBundle = createXmtpSignerFromSecret(secret)
      this.signerBundle = signerBundle

      const dbEncryptionKey = await deriveKeyFromSecret(secret, XMTP_STORE_KEY_DOMAIN)
      const cachedInboxId = await AsyncStorage.getItem(STORAGE_KEY_INBOX_ID)

      const client = cachedInboxId
        ? await this.warmStart(signerBundle, dbEncryptionKey, cachedInboxId as InboxId)
        : await this.coldStart(signerBundle, dbEncryptionKey)

      // Persist for next launch regardless of path (cold writes a fresh id;
      // warm writes the same id — cheap and idempotent).
      await AsyncStorage.setItem(STORAGE_KEY_INBOX_ID, client.inboxId)

      const bootstrap = deriveBootstrapKey(secret)
      await this.linkBootstrapIdentity(client, bootstrap)

      this.client = client
      this.setState({
        status: "ready",
        inboxId: client.inboxId,
        xmtpAddress: bootstrap.address,
      })
      return client
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      logger.error("[XmtpClientManager] client initialization failed:", err)
      this.setState({ status: "error", error: message })
      return null
    }
  }

  private async coldStart(
    { signer, material }: XmtpSignerBundle,
    dbEncryptionKey: Uint8Array,
  ): Promise<XmtpClient> {
    logger.log("[XmtpClientManager] cold start — Client.create()")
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
    logger.log("[XmtpClientManager] warm start — Client.build()")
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

  /**
   * Put the bootstrap EOA on the inbox so a sender who resolved it from the oxide account can
   * reach this wallet. Once per inbox: a storage flag skips the network read on later starts.
   * Reassign is allowed because the MSK that owns the bootstrap key owns this inbox too. A
   * failure is logged, not thrown: the inbox still works, the wallet is just unreachable by name
   * until a later start.
   */
  private async linkBootstrapIdentity(client: XmtpClient, bootstrap: BootstrapAccount) {
    const key = `${STORAGE_KEY_BOOTSTRAP_LINKED}.${client.inboxId}`
    if (await AsyncStorage.getItem(key)) return
    try {
      const state = await client.inboxState(true)
      const wanted = bootstrap.address.toLowerCase()
      if (!state.identities.some((i) => i.identifier.toLowerCase() === wanted)) {
        await client.addAccount(createBootstrapSigner(bootstrap), true)
      }
      await AsyncStorage.setItem(key, "1")
    } catch (err) {
      logger.warn("[XmtpClientManager] bootstrap identity link failed:", err)
    }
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

/**
 * Look up reachability for an address in a `canMessage` result map. The XMTP
 * RN SDK keys the map by lowercased address; we also check the exact key the
 * caller passed so a non-lowercased handle still resolves. Mirrors
 * `RequestBroadcaster`'s reachability check in front-core.
 */
function isReachable(map: Record<string, boolean>, address: string): boolean {
  return map[address.toLowerCase()] === true || map[address] === true
}

// ────────────────────────────────────────────────────────────────────────────
// dbEncryptionKey
// ────────────────────────────────────────────────────────────────────────────
//
// The 32-byte XMTP DB encryption key is derived deterministically from the
// master secret via the shared `deriveKeyFromSecret(secret, "xmtp-store")`
// (front-core) — see the `initializeClient` call site. It is NOT persisted:
// re-derived on every launch, matching how every other wallet secret (the XMTP
// signer identity, the pending-tx-store key) is handled. No AsyncStorage blob.
