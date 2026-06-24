import { Client, type DecodedMessage, type Signer, type XmtpEnv } from "@xmtp/node-sdk"
import type { ContentCodec } from "@xmtp/content-type-primitives"
import { hexToBytes } from "@noble/hashes/utils"
import {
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

/** `IdentifierKind.Ethereum` from `@xmtp/node-bindings` — inlined because it
 * is a `const enum` that cannot cross the `verbatimModuleSyntax` boundary. */
const IDENTIFIER_KIND_ETHEREUM = 0 as const

/** Same workaround for `ConsentState`. Unknown = 0, Allowed = 1, Denied = 2.
 * We stream from Unknown + Allowed so a fresh DM from a peer who hasn't been
 * explicitly accepted still delivers its messages — otherwise the first
 * message from a new contact is silently dropped by node-sdk's default filter. */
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
  // The SDK's codecs are generic over their content types; the node-sdk's codec
  // list is `ContentCodec<unknown>[]`. Casts are safe — wire format and runtime
  // behavior are identical, only the static parameter differs.
  const codecs = [
    new AztecSendTransferCodec() as unknown as ContentCodec,
    new ConnectBackCodec() as unknown as ContentCodec,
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
 * `Conversations.newDmWithIdentifier` is idempotent for a given peer identity
 * and returns the existing conversation when one already exists.
 */
export async function getOrCreateDm(client: Client<unknown>, recipientXmtpAddress: string) {
  return client.conversations.newDmWithIdentifier(xmtpAddressIdentifier(recipientXmtpAddress))
}

export async function sendPaymentMetadata(
  client: Client<unknown>,
  recipientXmtpAddress: string,
  content: AztecSendTransferContent,
): Promise<string> {
  const convo = await getOrCreateDm(client, recipientXmtpAddress)
  // Cast: client is typed `Client<unknown>` due to the codec cast in createXmtpClient,
  // so `convo.send`'s static parameter is restrictive. Wire-level encoding is correct
  // because we pass the explicit contentType.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (convo as any).send(content, AztecSendTransferContentTypeId)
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
  content: { version: number; uuid: string },
): Promise<string> {
  const payload = buildConnectBack({ version: content.version, uuid: content.uuid })
  const convo = await getOrCreateDm(client, recipientXmtpAddress)
  // Cast: client is typed `Client<unknown>` due to the codec casts in
  // createXmtpClient, so `convo.send`'s static parameter is restrictive. Wire
  // encoding is correct because we pass the explicit contentType.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (convo as any).send(payload, ConnectBackContentTypeId)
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
    consentStates: [CONSENT_STATE_UNKNOWN, CONSENT_STATE_ALLOWED] as never,
    onValue: (msg: DecodedMessage<unknown>) => {
      // Skip our own messages so listen doesn't echo what we just sent.
      if (msg.senderInboxId === client.inboxId) return
      const ct = msg.contentType
      if (!ct) {
        handlers.onUnknown({
          senderInboxId: msg.senderInboxId,
          contentType: "(no content type)",
          sentAt: msg.sentAt,
        })
        return
      }
      const ctStr = ct.toString()
      if (ctStr === "xmtp.org/text:1.0" && typeof msg.content === "string") {
        handlers.onText({
          senderInboxId: msg.senderInboxId,
          body: msg.content,
          sentAt: msg.sentAt,
        })
      } else if (ct.sameAs(AztecSendTransferContentTypeId)) {
        handlers.onPayment({
          senderInboxId: msg.senderInboxId,
          content: msg.content as AztecSendTransferContent,
          sentAt: msg.sentAt,
        })
      } else if (ct.sameAs(ConnectBackContentTypeId) && handlers.onConnectBack) {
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
