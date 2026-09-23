/**
 * What a registration-funding claim exits: the whole escrow to the reserved SIPA, priced by the
 * signed schedule and the live cut, and refused before anything is built when the registration
 * cannot take it, the note cannot cover it, or the note is not this deployment's.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { PendingRegistrationStore } from "@obsidion/front-core"
import { GOLDEN_TICKET_PROVER_TIP, WITHDRAW_PROCESSOR_TIP } from "@obsidion/core/constants"
import { webStorage } from "../src/platform/storage/WebStorageAdapter"
import { saveRegistrationTerms } from "../src/features/onboarding/registrationTerms"

const dai = (n: number) => BigInt(Math.round(n * 100)) * 10n ** 16n
const CUT = dai(0.1)
const L2_TOKEN = `0x${"00".repeat(31)}aa`
const h = vi.hoisted(() => ({
  fundingCut: vi.fn(async () => 100_000_000_000_000_000n),
  portal: { address: `0x${"11".repeat(20)}` },
}))
vi.mock("@obsidion/sdk", async (original) => ({
  ...(await original<typeof import("@obsidion/sdk")>()),
  readFpcFundingCut: h.fundingCut,
}))
vi.mock("../src/config/env", async (original) => ({
  ...(await original<typeof import("../src/config/env")>()),
  getConfig: () => ({ network: "sandbox" }),
}))
vi.mock("../src/config/oxideTuple", async (original) => ({
  ...(await original<typeof import("../src/config/oxideTuple")>()),
  getOxideTuple: async () => ({ portal: h.portal.address, l2Token: L2_TOKEN }),
  l1PublicClient: () => ({}),
}))
const { registrationExit, RegistrationFundingError } = await import(
  "../src/features/paylink/sponsoredPaylink"
)
const account = `0x${"aa".repeat(20)}`
const l2Address = `0x${"bb".repeat(32)}` as const
const sipaAddress = `0x${"cc".repeat(20)}` as const
const deps = { account: { getAddress: () => ({ toString: () => l2Address }) } } as never
const note = (amount: bigint, token = L2_TOKEN) => ({
  amount,
  tokenAddress: AztecAddress.fromStringUnsafe(token),
})
const store = PendingRegistrationStore.get(webStorage)
/** Fee 0.5, no minimum, both cuts 0.1: the note must exceed 1.81; a 3 note returns 1.2. */
const MINIMUM = dai(1.81)

const terms = (overrides: Partial<Parameters<typeof saveRegistrationTerms>[0]> = {}) =>
  saveRegistrationTerms({
    account,
    tag: "alice",
    deadline: 4102444800,
    fee: String(dai(0.5)),
    minDeposit: "0",
    feeWaived: true,
    paylinkFunded: true,
    paylinkId: "id:link",
    ...overrides,
  })

async function refusal(promise: Promise<unknown>) {
  try {
    await promise
  } catch (err) {
    if (err instanceof RegistrationFundingError) return err.reason
    throw err
  }
  return "claimed"
}

let portals = 0
beforeEach(async () => {
  localStorage.clear()
  await store.load()
  vi.clearAllMocks()
  h.fundingCut.mockResolvedValue(CUT)
  // A fresh portal per test: the cut reader caches one read per deployment.
  h.portal.address = `0x${String(++portals).padStart(40, "0")}`
  await store.upsert(
    account,
    {},
    {
      tag: "alice",
      nameHash: `0x${"dd".repeat(32)}`,
      l2Address,
      l1ChainId: 31337,
      sipaAddress,
      depositToken: `0x${"ee".repeat(20)}`,
      broadcast: true,
      phase: "awaiting_deposit",
      retries: 0,
      startTime: Date.now(),
    },
  )
  terms()
})

