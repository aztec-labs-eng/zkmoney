import { describe, expect, it } from "vitest"
import { coinFigure, tokenFigure } from "../../src/format"
import { fmt } from "../../src/fmt"
import copy from "../../src/notifications/notifications.copy"
import type { NotificationEntry, WithdrawalRecord } from "@obsidion/front-core/headless"
import { notificationText, type BridgeChains } from "../../src/flows/notifications/notificationText"

const bridge: BridgeChains = { chains: [{ chainId: 8453, name: "Base" }] }

const record = (phase: WithdrawalRecord["phase"], filledAmount?: string) =>
  ({
    localId: "w1",
    phase,
    amount: "25",
    startTime: 0,
    swapOutput: "USDC",
    swapOutputDecimals: 6,
    bridgeOut: {
      chainId: 8453,
      chainName: "Base",
      minReceived: "24900000",
      acrossFee: "1",
      nonce: "0x01",
      filledAmount,
    },
  } as unknown as WithdrawalRecord)

const arrived = (r: WithdrawalRecord) =>
  text({
    kind: "bridgeEnded",
    item: { kind: "bridge.withdrawal", record: r },
    outcome: "done",
    migration: false,
  }).description

const text = (about: NotificationEntry["about"]) => notificationText({ about }, bridge)

describe("bridge-out notifications", () => {
  it("names the destination chain while live, and the chain and amount once it arrives", () => {
    const live = text({
      kind: "bridgeLive",
      item: { kind: "bridge.withdrawal", record: record("bridging") },
      migration: false,
    })
    expect(live.title).toContain("Base")

    const done = arrived(record("done"))
    expect(done).toContain("Base")
    expect(done).toContain("24.9")
    expect(done).toContain("USDC")
  })

  it("names what the fill paid once it is read, not the burn", () => {
    const done = arrived(record("done", "25100000"))
    expect(done).toContain("25.1")
    expect(done).toContain("USDC")
    expect(done).not.toContain("$25")
  })

  it("names the burn when the record lacks the output's decimals", () => {
    const done = arrived({ ...record("done"), swapOutputDecimals: undefined })
    expect(done).toContain("$25")
  })

  it.each(["l2_mined", "awaiting_proven", "finalizing_l1"] as const)(
    "names the destination chain while %s releases it",
    (phase) => {
      const live = text({
        kind: "bridgeLive",
        item: { kind: "bridge.withdrawal", record: record(phase) },
        migration: false,
      })
      expect(live.description).toContain("Base")
    },
  )
})

describe("bridge-in notifications", () => {
  it("names what stayed in the wallet and the origin chain the profile lists for it", () => {
    const failed = text({
      kind: "bridgeInEnded",
      record: {
        id: "bridge-in:1",
        originTxHash: `0x${"ab".repeat(32)}`,
        originChainId: 8453,
        depositor: `0x${"a1".repeat(20)}`,
        recipient: `0x${"f0".repeat(20)}`,
        symbol: "USDC",
        inputAmount: "20500000",
        outputAmount: "20000000000000000000",
        fee: "500000",
        inputDecimals: 6,
        outputSymbol: "DAI",
        outputDecimals: 18,
        status: "failed",
        startTime: 0,
        endTime: 1,
      },
    })
    expect(failed.description).toContain(tokenFigure("20.5", "USDC"))
    expect(failed.description).toContain(bridge.chains[0]!.name)
  })

  it("names the token the bridge carried when the refund is not the coin sent", () => {
    const refunded = text({
      kind: "bridgeInEnded",
      record: {
        id: "bridge-in:2",
        originTxHash: `0x${"cd".repeat(32)}`,
        originChainId: 8453,
        depositor: `0x${"a1".repeat(20)}`,
        recipient: `0x${"f0".repeat(20)}`,
        symbol: "ETH",
        inputAmount: "500000000000000000",
        outputAmount: "1500000000",
        fee: "0",
        inputDecimals: 18,
        outputSymbol: "USDC",
        outputDecimals: 6,
        bridged: { symbol: "WETH", amount: "500000000000000000", decimals: 18 },
        status: "refunded",
        startTime: 0,
        endTime: 1,
      },
    })
    expect(refunded.description).toContain("ETH")
    expect(refunded.description).toContain("WETH")
  })

  const WETH = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"
  const DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F"
  const units = new Map([[WETH.toLowerCase(), "ETH"]])
  const filled = (outputToken: string, outputSymbol: string) =>
    notificationText(
      {
        about: {
          kind: "bridgeInEnded",
          record: {
            id: "bridge-in:3",
            originTxHash: `0x${"ef".repeat(32)}`,
            originChainId: 8453,
            depositor: `0x${"a1".repeat(20)}`,
            recipient: `0x${"f0".repeat(20)}`,
            symbol: "ETH",
            inputAmount: "100000000000000000",
            outputAmount: "99800000000000000",
            fee: "200000000000000",
            inputDecimals: 18,
            outputSymbol,
            outputDecimals: 18,
            outputToken: outputToken as `0x${string}`,
            status: "filled",
            startTime: 0,
            endTime: 1,
          },
        },
      },
      bridge,
      undefined,
      units,
    )

  it.each([
    [
      "an investing asset's token on its way to Investments",
      WETH,
      "WETH",
      "filledInvestmentsDescription",
    ],
    ["a Wallet coin on its way to the private balance", DAI, "DAI", "filledDescription"],
  ] as const)("tells a fill of %s", (_, token, symbol, words) => {
    const amount =
      symbol === "WETH"
        ? coinFigure(99_800_000_000_000_000n, 18, "ETH")
        : tokenFigure("0.0998", "DAI")
    expect(filled(token, symbol).description).toBe(fmt(copy.bridgeIn[words], { amount }))
  })
})
