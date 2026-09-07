/**
 * WebXmtpClient — browser-sdk implementation of front-core's `XmtpClientManagerLike` port.
 *
 * Identity mirrors mobile: the inbox signer derives from the in-memory MSK via the shared
 * `deriveXmtpSigner(msk.toBigInt())` + `signEip191`, and the wallet's bootstrap EOA
 * (`deriveBootstrapKey(msk)`) is linked to the inbox once so senders reach it by the address the
 * oxide account publishes as `bootstrapOwner()`; the OPFS DB is encrypted under the shared
 * `deriveKeyFromSecret(msk, "xmtp-store")` key (never persisted). Warm start (`Client.build`) is
 * keyed by a per-account cached inboxId (`xmtp.v2.inboxId.<xmtpAddress>`); cold start
 * (`Client.create`) registers a fresh installation; a warm start that throws or whose local DB
 * holds no registered installation falls back to the cold path. Adapter methods normalize browser-sdk shapes to
 * the port DTOs: bigint `sentAtNs` passes straight through, numeric consent enums map to the
 * driver's `"allowed" | "unknown" | "denied"` strings.
 */

import {
  Client,
  ConsentState,
  IdentifierKind,
  LogLevel,
  Opfs,
  SortDirection,
  type ClientOptions,
  type Conversation,
  type DecodedMessage,
  type Dm,
  type Identifier,
  type Signer,
} from "@xmtp/browser-sdk"
import { hexToBytes } from "viem"
import type { PrivateKeyAccount } from "viem/accounts"
import {
  deriveBootstrapKey,
  type FieldLike,
  type IStorageAdapter,
  type IXmtpSender,
  type InboxConversation,
  type InboxMessage,
  type XmtpClientManagerLike,
} from "@obsidion/front-core"
import {
  buildConnectBack,
  deriveXmtpSigner,
  signEip191,
  type AztecPaymentRequestContent,
  type XmtpSignerMaterial,
} from "@obsidion/sdk"
import { webConnectBackCodec, webPaymentRequestCodec, webXmtpCodecs } from "./codecs"

/** Legacy unkeyed cache; ignored for warm start, dropped after a successful create. */
export const XMTP_INBOX_ID_STORAGE_KEY = "xmtp.v2.inboxId"

/** Per-account warm-start flag — two wallets on one origin each keep their own installation. */
export function xmtpInboxIdStorageKey(xmtpAddress: string): string {
  return `${XMTP_INBOX_ID_STORAGE_KEY}.${xmtpAddress.toLowerCase()}`
}

/** Per-inbox flag: the bootstrap EOA is already an identity on this inbox. */
export function xmtpBootstrapLinkedStorageKey(inboxId: string): string {
  return `xmtp.v2.bootstrapLinked.${inboxId}`
}

export type WebXmtpEnv = "local" | "dev" | "production"

// Driver's receive set: allowed + unknown, denied excluded (mirrors mobile's manager).
const RECEIVE_CONSENT_STATES = [ConsentState.Allowed, ConsentState.Unknown]

type NativeConversation = Conversation<unknown>
type NativeClient = Client<unknown>

interface WrappedConversation extends InboxConversation {
  native: NativeConversation
}

export interface WebXmtpClientOptions {
  /** In-memory master secret (aztec `Fr`, structural). */
  msk: { toBigInt(): bigint } & FieldLike
  /** The shared `deriveKeyFromSecret(msk, "xmtp-store")` key. */
  dbEncryptionKey: Uint8Array
  env: WebXmtpEnv
  storage: IStorageAdapter
}

export function createWebXmtpSigner(msk: { toBigInt(): bigint }): {
  signer: Signer
  material: XmtpSignerMaterial
  identifier: Identifier
} {
  const material = deriveXmtpSigner(msk.toBigInt())
  const identifier: Identifier = {
    identifier: material.address,
    identifierKind: IdentifierKind.Ethereum,
  }
  const signer: Signer = {
    type: "EOA",
    getIdentifier: () => identifier,
    signMessage: (message: string) => hexToBytes(signEip191(material.privateKey, message)),
  }
  return { signer, material, identifier }
}

