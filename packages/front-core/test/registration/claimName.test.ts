// A signup's claim over the registration machine's fakes: each refusal the session reports leaves as
// the error a front maps to its copy.
import { describe, expect, it, vi } from "vitest"
import { REGISTRATION_ASK_DEPOSIT_TOTAL as ASKS } from "@obsidion/core/constants"
import type { Address, Hex } from "viem"
import { claimWith, NameTakenError } from "../../src/core/registration/claimName"
import { L2, sessionDeps } from "../oxide/oxideRegistrationFakes"

type Steer = ReturnType<typeof sessionDeps>["l1"]

function claim(steer: (l1: Steer) => void, over: Partial<Record<string, unknown>> = {}) {
  const session = sessionDeps(over)
  steer(session.l1)
  return claimWith(
    {
      registrations: session.registrations,
      nameClaims: { put: vi.fn() },
      recovery: { assertRefunded: vi.fn(), assertUnfunded: vi.fn(), reopen: vi.fn() } as never,
      payloads: new Map(),
      sessionDeps: async () => session.deps,
      redeemTicket: async () => "none",
      withdrawalFee: async () => 0n,
      asks: ASKS,
      reportShortAsk: () => {},
    },
    {
      handle: "alice",
      keys: { account: { getAddress: () => ({ toString: () => L2 }) } as never },
      ticket: null,
    },
  )
}

const HELD = `0x${"99".repeat(32)}` as Hex

describe("a signup's claim refusals", () => {
  it("names the reason and the tag when another account holds the name", async () => {
    const out = claim((l1) =>
      l1.readUserAddress.mockResolvedValue(`0x${"ff".repeat(20)}` as Address),
    )
    await expect(out).rejects.toBeInstanceOf(NameTakenError)
    await expect(out).rejects.toMatchObject({ reason: "registered", handle: "alice" })
  })

  it.each([
    {
      held: "names the name it holds",
      record: undefined,
      code: "onboarding.alreadyClaimed",
      data: { name: "bob.zk.money" },
    },
    {
      held: "holds a name it cannot read",
      record: null,
      code: "onboarding.alreadyClaimedOther",
      data: undefined,
    },
  ])("refuses an account that already $held", async ({ record, code, data }) => {
    const out = claim(
      (l1) => {
        l1.readNameOf.mockResolvedValue(HELD)
        if (record === null) l1.readUserRecord.mockResolvedValue(null as never)
      },
      { resolveLocalTag: async () => "bob" },
    )
    await expect(out).rejects.toMatchObject({ code, data })
  })
})
