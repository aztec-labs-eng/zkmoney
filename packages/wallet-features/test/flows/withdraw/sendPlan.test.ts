/**
 * Which of a plan's sends asks for a relayed release. A burn to its recipient does. A bridge's burn pays an escrow,
 * whose run cannot wait for a relay.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"

const gateways = vi.hoisted(() => ({
  submitSponsoredWithdrawal: vi.fn(async (..._args: unknown[]) => ({})),
  submitBridgeOut: vi.fn(async (..._args: unknown[]) => ({})),
  submitFreshAddressWithdrawal: vi.fn(async (..._args: unknown[]) => ({})),
}))
vi.mock("../../../src/flows/withdraw/withdrawGateway", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  submitSponsoredWithdrawal: gateways.submitSponsoredWithdrawal,
}))
vi.mock("../../../src/flows/withdraw/bridgeOut", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  submitBridgeOut: gateways.submitBridgeOut,
}))
vi.mock("../../../src/flows/withdraw/freshAddressGateway", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  submitFreshAddressWithdrawal: gateways.submitFreshAddressWithdrawal,
}))

const { sendPlan, screenRelaysExits } = await import(
  "../../../src/flows/withdraw/withdrawScreenFlow"
)

const session = {} as never
const screener = {} as never
const plan = (over: object) =>
  ({
    recipient: `0x${"dd".repeat(20)}`,
    amountAtomic: 5n,
    burnAtomic: 5n,
    gasAtomic: 0n,
    proverTip: 0n,
    coin: "DAI",
    route: { kind: "direct" },
    ...over,
  } as never)
const depsOf = (gateway: ReturnType<typeof vi.fn>) => gateway.mock.calls[0]![0]

beforeEach(() => vi.clearAllMocks())

describe("a withdraw plan's send", () => {
  it.each([["direct"], ["swap"]])(
    "asks for a relayed release of a %s plan's burn to its recipient, which the gateway grants where it can",
    async (kind) => {
      await sendPlan(session)(plan({ route: { kind, quote: {} } }), screener, () => {})

      expect(depsOf(gateways.submitSponsoredWithdrawal)).toEqual({
        screener,
        session,
        relayExits: true,
      })
    },
  )

  it("asks for none of a bridge's burn", async () => {
    await sendPlan(session)(plan({ route: { kind: "bridge", choice: {} } }), screener, () => {})

    expect(depsOf(gateways.submitBridgeOut)).toEqual({ screener, session })
    expect(gateways.submitSponsoredWithdrawal).not.toHaveBeenCalled()
  })

  it("asks for a relayed release of a fresh address's burn, which also pays its recipient", async () => {
    await sendPlan(session)(plan({ fresh: true, route: { kind: "direct" } }), screener, () => {})

    expect(depsOf(gateways.submitFreshAddressWithdrawal)).toEqual({
      screener,
      session,
      relayExits: true,
    })
    expect(gateways.submitSponsoredWithdrawal).not.toHaveBeenCalled()
  })

  it("says whether the screen's burn is relayed on a deployment", () => {
    const adapter = `0x${"ea".repeat(20)}`
    expect(screenRelaysExits({ relay: { exitAdapter: adapter } } as never)).toBe(true)
    expect(screenRelaysExits({ relay: {} } as never)).toBe(false)
    expect(screenRelaysExits({})).toBe(false)
    expect(screenRelaysExits(null)).toBe(false)
    expect(screenRelaysExits(undefined)).toBe(false)
  })
})
