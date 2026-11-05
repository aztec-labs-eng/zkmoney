/**
 * A deposit a bridge-in paid reads "Bridge in" with its origin chain as the avatar; a bridge-in
 * still bridging, or back on its origin chain, has its own row.
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { Hex } from "viem"
import type { BridgeInRecord, FeedItem, SipaDeposit } from "@obsidion/front-core"

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

// The real host mounts every activity sheet over the session; a row only calls `open`.
const { host, hostModule } = vi.hoisted(() => {
  const host = { open: vi.fn(), depositDecimals: () => 18 }
  return { host, hostModule: () => ({ useActivityHost: () => host }) }
})
vi.mock("../../../src/ui/activity/ActivityDetailHost/ActivityDetailHost", hostModule) // slice-check-ignore: no host seam

const { ActivityRow } = await import("../../../src/ui/activity/ActivityRow/ActivityRow")
const { default: copy } = await import("../../../src/ui/activity/ActivityRow.copy")
const { seedBridgeBootConfig } = await import("../../support/seedBootConfig")

const ADDRESS = `0x${"d1".repeat(20)}` as Hex
const ORIGIN_TX = `0x${"0b".repeat(32)}` as Hex
const bridged = (over: Partial<BridgeInRecord> = {}): BridgeInRecord => ({
  originTxHash: ORIGIN_TX,
  originChainId: 8453,
  depositor: `0x${"a1".repeat(20)}`,
  recipient: ADDRESS,
  symbol: "USDC",
  inputAmount: "20500000",
  outputAmount: "20000000000000000000",
  fee: "500000",
  inputDecimals: 6,
  outputSymbol: "DAI",
  outputDecimals: 18,
  status: "filled",
  startTime: 1_700_000_000_000,
  ...over,
})
const record = {
  sipaAddress: ADDRESS,
  phase: "claimed",
  amount: "20",
  netAmount: "19500000000000000000",
  fee: "500000000000000000",
  tokenSymbol: "DAI",
  startTime: 1_700_000_000_000,
} as SipaDeposit
const depositItem = (bridgeIn?: BridgeInRecord) =>
  ({
    kind: "deposit",
    id: ADDRESS,
    ts: record.startTime,
    direction: "in",
    pending: false,
    record,
    ...(bridgeIn ? { bridgeIn } : {}),
  } as unknown as FeedItem)
const bridgeInItem = (over: Partial<BridgeInRecord>) =>
  ({
    kind: "bridgeIn",
    id: `bridge-in:${ORIGIN_TX}`,
    ts: 1_700_000_000_000,
    direction: "in",
    pending: true,
    record: bridged(over),
  } as unknown as FeedItem)

describe("bridge-in activity rows", () => {
  let container: HTMLDivElement
  let root: Root
  const show = (item: FeedItem) => act(async () => root.render(<ActivityRow item={item} />))
  const name = () => container.querySelector(".zkm-activity-row__name-line")?.textContent
  const amount = () => container.querySelector(".zkm-activity-row__amount")?.textContent
  const chainAvatar = () => container.querySelector("img.ww-chain-icon")
  const press = () =>
    act(async () => container.querySelector<HTMLButtonElement>(".zkm-activity-row__top")!.click())

  beforeAll(() =>
    seedBridgeBootConfig({
      provider: "across",
      apiUrl: "https://across.example/api",
      chains: [
        {
          chainId: 8453,
          name: "Base",
          etaMinutes: 7,
          rpcUrl: "https://base.example",
          in: [],
          out: [],
        },
      ],
    }),
  )

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    host.open.mockClear()
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("labels a deposit a bridge-in paid Bridge in, with its origin chain, and opens the deposit", async () => {
    await show(depositItem(bridged()))
    expect(name()).toBe(copy.counterparty.bridgeIn)
    expect(chainAvatar()).not.toBeNull()
    expect(amount()).toBe("+$19.50")
    await press()
    expect(host.open).toHaveBeenCalledWith({ kind: "deposit", address: ADDRESS })
  })

  it("keeps a plain deposit's label and icon", async () => {
    await show(depositItem())
    expect(name()).toBe(copy.counterparty.deposit)
    expect(chainAvatar()).toBeNull()
  })

  it("shows what lands while bridging, and opens the bridge-in", async () => {
    await show(bridgeInItem({ status: "pending" }))
    expect(name()).toBe(copy.counterparty.bridgeIn)
    expect(amount()).toBe("+$20")
    expect(container.textContent).toContain(copy.status.pending)
    expect(chainAvatar()).not.toBeNull()
    await press()
    expect(host.open).toHaveBeenCalledWith({ kind: "bridgeIn", id: ORIGIN_TX })
  })

  it.each([
    ["refunded", "Refunded"],
    ["expired", "Expired"],
    ["failed", "Failed"],
  ] as const)("shows the origin amount once %s", async (status, label) => {
    await show(bridgeInItem({ status }))
    expect(amount()).toBe("20.50 USDC") // slice-check-ignore: a figure, not copy
    expect(container.textContent).toContain(label)
  })
})
