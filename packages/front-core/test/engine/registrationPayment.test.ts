// @vitest-environment node
import { describe, expect, it } from "vitest"
import { TransactionNotFoundError, TransactionReceiptNotFoundError, type Hex } from "viem"
import { openDatabase } from "../../src/engine/database"
import { memoryBackend } from "../../src/engine/memoryBackend"
import { loadRecords } from "../../src/engine/persistentStore"
import {
  createRegistrations,
  registrationAt,
  registrationPayment,
  submissionGone,
  type RegistrationStart,
} from "../../src/engine/registrations"
import { createSipaDeposits } from "../../src/engine/sipaDeposits"
import {
  createUnresolvedSends,
  unresolvedSendState,
  type UnresolvedSendState,
} from "../../src/engine/unresolvedSends"

const NS = "obsidion.ns."
const SIPA = "0x00000000000000000000000000000000000000A1"
const OTHER = "0x00000000000000000000000000000000000000b2"
const TX = `0x${"cd".repeat(32)}` as const
const OTHER_TX = `0x${"ef".repeat(32)}` as const
const START: RegistrationStart = {
  account: "0x00000000000000000000000000000000000000c3",
  tag: "alice",
  nameHash: `0x${"11".repeat(32)}`,
  l2Address: `0x${"22".repeat(32)}`,
  l1ChainId: 1,
  sipaAddress: SIPA,
  fee: "10",
  beneficiary: "0x00000000000000000000000000000000000000d4",
  depositToken: "0x00000000000000000000000000000000000000e5",
}

/** One page load over `entries`: a new map of them is a reload. */
function load(entries: Map<string, string>) {
  const backend = memoryBackend(entries)
  const page = openDatabase(backend)
  const db = page.scoped(NS)
  const registrations = createRegistrations({
    db,
    legacy: page,
    deposits: createSipaDeposits({ db, account: true }),
    account: true,
  })
  const holds = createUnresolvedSends({ page, namespace: NS })
  /** The row's state as a fresh sheet reads it, with no run of its own. */
  const row = async () => {
    const records = await loadRecords(registrations.view)
    await holds.ready
    return registrationPayment(
      SIPA,
      registrationAt(records, SIPA),
      unresolvedSendState(holds.view.get()),
    )
  }
  return { backend, registrations, holds, row }
}

const held = (address: string, submission = "s1") =>
  ({ type: "held", send: { address, at: 1, submission } } as const)

describe("registrationPayment", () => {
  const hold = (address: string): UnresolvedSendState => ({
    status: "held",
    send: { id: "send", address, at: 1 },
  })
  const saved = { submittedFunding: { txHash: TX } }
  it.each<[string, Parameters<typeof registrationPayment>, string]>([
    ["is idle with nothing saved", [SIPA, null, { status: "none" }], "idle"],
    ["follows the screen's own run first", [SIPA, saved, hold(SIPA), "sent"], "sent"],
    ["checks a saved transfer again", [SIPA, saved, hold(SIPA)], "check"],
    ["holds an address the wallet may still pay", [SIPA.toLowerCase(), {}, hold(SIPA)], "holding"],
    ["leaves another address's hold to the save", [SIPA, {}, hold(OTHER)], "idle"],
    ["ends both once the address is funded", [SIPA, { ...saved, fundedAt: 1 }, hold(SIPA)], "idle"],
  ])("%s", (_, input, state) => {
    expect(registrationPayment(...input)).toBe(state)
  })
})

describe("a registration payment across a reload", () => {
  const opened = async () => {
    const entries = new Map<string, string>()
    const page = load(entries)
    await page.registrations.start({ type: "started", record: START })
    return { entries, page }
  }

  it("refuses a second payment after a reload, until the chain settles the first", async () => {
    const { entries, page } = await opened()
    await page.holds.apply(held(SIPA))
    // A reload while the wallet holds the transfer: it may still send it.
    expect(await load(entries).row()).toBe("holding")
    await expect(load(entries).holds.apply(held(SIPA, "s2"))).rejects.toMatchObject({
      code: "deposit.sendHeld",
    })
    await page.registrations.apply(SIPA, { type: "fundingSubmitted", tx: { txHash: TX } })
    await page.holds.apply({ type: "cleared", only: { submission: "s1" } })
    // A reload before the receipt: the saved transfer is checked, never sent again.
    const reloaded = load(entries)
    expect(await reloaded.row()).toBe("check")
    await reloaded.registrations.apply(SIPA, { type: "submissionFailed", txHash: TX })
    expect(await load(entries).row()).toBe("idle")
  })

  it("lets the address be paid again once a refund settles the saved transfer", async () => {
    const { entries, page } = await opened()
    await page.registrations.apply(SIPA, { type: "fundingSubmitted", tx: { txHash: TX } })
    await page.registrations.apply(SIPA, { type: "refunded", txHash: OTHER_TX })
    expect(await load(entries).row()).toBe("idle")
  })

  it("refuses a hold it could not save", async () => {
    const { page } = await opened()
    page.backend.failing.commits = true
    await expect(page.holds.apply(held(SIPA))).rejects.toMatchObject({
      code: "deposit.holdUnsaved",
    })
  })
})

describe("submissionGone", () => {
  const FROM = `0x${"ef".repeat(20)}` as Hex
  /**
   * A node whose sender has confirmed `confirmed` transactions and holds `receipt`, if any. It
   * knows the transaction at nonce 4 unless `known` is false.
   */
  const node = (confirmed: number, receipt?: "success" | "reverted", known = true) => ({
    getTransaction: async ({ hash }: { hash: Hex }) => {
      if (!known) throw new TransactionNotFoundError({ hash })
      return { from: FROM, nonce: 4 } as never
    },
    getTransactionCount: async () => confirmed,
    getTransactionReceipt: async ({ hash }: { hash: Hex }) => {
      if (!receipt) throw new TransactionReceiptNotFoundError({ hash })
      return { status: receipt } as never
    },
  })
  const sent = { txHash: TX, from: FROM, nonce: 4 }
  it.each([
    ["waits on a transaction its sender has not passed", node(4), sent, false],
    ["finds a replaced or dropped one gone once the nonce passes it unmined", node(5), sent, true],
    ["leaves a landed one to its receipt", node(5, "success"), sent, false],
    ["leaves a reverted one to its receipt", node(5, "reverted"), sent, false],
    ["reads a hash saved alone from the node, then finds it gone", node(5), { txHash: TX }, true],
    ["waits on a hash saved alone that the node still holds", node(4), { txHash: TX }, false],
    [
      "waits on a hash saved alone that the node does not know",
      node(9, undefined, false),
      { txHash: TX },
      false,
    ],
  ] as const)("%s", async (_, client, tx, gone) => {
    expect(await submissionGone(client, tx, async () => {})).toBe(gone)
  })

  it("hands back the sender and nonce it read for a hash saved alone", async () => {
    const learned: unknown[] = []
    await submissionGone(node(4), { txHash: TX }, async (tx) => learned.push(tx))
    expect(learned).toEqual([sent])
    await submissionGone(node(4), sent, async (tx) => learned.push(tx))
    await submissionGone(node(4, undefined, false), { txHash: TX }, async (tx) => learned.push(tx))
    expect(learned).toEqual([sent])
  })

  it("does not read a failed receipt lookup as gone", async () => {
    const down = { ...node(5), getTransactionReceipt: async () => Promise.reject(new Error("rpc")) }
    await expect(submissionGone(down, sent, async () => {})).rejects.toThrow("rpc")
  })
})
