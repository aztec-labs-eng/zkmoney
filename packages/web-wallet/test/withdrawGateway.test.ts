/**
 * What the web withdraw rail persists about a mined burn. The tip is the load-bearing part: the
 * portal pays it out of the burned amount, and the record is the only place the sheet can learn
 * what the recipient is left with, since nothing reads it back off chain.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { parseUnits, type Address, type Hex } from "viem"
import { WITHDRAW_PROCESSOR_TIP } from "@obsidion/core/constants"

const L2_TX = `0x${"0a".repeat(32)}` as Hex
const RECIPIENT = `0x${"dd".repeat(20)}` as Address

vi.mock("../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/env")>()),
  getConfig: () => ({ l1ChainId: 11155111 }),
  l1Transport: () => ({}),
}))
// An empty tuple resolves no withdrawal wiring, so the chain watcher is skipped.
vi.mock("../src/config/oxideTuple", () => ({ getOxideTuple: async () => ({}) }))
vi.mock("../src/features/onboarding/accountSetup", () => ({
  claimSponsorContext: async () => ({ fpcAddress: {}, policy: {} }),
  noteSubscribed: vi.fn(),
}))
vi.mock("../src/features/fees/fpcRefuel", () => ({ maybeRefuelFpc: vi.fn() }))

const { getWithdrawalStore, submitSponsoredWithdrawal } = await import(
  "../src/features/withdraw/withdrawGateway"
)

const deps = () =>
  ({
    wallet: {},
    account: {},
    contractService: {},
    screener: { screen: async () => ({ compliant: true }) },
    tokenService: {
      fetchTokenInformation: async () => ({ symbol: "DAI" }),
      exitToL1PrivateSponsored: async () => ({
        txHash: L2_TX,
        blockNumber: 42,
        amount: parseUnits("120", 18),
        humanReadableAmount: "120",
        l1Recipient: RECIPIENT,
      }),
    },
  } as unknown as Parameters<typeof submitSponsoredWithdrawal>[0])

describe("submitSponsoredWithdrawal", () => {
  beforeEach(async () => {
    localStorage.clear()
    await getWithdrawalStore().clearAll()
  })

  it("records the flat processor tip beside the amount the burn removed", async () => {
    const record = await submitSponsoredWithdrawal(deps(), RECIPIENT, "120", vi.fn())

    expect(record.phase).toBe("l2_mined")
    expect(record.rawAmount).toBe(parseUnits("120", 18).toString())
    expect(record.processorTip).toBe(WITHDRAW_PROCESSOR_TIP.toString())
    expect(getWithdrawalStore().get(record.localId)?.processorTip).toBe(
      WITHDRAW_PROCESSOR_TIP.toString(),
    )
  })

  it("stamps the recipient alias onto the record", async () => {
    const record = await submitSponsoredWithdrawal(deps(), RECIPIENT, "120", vi.fn(), "Rainbow")
    expect(record.recipientAlias).toBe("Rainbow")
  })

  it("leaves a pre-mine failure without a tip, so it shows no breakdown", async () => {
    const failing = deps()
    failing.tokenService.exitToL1PrivateSponsored = (async () => {
      throw new Error("Passkey assertion returned no credential")
    }) as never

    await expect(submitSponsoredWithdrawal(failing, RECIPIENT, "120", vi.fn())).rejects.toThrow(
      /Passkey/,
    )

    const [record] = getWithdrawalStore().list()
    expect(record?.phase).toBe("failed")
    expect(record?.processorTip).toBeUndefined()
  })

  it("drops the seeded record when the stage callback cancels before the burn", async () => {
    const cancel = (stage: string) => {
      if (stage === "proving") throw new Error("Cancelled")
    }
    await expect(submitSponsoredWithdrawal(deps(), RECIPIENT, "120", cancel)).rejects.toThrow(
      /Cancelled/,
    )
    expect(getWithdrawalStore().list()).toHaveLength(0)
  })
})
