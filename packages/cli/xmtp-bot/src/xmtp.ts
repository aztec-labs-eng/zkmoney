import { Client, type DecodedMessage, type Signer, type XmtpEnv } from "@xmtp/node-sdk"
import {
  contentTypesAreEqual,
  contentTypeToString,
  type ContentCodec,
  type ContentTypeId,
} from "@xmtp/content-type-primitives"
import { hexToBytes } from "@noble/hashes/utils"
import {
  AztecPaymentRequestCodec,
  AztecSendTransferCodec,
  AztecSendTransferContentTypeId,
  ConnectBackCodec,
  ConnectBackContentTypeId,
  buildConnectBack,
  signEip191,
  type AztecSendTransferContent,
  type ConnectBackContent,
} from "@obsidion/sdk"
import type { Identity } from "./identity.ts"

// Shared codec instances: registered on the client for decode, reused to
// pre-encode sends (node-sdk 6 dropped `send(content, contentTypeId)`).
const transferCodec = new AztecSendTransferCodec()
const connectBackCodec = new ConnectBackCodec()

/** `IdentifierKind.Ethereum` / `ConsentState.{Unknown,Allowed}` from
 * `@xmtp/node-bindings` — inlined because they are ambient const enums that
 * cannot cross the `verbatimModuleSyntax` boundary. */
const IDENTIFIER_KIND_ETHEREUM = 0 as const
const CONSENT_STATE_UNKNOWN = 0 as const
const CONSENT_STATE_ALLOWED = 1 as const

function xmtpAddressIdentifier(xmtpAddress: string) {
  return {
    identifier: xmtpAddress.toLowerCase(),
    identifierKind: IDENTIFIER_KIND_ETHEREUM,
  }
}

export interface CreateXmtpClientOptions {
  identity: Identity
  env: XmtpEnv
}

/**
 * Build an XMTP Node SDK Signer from the identity's secp256k1 material.
 * `signMessage` produces a 65-byte EIP-191 r||s||v Uint8Array, exactly what
 * `@xmtp/node-sdk` expects for an EOA signer.
 */
export function buildSigner(identity: Identity): Signer {
  return {
    type: "EOA",
    getIdentifier: () => ({
      identifier: identity.xmtpSigner.address.toLowerCase(),
      identifierKind: IDENTIFIER_KIND_ETHEREUM,
    }),
    signMessage: (message: string): Uint8Array => {
      const hex = signEip191(identity.xmtpSigner.privateKey, message)
      return hexToBytes(hex.slice(2))
    },
  }
}

/**
 * Create or resume an XMTP client backed by the persisted identity.
 * Registers `AztecSendTransferCodec` (verified payment metadata) and
 * `ConnectBackCodec` (QR contact-handshake connect-backs) so both are
 * encoded/decoded end-to-end without a separate codec wrapper.
 */
export async function createXmtpClient(opts: CreateXmtpClientOptions) {
  const signer = buildSigner(opts.identity)
  // The shared codecs are built on content-type-primitives 2.x classes; node-sdk 6
  // expects the 3.x plain-object shape. Structurally identical — cast at the seam
  // (same pattern as web's codecs.ts).
  const codecs = [
    transferCodec as unknown as ContentCodec,
    connectBackCodec as unknown as ContentCodec,
    new AztecPaymentRequestCodec() as unknown as ContentCodec,
  ]
  const client = await Client.create(signer, {
    env: opts.env,
    dbEncryptionKey: opts.identity.dbEncryptionKey,
    dbPath: opts.identity.dbPath,
    codecs,
  })
  return client
}

export type { XmtpEnv, DecodedMessage } from "@xmtp/node-sdk"

/**
 * Get or create a 1:1 DM conversation with the recipient XMTP address.
 * `Conversations.createDmWithIdentifier` is idempotent for a given peer identity
 * and returns the existing conversation when one already exists.
 */
export async function getOrCreateDm(client: Client<unknown>, recipientXmtpAddress: string) {
  return client.conversations.createDmWithIdentifier(xmtpAddressIdentifier(recipientXmtpAddress))
}

