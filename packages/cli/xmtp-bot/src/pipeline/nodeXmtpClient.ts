/**
 * NodeXmtpClient — node-sdk implementation of front-core's `XmtpClientManagerLike`
 * port plus the `IXmtpSender` transport (transfer / request / connect-back sends).
 * Mirrors web's `WebXmtpClient`: adapter methods normalize node-sdk shapes to the
 * port DTOs; sends pre-encode through the shared codecs.
 */

import type { Client, Conversation, DecodedMessage, Dm } from "@xmtp/node-sdk"
import type {
  InboxConversation,
  InboxMessage,
  XmtpClientManagerLike,
} from "@obsidion/front-core/dist/xmtp/types.js"
import type { IXmtpSender } from "@obsidion/front-core/dist/xmtp/types.js"
import {
  AztecPaymentRequestCodec,
  AztecSendTransferCodec,
  ConnectBackCodec,
  buildConnectBack,
  type AztecPaymentRequestContent,
  type AztecSendTransferContent,
} from "@obsidion/sdk"

/** Ambient const enums from `@xmtp/node-bindings` (cannot cross verbatimModuleSyntax). */
const IDENTIFIER_KIND_ETHEREUM = 0 as const
const CONSENT_STATE_UNKNOWN = 0
const CONSENT_STATE_ALLOWED = 1
const CONSENT_STATE_DENIED = 2
const SORT_ASCENDING = 0

const RECEIVE_CONSENT_STATES = [CONSENT_STATE_ALLOWED, CONSENT_STATE_UNKNOWN]

type NativeClient = Client<unknown>
type NativeConversation = Conversation<unknown>

interface WrappedConversation extends InboxConversation {
  native: NativeConversation
}

const transferCodec = new AztecSendTransferCodec()
const requestCodec = new AztecPaymentRequestCodec()
const connectBackCodec = new ConnectBackCodec()

function identifierOf(xmtpAddress: string) {
  return { identifier: xmtpAddress.toLowerCase(), identifierKind: IDENTIFIER_KIND_ETHEREUM }
}

export class NodeXmtpClient implements XmtpClientManagerLike, IXmtpSender {
  constructor(
    private readonly client: NativeClient,
    /** This identity's XMTP (Ethereum-format) address. */
    readonly xmtpAddress: string,
  ) {}

  get inboxId(): string | undefined {
    return this.client.inboxId
  }

  // ── XmtpClientManagerLike ─────────────────────────────────────────────────

  isReady(): boolean {
    return true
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
    const summary = (await this.client.conversations.syncAll(RECEIVE_CONSENT_STATES as never)) as {
      numEligible?: number
      numSynced?: number
    }
    return { numEligible: summary?.numEligible ?? 0, numSynced: summary?.numSynced ?? 0 }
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
      consentStates: RECEIVE_CONSENT_STATES as never,
      onValue: (message: DecodedMessage<unknown>) => {
        if (message.senderInboxId === this.client.inboxId) return
        onMessage(wrapMessage(message))
      },
      onEnd: () => onClose?.(),
      onFail: () => onClose?.(),
    } as never)
    return () => {
      void (stream as { end(): Promise<unknown> }).end().catch(() => {})
    }
  }

  async getDmPeerAddress(conversation: InboxConversation): Promise<string | null> {
    try {
      const native = this.nativeOf(conversation) as Partial<Dm<unknown>>
      const peerInboxId = native.peerInboxId
      if (!peerInboxId) return null
      const states = await this.client.preferences.getInboxStates([peerInboxId as string])
      const eth = states?.[0]?.identifiers?.find(
        (identity) => identity.identifierKind === IDENTIFIER_KIND_ETHEREUM,
      )
      return eth?.identifier ?? null
    } catch {
      return null
    }
  }

  // ── IXmtpSender ───────────────────────────────────────────────────────────

  async canMessage(addresses: string[]): Promise<Record<string, boolean>> {
    const result = await this.client.canMessage(addresses.map(identifierOf) as never)
    const out: Record<string, boolean> = {}
    for (const [key, value] of result as Map<string, boolean>) out[key.toLowerCase()] = value
    return out
  }

  async sendTransfer(peerAddress: string, content: AztecSendTransferContent): Promise<string> {
    return this.sendEncoded(
      peerAddress,
      transferCodec.encode(content),
      transferCodec.shouldPush(content),
    )
  }

  async sendRequest(peerAddress: string, content: AztecPaymentRequestContent): Promise<string> {
    return this.sendEncoded(
      peerAddress,
      requestCodec.encode(content),
      requestCodec.shouldPush(content),
    )
  }

  async sendConnectBack(
    peerAddress: string,
    content: { version: number; uuid: string; tag?: string },
  ): Promise<string> {
    const payload = buildConnectBack(content)
    return this.sendEncoded(peerAddress, connectBackCodec.encode(payload), true)
  }

  // ── Internal ──────────────────────────────────────────────────────────────

  private async sendEncoded(
    peerAddress: string,
    encoded: unknown,
    shouldPush: boolean,
  ): Promise<string> {
    const dm = await this.client.conversations.createDmWithIdentifier(identifierOf(peerAddress))
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (dm as any).send(encoded, { shouldPush })
  }

  private wrapConversation(native: NativeConversation): WrappedConversation {
    return {
      id: native.id,
      topic: native.id,
      consentState: async () => consentStateToString(await native.consentState()),
      native,
    }
  }

  private nativeOf(conversation: InboxConversation): NativeConversation {
    const native = (conversation as Partial<WrappedConversation>).native
    if (!native) throw new Error("conversation handle did not originate from NodeXmtpClient")
    return native
  }

  private async readMessages(
    native: NativeConversation,
    sentNs: number | bigint,
    limit?: number,
  ): Promise<InboxMessage[]> {
    const messages = await native.messages({
      sentAfterNs: typeof sentNs === "bigint" ? sentNs : BigInt(sentNs),
      direction: SORT_ASCENDING as never,
      limit,
    })
    // Drop the bot's own outbound messages: a self-sent transfer message would
    // otherwise re-enter verification every cycle (self-resolved sender, event
    // never visible under the recipient scope) and pin the conversation cursor.
    return messages.filter((m) => m.senderInboxId !== this.client.inboxId).map(wrapMessage)
  }
}

function consentStateToString(state: unknown): string {
  switch (state) {
    case CONSENT_STATE_ALLOWED:
      return "allowed"
    case CONSENT_STATE_DENIED:
      return "denied"
    default:
      return "unknown"
  }
}

function wrapMessage(message: DecodedMessage<unknown>): InboxMessage {
  const t = message.contentType as {
    authorityId: string
    typeId: string
    versionMajor: number
    versionMinor: number
  }
  return {
    id: message.id,
    sentNs: message.sentAtNs,
    contentTypeId: `${t.authorityId}/${t.typeId}:${t.versionMajor}.${t.versionMinor}`,
    content: () => message.content,
    topic: message.conversationId,
  }
}
