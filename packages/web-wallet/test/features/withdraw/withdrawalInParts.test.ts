// @vitest-environment node
/** How a withdrawal over the network's maximum runs as several transactions, one for each part. */
import { beforeEach, describe, expect, it } from "vitest"
import { WalletError } from "@obsidion/core/errors"
import {
  selectKeepOpenNotice,
  userPartOver,
  type KeepOpenNotice,
} from "@obsidion/wallet-features/operations/operations"
import { closeTestSession } from "../../support/page"
import {
  NOTHING,
  UNPROVEN,
  UNSIGNED,
  openVerifiedPage,
  planInMessages,
  submitOnSheet,
  throwAt,
  txHash,
  wallet,
  type Given,
} from "../../support/verifiedWithdrawal"

beforeEach(openVerifiedPage)
afterEach(closeTestSession)

describe("a withdrawal while each part is its own transaction", () => {
  const FOUR = planInMessages(4)
  const PART = (FOUR.burnAtomic / 4n).toString()

  it("sends each part as its own withdrawal and Operation, under one signature", async () => {
    const { send, asked, withdrawals, operations } = wallet()
    const sent: string[] = []
    const first = await send(FOUR, undefined, (part) => sent.push(part.localId))
    const stored = await withdrawals()
    expect(stored).toMatchObject(
      [1, 2, 3, 4].map((n) => ({
        phase: "l2_mined",
        rawAmount: PART,
        l2TxHash: txHash(n),
        operation: "settled",
      })),
    )
    expect(sent).toEqual(stored.map((record) => record.localId))
    expect(first.localId).toBe(sent[0])
    expect(operations()).toHaveLength(4)
    expect(asked).toEqual(["prompt", "burn", "burn", "burn", "burn"])
  })

  it("asks for every signature before the first burn", async () => {
    const { send, asked } = wallet()
    await send(planInMessages(5))
    expect(asked).toEqual(["prompt", "prompt", ...Array(5).fill("burn")])
  })

  it("stops at a part that fails, and leaves the one before on its way", async () => {
    const { send, withdrawals, operations, session } = wallet({ fails: 2 })
    await expect(send(FOUR)).rejects.toBe(UNPROVEN)
    expect(await withdrawals()).toMatchObject([
      { phase: "l2_mined", l2TxHash: txHash(1), operation: "settled" },
      { phase: "failed", rawAmount: PART, operation: "failed" },
    ])
    expect(operations()).toHaveLength(2)
    expect(session.operations.live.get().size).toBe(0)
  })

  it("stops at a part left to the chain, which stays pending", async () => {
    const { send, withdrawals, operations, session } = wallet({ unanswered: 2 })
    await send(FOUR)
    expect(await withdrawals()).toMatchObject([
      { phase: "l2_mined", operation: "settled" },
      { phase: "submitting", l2TxHash: txHash(2), operation: "sent" },
    ])
    expect(operations()).toHaveLength(2)
    expect(session.operations.live.get().size).toBe(0)
  })

  it("records a part whose sponsor cannot be read as a failed withdrawal", async () => {
    const onSponsor = throwAt(2, new WalletError("sponsorship.paused"))
    const { send, withdrawals } = wallet({ onSponsor })
    await expect(send(FOUR)).rejects.toMatchObject({ code: "sponsorship.paused" })
    expect(await withdrawals()).toMatchObject([
      { phase: "l2_mined" },
      { phase: "l2_mined" },
      { phase: "failed", rawAmount: PART, failure: { code: "sponsorship.paused" } },
    ])
  })

  it("keeps the keep-open notice up between two proofs", async () => {
    let between: KeepOpenNotice | undefined
    const { send, session } = wallet({
      onSponsor: (burns) => {
        if (burns !== 1) return
        const { operations, page } = session
        const { records } = operations.view.get()
        if (userPartOver(records, operations.live.get(), page.prover.progress.get().signing))
          between = selectKeepOpenNotice(
            operations.tabBound.get(),
            records,
            undefined,
            page.now(),
          ).notice
      },
    })
    await send(planInMessages(2))
    expect(between).toMatchObject({ line: "keep", operation: { state: "local" } })
  })
})

describe("the sheet of a withdrawal while each part is its own transaction", () => {
  it.each([
    [2, 1],
    [9, 3],
  ])("closes as its first part proves (parts: %i, prompts: %i)", async (parts, prompts) => {
    const { closes } = await submitOnSheet(planInMessages(parts))
    expect(closes).toEqual([Array(prompts).fill("prompt")])
  })

  it.each([
    ["a later prompt", { onPrompt: throwAt(2, new WalletError("timeout")) }, 2, "timeout"],
    ["the last signature, its prompt answered", { onSigned: throwAt(3, UNSIGNED) }, 3, "unknown"],
  ])("stays to show the failure of %s, with nothing sent", async (_case, given, prompts, code) => {
    const sheet = await submitOnSheet(planInMessages(9), () => given)
    expect(sheet.closes).toEqual([])
    expect(sheet.state).toMatchObject({ closed: false, failure: code })
    expect(sheet.asked).toEqual(Array(prompts).fill("prompt"))
    expect(await sheet.outcome()).toEqual(NOTHING)
  })

  it.each<[string, number, (close: () => void) => Given]>([
    ["at a prompt before the last", 9, (onPrompt) => ({ onPrompt })],
    ["after the last prompt", 4, (onSigned) => ({ onSigned })],
  ])("sends nothing once the user closes it %s", async (_case, parts, given) => {
    const sheet = await submitOnSheet(planInMessages(parts), given)
    expect(sheet.closes).toEqual([["prompt"]])
    expect(sheet.asked).toEqual(["prompt"])
    expect(await sheet.outcome()).toEqual(NOTHING)
  })
})
