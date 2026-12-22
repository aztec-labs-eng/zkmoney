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
  ConnectBackCodec,
  ConnectBackContentTypeId,
  buildConnectBack,
  signEip191,
  type ConnectBackContent,
} from "@obsidion/sdk"
import type { Identity } from "./identity.ts"

const connectBackCodec = new ConnectBackCodec()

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

export async function createXmtpClient(opts: CreateXmtpClientOptions) {
  const signer = buildSigner(opts.identity)
  const codecs = [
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

export async function getOrCreateDm(client: Client<unknown>, recipientXmtpAddress: string) {
  return client.conversations.createDmWithIdentifier(xmtpAddressIdentifier(recipientXmtpAddress))
}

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
  onConnectBack?: (msg: {
    senderInboxId: string
    content: ConnectBackContent
    sentAt: Date
  }) => void
  onUnknown: (msg: { senderInboxId: string; contentType: string; sentAt: Date }) => void
  onError?: (err: Error) => void
}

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
    } catch {}
  }
}
