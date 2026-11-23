// @vitest-environment node
/** A bell entry names its sender as the activity row does, and quotes its figure in dollars. */
import {
  INTERRUPTED_ERRORS,
  truncateMiddle,
  type NotificationEntry,
  type OperationRecord,
  type TokenTransaction,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import { describe, expect, it } from "vitest"
import { sponsorshipErrorCopy } from "../../src/features/allowance/sponsorshipError"
import { operationIdOf, operationText } from "../../src/features/operations/operationEntries"
import { claimWindowRevertCopy } from "../../src/features/paylink/claimWindow"
import { fmt } from "../../src/lib/fmt"
import copy from "../../src/ui/notifications.copy"
import { notificationText } from "../../src/ui/notificationText"

const ZERO = "0x" + "0".repeat(40)
const SENDER = "0x" + "12ab".repeat(16)

function received(tx: Partial<TokenTransaction>, amountAtomic = 5_000_000n, decimals = 6) {
  return notificationText({
    about: {
      kind: "receive",
      tx: { amountAtomic, token: { decimals }, ...tx } as TokenTransaction,
    },
  })
}
const from = (who: string, amount = "$5") => fmt(copy.receive.description, { amount, from: who })

describe("a received payment's entry", () => {
  it("quotes whole dollars bare and cents to two places", () => {
    expect(received({ from: "alice" }).description).toBe(from("alice"))
    expect(received({ from: "alice" }, 2_500_000n).description).toBe(from("alice", "$2.50"))
  })

  it("names a mint the faucet, keeps a tag, and cuts an address", () => {
    expect(received({ from: ZERO }).description).toBe(from(copy.receive.faucet))
    expect(received({ senderL2Address: ZERO }).description).toBe(from(copy.receive.faucet))
    expect(received({ from: SENDER }).description).toBe(from(truncateMiddle(SENDER, 15)))
    expect(received({ from: "0xabc", senderL2Address: SENDER }).description).toBe(
      from(truncateMiddle(SENDER, 15)),
    )
    expect(received({}).description).toBe(from(copy.receive.unknown))
  })
})

describe("a new contact's entry", () => {
  const added = (data: { address: string; contactId: string; tag?: string }) =>
    notificationText({
      about: { kind: "event", event: { id: "c", at: 0, kind: "contactAdded", data } },
    }).description

  it("names the contact by its tag, else by its short address", () => {
    const tagged = added({ address: SENDER, contactId: "bob", tag: "bob" })
    const bare = added({ address: SENDER, contactId: SENDER })
    expect(tagged).toBe(
      fmt(copy.contactAdded.description, { who: fmt(copy.contactAdded.tag, { tag: "bob" }) }),
    )
    expect(bare).not.toBe(tagged)
    expect(bare).not.toContain(SENDER)
  })
})

describe("an operation's entry", () => {
  const ended = (record: Partial<OperationRecord>) =>
    notificationText({
      about: {
        kind: "operation",
        record: { operationId: "o", state: "failed", summary: "$1", ...record } as OperationRecord,
      },
    })

  it("reads as the operation's own text", () => {
    const record = {
      operationId: "o",
      flow: "send",
      state: "settled",
      summary: "$3",
    } as OperationRecord
    const none = { interrupted: () => undefined, named: () => undefined, refused: () => undefined }
    expect(notificationText({ about: { kind: "operation", record } })).toEqual(
      operationText(record, none),
    )
  })

  it.each([
    ["Assertion failed: Gas settings exceed whitelist max_fee", /network fees are too high/],
    ["Assertion failed: allowance exhausted", /no sponsored transactions left/],
  ])("words a send the sponsorship refused after its screen handed off: %s", (refusal, words) => {
    const record = {
      operationId: "op-h",
      flow: "send",
      state: "failed",
      summary: "$1",
      error: refusal,
    } as OperationRecord
    const { description } = notificationText({ about: { kind: "operation", record } })
    expect(description).toBe(
      ["$1", sponsorshipErrorCopy(refusal, "contact:send")!.message].join(". "),
    )
    expect(description).toMatch(words)
  })

  it.each([
    ["send", INTERRUPTED_ERRORS.send],
    ["paylink-create", INTERRUPTED_ERRORS.paylinkCreate],
    ["paylink-claim", INTERRUPTED_ERRORS.paylinkClaim],
  ])("words a %s the tab closed on as its activity row does", (flow, row) => {
    expect(ended({ flow, cause: "interrupted" }).description).toBe(["$1", row].join(". "))
  })

  it("words a claim outside its window as the claim screen does, without its summary", () => {
    const error = "Assertion failed: window not open"
    expect(ended({ flow: "paylink-claim", error }).description).toBe(
      claimWindowRevertCopy(error)!.message,
    )
  })
})

describe("a vault move's burn", () => {
  const burn = (record: Partial<WithdrawalRecord>) =>
    ({ localId: "w1", phase: "done", amount: "25", startTime: 0, ...record } as WithdrawalRecord)
  const sky = (direction: "in" | "out") =>
    burn({ skyMove: { direction } as WithdrawalRecord["skyMove"] })
  const vault = burn({ vaultMove: { holdingId: "vault", nonce: "0x01" } })
  const ended = (
    record: WithdrawalRecord,
    move?: { direction: "in" | "out"; intoHoldingId?: string },
  ) =>
    notificationText({
      about: {
        kind: "bridgeEnded",
        item: { kind: "bridge.withdrawal", record },
        outcome: "done",
        migration: false,
        ...(move ? { move } : {}),
      } as NotificationEntry["about"],
    })

  it.each(["in", "out"] as const)(
    "reads as a Sky move %s does, not as a withdrawal",
    (direction) => {
      const text = ended(vault, { direction })
      expect(text).toEqual(ended(sky(direction)))
      expect(text).not.toEqual(ended(burn({})))
    },
  )

  it("reads a swap as neither a move to Main nor a withdrawal", () => {
    const text = ended(vault, { direction: "out", intoHoldingId: "vault-b" })
    expect(text.title).not.toEqual(ended(vault, { direction: "out" }).title)
    expect(text.title).not.toEqual(ended(burn({})).title)
  })
})

describe("operationIdOf", () => {
  it("reads the operation an operation entry stands for, and none for any other entry", () => {
    expect(operationIdOf("operation:op1")).toBe("op1")
    expect(operationIdOf("receive:0xaa")).toBeUndefined()
  })
})