/** The wallet's bootstrap EOA as an XMTP signer. */
export function bootstrapXmtpSigner(bootstrap: PrivateKeyAccount): Signer {
  return {
    type: "EOA",
    getIdentifier: () => ({
      identifier: bootstrap.address,
      identifierKind: IdentifierKind.Ethereum,
    }),
    signMessage: async (message: string) => hexToBytes(await bootstrap.signMessage({ message })),
  }
}

/** The client surface the bootstrap link needs; structural so a test can fake it. */
export interface BootstrapLinkClient {
  inboxId?: string
  preferences: {
    inboxState(
      refreshFromNetwork: boolean,
    ): Promise<{ accountIdentifiers: { identifier: string }[] }>
  }
  unsafe_addAccount(signer: Signer, allowInboxReassign?: boolean): Promise<void>
}

/**
 * Put the bootstrap EOA on the inbox so a sender who resolved it from the oxide account can reach
 * this wallet. Runs once per inbox: a storage flag skips the network read on later starts, and an
 * inbox that already lists the address only sets the flag. Reassign is allowed because the MSK
 * that owns the bootstrap key owns this inbox too.
 */
export async function linkBootstrapIdentity(
  client: BootstrapLinkClient,
  bootstrap: PrivateKeyAccount,
  storage: IStorageAdapter,
): Promise<void> {
  const key = xmtpBootstrapLinkedStorageKey(client.inboxId ?? "unknown")
  if (await storage.getItem(key)) return
  const { accountIdentifiers } = await client.preferences.inboxState(true)
  const wanted = bootstrap.address.toLowerCase()
  if (!accountIdentifiers.some((i) => i.identifier.toLowerCase() === wanted)) {
    await client.unsafe_addAccount(bootstrapXmtpSigner(bootstrap), true)
  }
  await storage.setItem(key, "1")
}

/**
 * Build against the local DB; undefined when it throws or holds no registered installation
 * (wallet re-create, OPFS wipe, env switch) so the caller cold-starts via `Client.create`.
 * Closes the built client first — the OPFS VFS supports a single connection.
 */
async function warmStart(
  identifier: Identifier,
  clientOptions: ClientOptions,
): Promise<NativeClient | undefined> {
  let built: NativeClient | undefined
  try {
    built = (await Client.build(identifier, clientOptions)) as NativeClient
    if (await built.isRegistered()) return built
  } catch {
    // Fall through to close + cold start.
  }
  try {
    built?.close()
  } catch {
    // Build threw before a handle existed, or close itself failed.
  }
  return undefined
}

export class WebXmtpClient implements XmtpClientManagerLike, IXmtpSender {
  private constructor(
    private readonly client: NativeClient,
    /** This wallet's messaging address: the bootstrap EOA linked to the inbox. */
    readonly xmtpAddress: string,
    /** True on the cold `Client.create` path — the mount runs history sync then (KTD-10). */
    readonly isFirstInstallation: boolean,
  ) {}

  static async create(options: WebXmtpClientOptions): Promise<WebXmtpClient> {
    if (options.dbEncryptionKey.length !== 32) {
      throw new Error("dbEncryptionKey must be the 32-byte derived xmtp-store key")
    }
    const { signer, material, identifier } = createWebXmtpSigner(options.msk)
    const clientOptions = {
      env: options.env,
      dbEncryptionKey: options.dbEncryptionKey,
      codecs: webXmtpCodecs,
      // Silences libxmtp's wasm tracing output and the SDK's per-action worker-bridge logging.
      // Raise to LogLevel.Debug to get either back.
      loggingLevel: LogLevel.Off,
    } as unknown as ClientOptions
    const cacheKey = xmtpInboxIdStorageKey(material.address)
    const cachedInboxId = await options.storage.getItem(cacheKey)
    const warm = cachedInboxId ? await warmStart(identifier, clientOptions) : undefined
    const client = warm ?? ((await Client.create(signer, clientOptions)) as NativeClient)
    const isFirstInstallation = !warm
    if (client.inboxId) {
      await options.storage.setItem(cacheKey, client.inboxId)
      await options.storage.removeItem(XMTP_INBOX_ID_STORAGE_KEY)
    }
    const bootstrap = deriveBootstrapKey(options.msk)
    // The inbox works without the link; the wallet is just unreachable by name until a later start.
    try {
      await linkBootstrapIdentity(client, bootstrap, options.storage)
    } catch (err) {
      console.warn("[WebXmtpClient] bootstrap identity link failed", err)
    }
    return new WebXmtpClient(client, bootstrap.address, isFirstInstallation)
  }