// node-sdk 6 sends take pre-encoded content: `send(codec.encode(content), options)`.
// The codec's EncodedContent is the primitives-2 shape; structurally identical to
// the bindings type — cast at the seam.
async function sendEncoded(
  client: Client<unknown>,
  recipientXmtpAddress: string,
  codec: { encode(content: never): unknown; shouldPush?: (content: never) => boolean },
  content: unknown,
): Promise<string> {
  const convo = await getOrCreateDm(client, recipientXmtpAddress)
  const encoded = codec.encode(content as never)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (convo as any).send(encoded, { shouldPush: codec.shouldPush?.(content as never) ?? true })
}

export async function sendPaymentMetadata(
  client: Client<unknown>,
  recipientXmtpAddress: string,
  content: AztecSendTransferContent,
): Promise<string> {
  return sendEncoded(client, recipientXmtpAddress, transferCodec, content)
}

/**
 * Send a QR contact-handshake connect-back to the sharer's XMTP address. Mirrors
 * the mobile scanner's `XmtpClientManager.sendConnectBack`: build the validated
 * payload, open (or reuse) a 1:1 DM, and send it under `ConnectBackContentTypeId`.
 * Returns the XMTP message id.
 */
export async function sendConnectBack(
  client: Client<unknown>,
  recipientXmtpAddress: string,
  content: { version: number; uuid: string; tag?: string },
): Promise<string> {
  const payload = buildConnectBack({
    version: content.version,
    uuid: content.uuid,
    tag: content.tag,
  })
  return sendEncoded(client, recipientXmtpAddress, connectBackCodec, payload)
}

export interface StreamHandlers {
  onText: (msg: { senderInboxId: string; body: string; sentAt: Date }) => void
  onPayment: (msg: {
    senderInboxId: string
    content: AztecSendTransferContent
    sentAt: Date
  }) => void
  /** QR contact-handshake connect-back. Optional — falls back to `onUnknown`. */
  onConnectBack?: (msg: {
    senderInboxId: string
    content: ConnectBackContent
    sentAt: Date
  }) => void
  onUnknown: (msg: { senderInboxId: string; contentType: string; sentAt: Date }) => void
  onError?: (err: Error) => void
}

/**
 * Sync history once, then start a streaming subscription for all incoming
 * messages across all DMs/groups. Returns a disposer that ends the stream.
 */
export async function streamAllMessages(
  client: Client<unknown>,
  handlers: StreamHandlers,
): Promise<() => Promise<void>> {
  await client.conversations.sync()
  const stream = await client.conversations.streamAllMessages({
    retryAttempts: Number.MAX_SAFE_INTEGER,
    retryDelay: 5_000,
    // Unknown + Allowed so a fresh DM from an unaccepted peer still delivers —
    // the default filter silently drops the first message from a new contact.
    consentStates: [CONSENT_STATE_UNKNOWN, CONSENT_STATE_ALLOWED] as never,
    onValue: (msg: DecodedMessage<unknown>) => {
      // Skip our own messages so listen doesn't echo what we just sent.
      if (msg.senderInboxId === client.inboxId) return
      const ct = msg.contentType as ContentTypeId | undefined
      if (!ct) {
        handlers.onUnknown({
          senderInboxId: msg.senderInboxId,
          contentType: "(no content type)",
          sentAt: msg.sentAt,
        })
        return
      }
      const ctStr = contentTypeToString(ct)
      if (ctStr === "xmtp.org/text:1.0" && typeof msg.content === "string") {
        handlers.onText({
          senderInboxId: msg.senderInboxId,
          body: msg.content,
          sentAt: msg.sentAt,
        })
      } else if (contentTypesAreEqual(ct, AztecSendTransferContentTypeId)) {
        handlers.onPayment({
          senderInboxId: msg.senderInboxId,
          content: msg.content as AztecSendTransferContent,
          sentAt: msg.sentAt,
        })
      } else if (contentTypesAreEqual(ct, ConnectBackContentTypeId) && handlers.onConnectBack) {
        handlers.onConnectBack({
          senderInboxId: msg.senderInboxId,
          content: msg.content as ConnectBackContent,
          sentAt: msg.sentAt,
        })
      } else {
        handlers.onUnknown({
          senderInboxId: msg.senderInboxId,
          contentType: ctStr,
          sentAt: msg.sentAt,
        })
      }
    },
    onError: (err: Error) => handlers.onError?.(err),
  })

  return async () => {
    try {
      await stream.end()
    } catch {
      // best-effort
    }
  }
}
