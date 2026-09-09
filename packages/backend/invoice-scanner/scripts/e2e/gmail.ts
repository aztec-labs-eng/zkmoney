/**
 * A mailbox holding one message.
 *
 * The Gmail account is the one thing a run cannot have, so `MailboxReader` — the port the scan loop
 * and the proof runner both reach through — is what is faked, and nothing below it is. The bytes it
 * hands back are the delivered ones, so repair, verification and extraction all do real work.
 */

import type { GmailMessageRef, RawMessage } from "../../src/gmail/types.js"
import type { MailboxReader } from "../../src/scan/ports.js"

export interface OneMessageMailbox {
  reader: MailboxReader
  /** Every id whose bytes were handed out, in order. The scan and the proof each take one. */
  fetched: string[]
}

export function mailboxHolding(message: {
  id: string
  threadId: string
  raw: Uint8Array
  receivedAt: Date
}): OneMessageMailbox {
  const fetched: string[] = []
  const ref: GmailMessageRef = { id: message.id, threadId: message.threadId }
  const raw: RawMessage = {
    id: message.id,
    threadId: message.threadId,
    historyId: "1001",
    internalDate: String(message.receivedAt.getTime()),
    labelIds: ["INBOX"],
    raw: message.raw,
  }

  return {
    fetched,
    reader: {
      async getProfile() {
        return {
          emailAddress: "payables@acme.example",
          messagesTotal: 1,
          threadsTotal: 1,
          historyId: "1000",
        }
      },
      async listCandidates() {
        return { refs: [ref], truncated: false, resultSizeEstimate: 1 }
      },
      async historySince() {
        return { added: [], historyId: "1001", truncated: false }
      },
      async getRawMessage(id) {
        if (id !== message.id) throw new Error(`no message ${id}`)
        fetched.push(id)
        return raw
      },
    },
  }
}
