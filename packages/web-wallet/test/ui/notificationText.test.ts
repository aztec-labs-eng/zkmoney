// @vitest-environment node
/** A bell entry names its sender as the activity row does, and quotes its figure in dollars. */
import {
  INTERRUPTED_ERRORS,
  paylinkWindowRevert,
  type NotificationEntry,
  type OperationRecord,
  type TokenTransaction,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import { truncateMiddle } from "@obsidion/wallet-features/truncateMiddle"
import { describe, expect, it } from "vitest"
import { sponsorshipErrorCopy } from "@obsidion/wallet-features/allowance/sponsorshipError"
import { operationText } from "@obsidion/wallet-features/operations/operationEntries"
import { claimWindowRevertCopy } from "@obsidion/wallet-features/paylink/claimWindowRevert"
import { fmt } from "../../src/lib/fmt"
import copy from "../../src/ui/shell/notifications.copy"
import {
  rowLabels,
  stepCounter,
} from "../../src/ui/backupPasskey/screens/AddTracker/trackerSteps"
import { notificationText } from "../../src/ui/shell/notificationText"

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
      claimWindowRevertCopy(paylinkWindowRevert(error))!.message,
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

describe("a backup add", () => {
  type About = Extract<Parameters<typeof notificationText>[0]["about"], { kind: "backupAdd" }>
  const text = (about: Partial<Omit<About, "kind">>) =>
    notificationText({ about: { kind: "backupAdd", step: 2, ...about } })

  it.each([2, 3, 4] as const)("names step %s's counter and row as the tracker does", (step) => {
    const { description } = text({ step })
    expect(description).toContain(stepCounter({ step }))
    expect(description).toContain(rowLabels({ step })[step - 1])
  })

  it("keeps one title while it runs, and titles each ending apart", () => {
    const running = ([2, 3, 4] as const).map((step) => text({ step }).title)
    expect(new Set(running).size).toBe(1)
    const outcomes = ["protected", "stopped", "attention"] as const
    const titles = [running[0], ...outcomes.map((outcome) => text({ step: 4, outcome }).title)]
    expect(new Set(titles).size).toBe(4)
  })

  it("asks the user to finish while it waits on them, and names a late network on its line", () => {
    expect(text({ waiting: "you" }).title).not.toBe(text({}).title)
    expect(text({ waiting: "you" }).description).toBe(text({}).description)
    expect(text({ step: 3, waiting: "delayed" }).title).toBe(text({ step: 3 }).title)
    expect(text({ step: 3, waiting: "delayed" }).description).not.toBe(
      text({ step: 3 }).description,
    )
  })
})

describe("the earlier address's move", () => {
  it("words moving, funds left and moved apart", () => {
    const texts = (["moving", "left", "moved"] as const).map((state) =>
      notificationText({ about: { kind: "previousMove", state } }),
    )
    expect(new Set(texts.map((t) => t.title)).size).toBe(3)
    expect(new Set(texts.map((t) => t.description)).size).toBe(3)
  })
})
