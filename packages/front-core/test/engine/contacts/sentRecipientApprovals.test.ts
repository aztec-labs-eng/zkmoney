import { describe, expect, it, vi } from "vitest"
import { createPace } from "@obsidion/core/cadence"
import { TokenActionEnum } from "@obsidion/core/constants"
import { createContacts } from "../../../src/engine/contacts/contacts"
import {
  SENT_RECIPIENT_APPROVALS_KEY,
  sentRecipientApprovals,
} from "../../../src/engine/contacts/sentRecipientApprovals"
import { createOperations } from "../../../src/engine/operations/operations"
import { startRuntime } from "../../../src/engine/runtime/runtime"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { memoryStore } from "../../../src/engine/store/store"
import { createTransfers } from "../../../src/engine/transfers/transfers"
import type { TokenTransaction } from "../../../src/types/transactions"

const ALICE = "0x" + "11".repeat(32)
const BOB = "0x" + "22".repeat(32)
const CAROL = "0x" + "33".repeat(32)
const DAVE = "0x" + "44".repeat(32)
const EVE = "0x" + "55".repeat(32)
const TOKEN = { address: "0x" + "aa".repeat(32), symbol: "DAI", decimals: 6 }

const txRow = (id: string, over: Partial<TokenTransaction> = {}) => ({
  id,
  txHash: id,
  action: TokenActionEnum.SEND,
  status: "success" as const,
  timestamp: 1000,
  amountAtomic: 1_000_000n,
  token: TOKEN,
  networkId: "aztec-dev",
  from: "me",
  to: ALICE,
  recipientL2Address: ALICE,
  ...over,
})

async function setup() {
  const backend = memoryBackend()
  const db = openDatabase(backend)
  const contacts = createContacts({ db, now: () => 1_000 })
  const transfers = createTransfers({ db, now: () => 1_000 })
  const operations = createOperations({ db, now: () => 1_000 })
  await Promise.all([contacts.ready, transfers.ready, operations.ready])
  const runOnce = async () => {
    const t = sentRecipientApprovals({ db, contacts, transfers, operations })
    const rt = startRuntime([t], {
      db,
      milestones: { after: async () => true, reached: () => true },
      pace: createPace(),
      visible: memoryStore(true).readonly,
      now: () => 2_000,
      sinceLoad: () => 0,
    })
    try {
      await rt.wake(t)
    } finally {
      rt.stop()
    }
  }
  return { backend, db, contacts, transfers, operations, runOnce }
}

describe("sentRecipientApprovals", () => {
  it("approves autoAdded recipients of completed sends once, keeping aliases and ignoring failed or deleted ones", async () => {
    const { db, contacts, transfers, operations, runOnce } = await setup()
    await contacts.addEntries([
      { name: "Ally", tag: "alice", address: ALICE, verified: true, autoAdded: true },
      { name: "carol", tag: "carol", address: CAROL, verified: true, autoAdded: true },
      { name: "dave", tag: "dave", address: DAVE, verified: true, autoAdded: true },
      { name: "eve", tag: "eve", address: EVE, verified: true, autoAdded: true },
    ])
    await transfers.record(
      txRow("0x" + "01".repeat(32), {
        to: ALICE.toUpperCase(),
        recipientL2Address: ALICE.toUpperCase(),
      }),
    )
    await transfers.record(
      txRow("0x" + "02".repeat(32), { to: BOB, recipientL2Address: undefined }),
    )
    await transfers.record(
      txRow("0x" + "03".repeat(32), { status: "failed", to: DAVE, recipientL2Address: DAVE }),
    )
    await transfers.record(
      txRow("0x" + "04".repeat(32), {
        action: TokenActionEnum.RECEIVE,
        from: "eve",
        to: "me",
        senderL2Address: EVE,
        recipientL2Address: "0x" + "99".repeat(32),
      }),
    )
    await operations.begin({ operationId: "op-carol", flow: "send", summary: "$5" })
    await operations.apply("op-carol", {
      type: "transfer",
      transfer: {
        kind: "send",
        payload: {
          networkId: "aztec-dev",
          token: TOKEN,
          amountAtomic: "5000000",
          to: CAROL,
          toTag: "carol",
        },
      },
    })
    await operations.apply("op-carol", { type: "sent", txHash: "0x" + "05".repeat(32) })
    await operations.apply("op-carol", { type: "settled", at: 2_000 })

    await runOnce()

    expect(await db.get(SENT_RECIPIENT_APPROVALS_KEY)).toBe("1")
    const book = await contacts.all()
    expect(book.map((c) => [c.address, c.name, c.autoAdded])).toEqual([
      [ALICE, "Ally", undefined],
      [CAROL, "carol", undefined],
      [DAVE, "dave", true],
      [EVE, "eve", true],
    ])

    // Marker prevents re-approving a contact deleted and later auto-added again.
    await contacts.removeEntry({ address: ALICE })
    await contacts.addEntry({
      name: "alice",
      tag: "alice",
      address: ALICE,
      verified: true,
      autoAdded: true,
    })
    await runOnce()
    expect((await contacts.all()).find((c) => c.address === ALICE)?.autoAdded).toBe(true)
  })

  it("rolls back approvals and the done marker together when the write fails", async () => {
    const { backend, db, contacts, transfers, runOnce } = await setup()
    await contacts.addEntry({
      name: "alice",
      tag: "alice",
      address: ALICE,
      verified: true,
      autoAdded: true,
    })
    await transfers.record(txRow("0x" + "01".repeat(32)))

    const realApply = backend.apply.bind(backend)
    let failOnce = true
    vi.spyOn(backend, "apply").mockImplementation(async (ops) => {
      if (failOnce) {
        failOnce = false
        throw new Error("disk full")
      }
      return realApply(ops)
    })

    await runOnce()
    expect(await db.get(SENT_RECIPIENT_APPROVALS_KEY)).toBeUndefined()
    expect((await contacts.all())[0]?.autoAdded).toBe(true)

    await runOnce()
    expect(await db.get(SENT_RECIPIENT_APPROVALS_KEY)).toBe("1")
    expect((await contacts.all())[0]?.autoAdded).toBeUndefined()
  })
})
