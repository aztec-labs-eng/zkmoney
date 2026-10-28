/**
 * Test-only `XmtpClientManagerLike` over a node-sdk client, so the real inbox driver can run against
 * the XMTP dev network. Unlike the CLI bot's adapter it keeps this inbox's own messages: reading them
 * is what the self-sync e2e proves.
 */
import { Client, type Conversation, type DecodedMessage, type Signer } from "@xmtp/node-sdk"
import { hexToBytes } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { AztecPaymentRequestCodec, type AztecPaymentRequestContent } from "@obsidion/sdk"
import type {
  InboxConversation,
  InboxMessage,
  XmtpClientManagerLike,
} from "../../../src/xmtp/types"

/** `IdentifierKind.Ethereum` / `SortDirection.Ascending` / consent states: ambient const enums. */
const ETHEREUM = 0
const ASCENDING = 0
const CONSENT = ["unknown", "allowed", "denied"]

const requestCodec = new AztecPaymentRequestCodec()

export type NodeClient = Client<unknown>

export function eoaSigner(privateKey: `0x${string}`): { signer: Signer; address: string } {
  const account = privateKeyToAccount(privateKey)
  const address = account.address.toLowerCase()
  return {
    address,
    signer: {
      type: "EOA",
      getIdentifier: () => ({ identifier: address, identifierKind: ETHEREUM as never }),
      signMessage: async (message: string) => hexToBytes(await account.signMessage({ message })),
    },
  }
}

/** One installation: its own database file, the payment-request codec registered. */
export function createInstallation(signer: Signer, dbPath: string): Promise<NodeClient> {
  return Client.create(signer, {
    env: "dev",
    dbPath,
    dbEncryptionKey: crypto.getRandomValues(new Uint8Array(32)),
    // The sdk codec is built on content-type-primitives 2.x; structurally the shape node-sdk wants.
    codecs: [requestCodec as never],
  }) as Promise<NodeClient>
}

/** Pre-encoded send, as node-sdk 6 takes it. Resolves to the message id. */
export async function sendRequest(
  client: NodeClient,
  peerAddress: string,
  content: AztecPaymentRequestContent,
): Promise<string> {
  const dm = await client.conversations.createDmWithIdentifier({
    identifier: peerAddress.toLowerCase(),
    identifierKind: ETHEREUM as never,
  })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (dm as any).send(requestCodec.encode(content), {
    shouldPush: requestCodec.shouldPush(content),
  })
}

/** The DM with `peerInboxId` as this installation holds it, after a network sync. */
export async function dmWith(client: NodeClient, peerInboxId: string) {
  await client.conversations.sync()
  const dm = client.conversations.listDms().find((d) => d.peerInboxId === peerInboxId)
  if (dm) await dm.sync()
  return dm
}

interface Wrapped extends InboxConversation {
  native: Conversation<unknown>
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
    senderInboxId: message.senderInboxId,
  }
}

export function nodeInbox(client: NodeClient): XmtpClientManagerLike {
  const wrap = (native: Conversation<unknown>): Wrapped => ({
    id: native.id,
    topic: native.id,
    consentState: async () => CONSENT[Number(await native.consentState())] ?? "unknown",
    native,
  })
  const read = async (conversation: InboxConversation, sentNs: number | bigint, limit?: number) =>
    (
      await (conversation as Wrapped).native.messages({
        sentAfterNs: BigInt(sentNs),
        direction: ASCENDING as never,
        limit,
      })
    ).map(wrapMessage)
  return {
    isReady: () => true,
    get installationId() {
      return client.installationId
    },
    listConversations: async () => {
      await client.conversations.sync()
      return (await client.conversations.list()).map(wrap)
    },
    messagesAfter: async (conversation, sentNs, limit) => {
      await (conversation as Wrapped).native.sync()
      return read(conversation, sentNs, limit)
    },
    messagesAfterLocal: read,
    syncAllConversations: async () => {
      await client.conversations.syncAll()
      return { numEligible: 0, numSynced: 0 }
    },
    findConversation: async (id) => {
      const native = await client.conversations.getConversationById(id)
      return native ? wrap(native) : undefined
    },
    subscribeAllMessages: async () => () => undefined,
    getDmPeerAddresses: async (conversation) => {
      const { peerInboxId } = (conversation as Wrapped).native as unknown as {
        peerInboxId?: string
      }
      if (!peerInboxId) return []
      const [state] = await client.preferences.fetchInboxStates([peerInboxId])
      const identities =
        (state as { identifiers?: { identifier: string; identifierKind: number }[] })
          ?.identifiers ?? []
      return identities.filter((i) => i.identifierKind === ETHEREUM).map((i) => i.identifier)
    },
  }
}