  close(): void {
    this.client.close()
  }

  // ── Port surface (XmtpClientManagerLike) ──────────────────────────────────

  isReady(): boolean {
    return this.client.isReady
  }

  get installationId(): string | null {
    return this.client.installationId ?? null
  }

  async listConversations(): Promise<InboxConversation[]> {
    await this.client.conversations.sync()
    const list = await this.client.conversations.list()
    return list.map((c) => this.wrapConversation(c))
  }

  async messagesAfter(
    conversation: InboxConversation,
    sentNs: number | bigint,
    limit?: number,
  ): Promise<InboxMessage[]> {
    const native = this.nativeOf(conversation)
    await native.sync()
    return this.readMessages(native, sentNs, limit)
  }

  async messagesAfterLocal(
    conversation: InboxConversation,
    sentNs: number | bigint,
    limit?: number,
  ): Promise<InboxMessage[]> {
    return this.readMessages(this.nativeOf(conversation), sentNs, limit)
  }

  async syncAllConversations(): Promise<{ numEligible: number; numSynced: number }> {
    await this.client.conversations.syncAll(RECEIVE_CONSENT_STATES)
    // browser-sdk's syncAll returns void; the driver only awaits completion.
    return { numEligible: 0, numSynced: 0 }
  }

  async findConversation(id: string): Promise<InboxConversation | undefined> {
    const native = await this.client.conversations.getConversationById(id)
    return native ? this.wrapConversation(native) : undefined
  }

  async subscribeAllMessages(
    onMessage: (message: InboxMessage) => void,
    onClose?: () => void,
  ): Promise<() => void> {
    const stream = await this.client.conversations.streamAllMessages({
      consentStates: RECEIVE_CONSENT_STATES,
      onValue: (message) => onMessage(wrapMessage(message)),
      onEnd: () => onClose?.(),
      onFail: () => onClose?.(),
    })
    return () => {
      void stream.end().catch(() => {})
    }
  }

  async getDmPeerAddresses(conversation: InboxConversation): Promise<string[]> {
    try {
      const native = this.nativeOf(conversation) as Partial<Dm<unknown>>
      if (typeof native.peerInboxId !== "function") return []
      const peerInboxId = await native.peerInboxId()
      if (!peerInboxId) return []
      // Sender verification must see identities linked or revoked since the inbox was cached.
      const states = await this.client.preferences.fetchInboxStates([peerInboxId])
      return (states?.[0]?.accountIdentifiers ?? [])
        .filter((identity) => identity.identifierKind === IdentifierKind.Ethereum)
        .map((identity) => identity.identifier)
    } catch {
      return []
    }
  }

  // ── Sender surface (front-core's `IXmtpSender` + the connect-back outbox port) ─

  async canMessage(addresses: string[]): Promise<Record<string, boolean>> {
    const identifiers: Identifier[] = addresses.map((address) => ({
      identifier: address,
      identifierKind: IdentifierKind.Ethereum,
    }))
    return Object.fromEntries(await this.client.canMessage(identifiers))
  }

  async sendRequest(peerAddress: string, content: AztecPaymentRequestContent): Promise<string> {
    return this.sendEncoded(peerAddress, webPaymentRequestCodec, content)
  }

  async sendConnectBack(
    peerXmtp: string,
    content: { version: number; uuid: string; tag?: string },
  ): Promise<{ ok: boolean; reason?: "recipient-not-reachable" }> {
    const reachability = await this.canMessage([peerXmtp])
    if (!(reachability[peerXmtp.toLowerCase()] === true || reachability[peerXmtp] === true)) {
      return { ok: false, reason: "recipient-not-reachable" }
    }
    await this.sendEncoded(
      peerXmtp,
      webConnectBackCodec,
      buildConnectBack({ version: content.version, uuid: content.uuid, tag: content.tag }),
    )
    return { ok: true }
  }

