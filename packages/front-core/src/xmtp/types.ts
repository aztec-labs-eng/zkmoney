import type { Failure } from "@obsidion/core/errors"
import type { AztecPaymentRequestContent } from "@obsidion/sdk"

export interface IXmtpSender {
  canMessage(addresses: string[]): Promise<Record<string, boolean>>
  sendRequest(peerAddress: string, content: AztecPaymentRequestContent): Promise<string>
}

export interface InboxConversation {
  id: string
  topic?: string
  consentState?(): Promise<string>
}

export interface InboxMessage {
  id: string
  sentNs: number | bigint
  contentTypeId: string
  content(): unknown
  topic?: string
}

export interface XmtpClientManagerLike {
  isReady(): boolean
  readonly installationId: string | null
  listConversations(): Promise<InboxConversation[]>
  messagesAfter(
    conversation: InboxConversation,
    sentNs: number | bigint,
    limit?: number,
  ): Promise<InboxMessage[]>
  messagesAfterLocal(
    conversation: InboxConversation,
    sentNs: number | bigint,
    limit?: number,
  ): Promise<InboxMessage[]>
  syncAllConversations(): Promise<{ numEligible: number; numSynced: number }>
  findConversation(id: string): Promise<InboxConversation | undefined>
  subscribeAllMessages(
    onMessage: (message: InboxMessage) => void,
    onClose?: () => void,
  ): Promise<() => void>
  getDmPeerAddresses(conversation: InboxConversation): Promise<string[]>
}

export type BroadcastSkipReason = "no-xmtp-address" | "recipient-not-reachable"

export type BroadcastStatus =
  | { status: "sent"; messageId: string }
  | { status: "skipped"; reason: BroadcastSkipReason }
  | { status: "failed"; failure: Failure }
