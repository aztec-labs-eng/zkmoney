/**
 * WebXmtpClient — browser-sdk implementation of front-core's `XmtpClientManagerLike` port.
 *
 * Identity mirrors mobile: signer derived from the in-memory MSK via the shared
 * `deriveXmtpSigner(msk.toBigInt())` + `signEip191`; the OPFS DB is encrypted under the shared
 * `deriveKeyFromSecret(msk, "xmtp-store")` key (never persisted). Warm start (`Client.build`) is
 * keyed by the cached inboxId under the same `"xmtp.v2.inboxId"` key mobile uses; cold start
 * (`Client.create`) registers a fresh installation. Adapter methods normalize browser-sdk shapes to
 * the port DTOs: bigint `sentAtNs` passes straight through, numeric consent enums map to the
 * driver's `"allowed" | "unknown" | "denied"` strings.
 */

import {
  Client,
  ConsentState,
  IdentifierKind,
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
import type {
  IStorageAdapter,
  IXmtpSender,
  InboxConversation,
  InboxMessage,
  XmtpClientManagerLike,
} from "@obsidion/front-core"
import {
  buildConnectBack,
  deriveXmtpSigner,
  signEip191,
  type AztecPaymentRequestContent,
  type AztecSendTransferContent,
  type XmtpSignerMaterial,
} from "@obsidion/sdk"
import { webConnectBackCodec, webRequestCodec, webTransferCodec, webXmtpCodecs } from "./codecs"

/** Same key mobile persists under AsyncStorage; the web adapter prefixes it `obsidion.`. */
export const XMTP_INBOX_ID_STORAGE_KEY = "xmtp.v2.inboxId"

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
  msk: { toBigInt(): bigint }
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

export class WebXmtpClient implements XmtpClientManagerLike, IXmtpSender {
  private constructor(
    private readonly client: NativeClient,
    /** This identity's XMTP (Ethereum-format) address. */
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
    } as unknown as ClientOptions
    const cachedInboxId = await options.storage.getItem(XMTP_INBOX_ID_STORAGE_KEY)
    const client = cachedInboxId
      ? await Client.build(identifier, clientOptions)
      : await Client.create(signer, clientOptions)
    if (client.inboxId) await options.storage.setItem(XMTP_INBOX_ID_STORAGE_KEY, client.inboxId)
    return new WebXmtpClient(client as NativeClient, material.address, !cachedInboxId)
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

  async getDmPeerAddress(conversation: InboxConversation): Promise<string | null> {
    try {
      const native = this.nativeOf(conversation) as Partial<Dm<unknown>>
      if (typeof native.peerInboxId !== "function") return null
      const peerInboxId = await native.peerInboxId()
      if (!peerInboxId) return null
      const states = await this.client.preferences.getInboxStates([peerInboxId])
      const eth = states?.[0]?.accountIdentifiers?.find(
        (identity) => identity.identifierKind === IdentifierKind.Ethereum,
      )
      return eth?.identifier ?? null
    } catch {
      return null
    }
  }

  // ── Connect-back send (the outbox flusher's `ConnectBackSender` port) ─────

  async sendConnectBack(
    peerXmtp: string,
    content: { version: number; uuid: string },
  ): Promise<{ ok: boolean; reason?: "recipient-not-reachable" }> {
    const identifier: Identifier = {
      identifier: peerXmtp,
      identifierKind: IdentifierKind.Ethereum,
    }
    const reachability = await this.client.canMessage([identifier])
    if (
      !(reachability.get(peerXmtp.toLowerCase()) === true || reachability.get(peerXmtp) === true)
    ) {
      return { ok: false, reason: "recipient-not-reachable" }
    }
    const payload = buildConnectBack({ version: content.version, uuid: content.uuid })
    const dm = await this.client.conversations.createDmWithIdentifier(identifier)
    // browser-sdk v7 sends pre-encoded content; the shared codec produces the wire bytes.
    const encoded = webConnectBackCodec.encode(payload)
    await dm.send(encoded as unknown as Parameters<typeof dm.send>[0], {
      shouldPush: webConnectBackCodec.shouldPush(payload),
    })
    return { ok: true }
  }

  // ── IXmtpSender (transfer + request broadcasts) ───────────────────────────

  async canMessage(addresses: string[]): Promise<Record<string, boolean>> {
    const map = await this.client.canMessage(
      addresses.map((identifier) => ({ identifier, identifierKind: IdentifierKind.Ethereum })),
    )
    return Object.fromEntries(map)
  }

  async sendTransfer(peerAddress: string, content: AztecSendTransferContent): Promise<string> {
    return this.sendEncoded(peerAddress, webTransferCodec.encode(content), webTransferCodec.shouldPush(content))
  }

  async sendRequest(peerAddress: string, content: AztecPaymentRequestContent): Promise<string> {
    return this.sendEncoded(peerAddress, webRequestCodec.encode(content), webRequestCodec.shouldPush(content))
  }

  private async sendEncoded(peerAddress: string, encoded: unknown, shouldPush: boolean): Promise<string> {
    const dm = await this.client.conversations.createDmWithIdentifier({
      identifier: peerAddress,
      identifierKind: IdentifierKind.Ethereum,
    })
    // Same pre-encoded-content path as sendConnectBack: the shared codec produces the wire bytes.
    return dm.send(encoded as Parameters<typeof dm.send>[0], { shouldPush })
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
      const bytes = (liveClient as unknown as { client: NativeClient }).client.installationIdBytes
      if (bytes) {
        await (liveClient as unknown as { client: NativeClient }).client.revokeInstallations([
          bytes,
        ])
      }
    } catch {
      // Best-effort — a failed revoke never blocks the local wipe.
    }
  }
  await storage.removeItem(XMTP_INBOX_ID_STORAGE_KEY)
  try {
    const opfs = await Opfs.create()
    for (const file of await opfs.listFiles()) {
      if (file.includes("xmtp-")) await opfs.deleteFile(file).catch(() => false)
    }
  } catch {
    // OPFS unavailable — nothing to wipe.
  }
}