  /** Open (or find) the DM and send codec-encoded content; resolves to the XMTP message id.
   *  browser-sdk v7 sends pre-encoded content — the shared codec produces the wire bytes. */
  private async sendEncoded<T>(
    peerAddress: string,
    codec: { encode(content: T): unknown; shouldPush(content: T): boolean },
    content: T,
  ): Promise<string> {
    const dm = await this.client.conversations.createDmWithIdentifier({
      identifier: peerAddress,
      identifierKind: IdentifierKind.Ethereum,
    })
    const encoded = codec.encode(content)
    return dm.send(encoded as Parameters<typeof dm.send>[0], {
      shouldPush: codec.shouldPush(content),
    })
  }

  /** Revoke this installation on the network (wallet reset). */
  async revokeInstallation(): Promise<void> {
    const bytes = this.client.installationIdBytes
    if (bytes) await this.client.revokeInstallations([bytes])
  }

  /** Best-effort first-installation history sync (KTD-10). */
  async requestHistorySync(): Promise<void> {
    await this.client.sendSyncRequest()
    await this.client.syncAllDeviceSyncGroups()
  }

  // ── Internal ──────────────────────────────────────────────────────────────

  private wrapConversation(native: NativeConversation): WrappedConversation {
    return {
      id: native.id,
      // The port maps stream messages topic -> id; browser-sdk stream messages carry
      // conversationId, so both sides of the map use the conversation id.
      topic: native.id,
      consentState: async () => consentStateToString(await native.consentState()),
      native,
    }
  }

  private nativeOf(conversation: InboxConversation): NativeConversation {
    const native = (conversation as Partial<WrappedConversation>).native
    if (!native) throw new Error("conversation handle did not originate from WebXmtpClient")
    return native
  }

  private async readMessages(
    native: NativeConversation,
    sentNs: number | bigint,
    limit?: number,
  ): Promise<InboxMessage[]> {
    const messages = await native.messages({
      sentAfterNs: typeof sentNs === "bigint" ? sentNs : BigInt(sentNs),
      direction: SortDirection.Ascending,
      limit: limit === undefined ? undefined : BigInt(limit),
    })
    return messages.map(wrapMessage)
  }
}

function consentStateToString(state: ConsentState): string {
  switch (state) {
    case ConsentState.Allowed:
      return "allowed"
    case ConsentState.Denied:
      return "denied"
    default:
      return "unknown"
  }
}

function wrapMessage(message: DecodedMessage<unknown>): InboxMessage {
  const t = message.contentType
  return {
    id: message.id,
    sentNs: message.sentAtNs,
    contentTypeId: `${t.authorityId}/${t.typeId}:${t.versionMajor}.${t.versionMinor}`,
    content: () => message.content,
    topic: message.conversationId,
  }
}

/**
 * Wallet reset: revoke this installation (best-effort, needs a live client) and drop the encrypted
 * OPFS DBs + cached inboxId so the next unlock cold-starts. No web reset flow calls this yet; it is
 * the seam that flow wires up.
 */
export async function wipeXmtpLocalState(
  storage: IStorageAdapter,
  liveClient?: WebXmtpClient,
): Promise<void> {
  if (liveClient) {
    try {
      await liveClient.revokeInstallation()
    } catch {
      // Best-effort — a failed revoke never blocks the local wipe.
    }
  }
  await storage.removeItem(XMTP_INBOX_ID_STORAGE_KEY)
  if (liveClient) await storage.removeItem(xmtpInboxIdStorageKey(liveClient.xmtpAddress))
  try {
    const opfs = await Opfs.create()
    for (const file of await opfs.listFiles()) {
      if (file.includes("xmtp-")) await opfs.deleteFile(file).catch(() => false)
    }
  } catch {
    // OPFS unavailable — nothing to wipe.
  }
}
