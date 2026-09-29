/**
 * The gateway's last check runs immediately before any transfer request, on the injected-wallet path and on the
 * desktop hand-off, and again each time the desktop helper is about to send. A failed check requests nothing.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { parseUnits, type Address, type Hex } from "viem"
import { seedBootConfig } from "./seedBootConfig"

const TOKEN = `0x${"ee".repeat(20)}` as Address
const SIPA = `0x${"ab".repeat(20)}` as Address
const HASH = `0x${"11".repeat(32)}` as Hex
const order = vi.hoisted(() => [] as string[])
const bridge = vi.hoisted(() => ({ active: false, submit: vi.fn() }))

vi.mock("../src/config/oxideTuple", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/oxideTuple")>()),
  getOxideTuple: async () => ({ token: `0x${"ee".repeat(20)}` }),
  l1PublicClient: () => ({
    waitForTransactionReceipt: async () => ({ status: "success" }),
  }),
}))
vi.mock("../src/platform/desktopBridge", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/platform/desktopBridge")>()),
  isDesktopL1SubmitActive: () => bridge.active,
  submitViaDesktopBridge: bridge.submit,
}))
vi.mock("../src/features/deposit/l1DepositTokenBalance", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/features/deposit/l1DepositTokenBalance")>()),
  readL1DepositTokenBalance: async () => {
    order.push("balance")
    return { raw: 10n ** 30n }
  },
}))
vi.mock("../src/features/deposit/l1Wallet", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/features/deposit/l1Wallet")>()),
  getL1Clients: async () => ({
    account: `0x${"aa".repeat(20)}`,
    chain: {},
    walletClient: {
      writeContract: async ({ functionName }: { functionName: string }) => {
        order.push(functionName)
        return `0x${"11".repeat(32)}`
      },
    },
  }),
}))

type Gateway = {
  tokenMeta: () => Promise<{ address: Address; symbol: string; decimals: number }>
  quotedFee: () => Promise<bigint>
  stampFunding: () => Promise<void>
  deposit: (params: Record<string, unknown>) => Promise<unknown>
}
let gateway: Gateway

beforeAll(async () => {
  await seedBootConfig()
  const { getSipaDepositGateway } = await import("../src/features/deposit/sipaGateway")
  gateway = getSipaDepositGateway() as unknown as Gateway
  gateway.tokenMeta = async () => ({ address: TOKEN, symbol: "DAI", decimals: 18 })
  gateway.quotedFee = async () => parseUnits("0.5", 18)
  gateway.stampFunding = async () => {}
})

beforeEach(() => {
  order.length = 0
  bridge.active = false
  bridge.submit.mockReset()
})

const send = (
  preflight: (fresh: { feeDisplay: string }) => Promise<void>,
  beforeApprove?: () => Promise<void>,
) =>
  gateway.deposit({
    target: { address: SIPA, name: "alice.oxide.eth" },
    amountDisplay: "2.5",
    from: `0x${"aa".repeat(20)}`,
    tokenSymbol: "DAI",
    preflight,
    beforeApprove,
  })

describe("sipaGateway deposit preflight", () => {
  it("checks right before the wallet transfer, with the fee read for this send", async () => {
    const preflight = vi.fn(async (fresh: { feeDisplay: string }) => {
      order.push(`preflight:${fresh.feeDisplay}`)
    })
    await send(preflight)
    expect(order).toEqual(["balance", "balance", "preflight:0.5", "transfer"])
  })

  it("requests no transfer when the check fails", async () => {
    const refusal = new Error("Network capacity changed. Review your deposit.")
    await expect(send(async () => Promise.reject(refusal))).rejects.toBe(refusal)
    expect(order).not.toContain("transfer")
  })

  it("checks before the desktop hand-off, and hands the helper a recheck of the same kind", async () => {
    bridge.active = true
    const preflight = vi.fn(async () => {
      order.push("preflight")
    })
    const beforeApprove = vi.fn()
    bridge.submit.mockImplementation(
      async (submission: {
        recheck: () => Promise<void>
        display: { lines: [string, string][] }
      }) => {
        order.push("handoff")
        await submission.recheck()
        return HASH
      },
    )
    await send(preflight, beforeApprove)
    expect(order).toEqual(["balance", "preflight", "handoff", "preflight"])
    expect(preflight).toHaveBeenLastCalledWith({ feeDisplay: "0.5" })
    // The bridge client records the approval; the gateway only hands the caller's hook through.
    expect(bridge.submit.mock.calls[0]![0]).toMatchObject({ beforeApprove })
    const { display } = bridge.submit.mock.calls[0]![0] as {
      display: { lines: [string, string][] }
    }
    expect(display.lines.length).toBeLessThanOrEqual(10)
    expect(
      display.lines.every(([label, value]) => label.length <= 200 && value.length <= 200),
    ).toBe(true)
    expect(Object.fromEntries(display.lines)["Network capacity"]).toMatch(
      /doesn't reserve capacity/,
    )
  })

  it("never opens the desktop helper when the first check fails", async () => {
    bridge.active = true
    await expect(send(async () => Promise.reject(new Error("stop")))).rejects.toThrow("stop")
    expect(bridge.submit).not.toHaveBeenCalled()
  })
})