describe("paylink registration funding", () => {
  it("never exits for an ordinary claim, even with an unfunded pending reservation", async () => {
    expect(await registrationExit(deps, note(dai(3)), false)).toBeUndefined()
    expect(h.fundingCut).not.toHaveBeenCalled()
    // A second ordinary claim before L1 finalization must also retain its entire note.
    expect(await registrationExit(deps, note(dai(3)), false)).toBeUndefined()
  })

  it("exits the whole escrow to the reserved SIPA with both tips, priced on the live cut", async () => {
    const exit = await registrationExit(deps, note(dai(3)), true)
    expect(exit?.l1Recipient.toString().toLowerCase()).toBe(sipaAddress)
    expect(exit?.amount).toBe(dai(3))
    expect(exit?.processorTip).toBe(WITHDRAW_PROCESSOR_TIP)
    expect(exit?.proverTip).toBe(GOLDEN_TICKET_PROVER_TIP)
    expect(exit?.fundingCut).toBe(CUT)
    // 3 less the 0.1 processor tip, the 1 prover tip and the 0.1 withdrawal cut.
    expect(exit?.sipaBalance).toBe(dai(1.8))
    // Then less the 0.5 fee and the 0.1 deposit cut.
    expect(exit?.eventual).toBe(dai(1.2))
    expect(exit?.tokenAddress.toString()).toBe(L2_TOKEN)
    expect(exit?.tuple.l2Token).toBe(L2_TOKEN)
  })

  it("refuses lapsed terms and an unpublished address before pricing anything", async () => {
    const lapsed = Math.floor(Date.now() / 1000) - 60
    terms({ deadline: lapsed })
    expect(await refusal(registrationExit(deps, note(dai(3)), true))).toBe("expired")
    // The clock the caller passes decides, not the wall clock alone.
    expect((await registrationExit(deps, note(dai(3)), true, lapsed * 1000 - 1))?.amount).toBe(
      dai(3),
    )
    terms()
    await store.upsert(account, { broadcast: false })
    expect(await refusal(registrationExit(deps, note(dai(3)), true))).toBe("unpublished")
    expect(h.fundingCut).toHaveBeenCalledOnce()
    // A deadline of zero is a stamp with no reservation behind it, not a lapse.
    await store.upsert(account, { broadcast: true })
    terms({ deadline: 0 })
    expect((await registrationExit(deps, note(dai(3)), true))?.amount).toBe(dai(3))
  })

  it("needs a signed minimum above the cut once, never on top of the cut", async () => {
    terms({ minDeposit: String(dai(1)) })
    expect(await refusal(registrationExit(deps, note(dai(2.7)), true))).toBe("uncovered")
    const exit = await registrationExit(deps, note(dai(2.7) + 1n), true)
    expect(exit?.amount).toBe(dai(2.7) + 1n)
    expect(exit?.eventual).toBe(dai(0.9) + 1n)
  })

  it("needs less at a zero cut", async () => {
    h.fundingCut.mockResolvedValue(0n)
    expect(await refusal(registrationExit(deps, note(dai(1.61)), true))).toBe("uncovered")
    const exit = await registrationExit(deps, note(dai(1.61) + 1n), true)
    expect(exit?.sipaBalance).toBe(dai(0.51) + 1n)
    expect(exit?.eventual).toBe(dai(0.01) + 1n)
  })

  it("refuses a note that only equals the minimum, and takes one a wei over it", async () => {
    expect(await refusal(registrationExit(deps, note(MINIMUM), true))).toBe("uncovered")
    const exit = await registrationExit(deps, note(MINIMUM + 1n), true)
    expect(exit?.amount).toBe(MINIMUM + 1n)
    expect(exit?.eventual).toBe(dai(0.01) + 1n)
  })

  it("refuses to price the exit while the cut is unread", async () => {
    h.fundingCut.mockRejectedValue(new Error("rpc down"))
    expect(await refusal(registrationExit(deps, note(dai(3)), true))).toBe("unpriced")
  })

  it("refuses an unread note", async () => {
    expect(await refusal(registrationExit(deps, undefined, true))).toBe("unpriced")
  })

  it("refuses a note on another deployment's token before reading the cut", async () => {
    expect(
      await refusal(registrationExit(deps, note(dai(3), `0x${"00".repeat(31)}ab`), true)),
    ).toBe("deployment")
    expect(h.fundingCut).not.toHaveBeenCalled()
  })

  it("refuses a registration with no signed schedule instead of guessing one", async () => {
    terms({ fee: undefined, minDeposit: undefined })
    expect(await refusal(registrationExit(deps, note(dai(3)), true))).toBe("no_schedule")
    terms({ fee: "0", minDeposit: "0" })
    expect(await refusal(registrationExit(deps, note(dai(3)), true))).toBe("no_schedule")
  })

  it("refuses when no registration waits for the deposit", async () => {
    await store.remove(account)
    expect(await refusal(registrationExit(deps, note(dai(3)), true))).toBe("no_registration")
  })

  it("refuses terms no paylink funds, whatever the waiver flag says, before reading anything", async () => {
    terms({ fee: String(dai(10)), minDeposit: String(dai(5)), paylinkFunded: false })
    expect(await refusal(registrationExit(deps, note(dai(3)), true))).toBe("not_ticket")
    terms({ paylinkFunded: false })
    expect(await refusal(registrationExit(deps, note(dai(3)), true))).toBe("not_ticket")
    localStorage.clear()
    expect(await refusal(registrationExit(deps, note(dai(3)), true))).toBe("not_ticket")
    expect(h.fundingCut).not.toHaveBeenCalled()
  })

  it("refuses a binding the last renewal blocked", async () => {
    terms({ paylinkBlocked: true })
    expect(await refusal(registrationExit(deps, note(dai(3)), true))).toBe("blocked")
    expect(h.fundingCut).not.toHaveBeenCalled()
  })
})
