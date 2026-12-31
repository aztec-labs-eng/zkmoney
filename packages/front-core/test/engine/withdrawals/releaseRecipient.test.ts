/** Which address a withdrawal names: a route pays the executor first, a direct one its recipient. */
import { describe, expect, it } from "vitest"
import type { Address, Hex } from "viem"
import { releaseRecipient } from "../../../src/engine/withdrawals/releaseRecipient"

const RECIPIENT = `0x${"11".repeat(20)}` as Address
const EXECUTOR = `0x${"e0".repeat(20)}` as Address
const NONCE = `0x${"01".repeat(32)}` as Hex

describe("releaseRecipient", () => {
  it("is the recipient of a direct withdrawal", () => {
    expect(releaseRecipient({ recipient: RECIPIENT })).toBe(RECIPIENT)
  })

  it.each([
    {
      name: "an ETH swap",
      route: {
        executorSwap: { executor: EXECUTOR, nonce: NONCE, minOut: "1", wethAdapter: RECIPIENT },
      },
    },
    { name: "an unwrap", route: { executorUnwrap: { executor: EXECUTOR, nonce: NONCE } } },
    {
      name: "a stablecoin payout",
      route: {
        stablecoinPayout: {
          executor: EXECUTOR,
          nonce: NONCE,
          output: "USDC" as const,
          minOut: "1",
        },
      },
    },
    {
      name: "a bridge-out",
      route: {
        bridgeOut: {
          provider: "across" as const,
          chainId: 8453,
          chainName: "Base",
          minReceived: "1",
          acrossFee: "0",
          nonce: NONCE,
          relayerTip: "0",
          executor: EXECUTOR,
          refundTo: RECIPIENT,
        },
      },
    },
  ])("is the executor of $name", ({ route }) => {
    expect(releaseRecipient({ recipient: RECIPIENT, ...route })).toBe(EXECUTOR)
  })

  it("is the recipient of a payout a retired executor ran", () => {
    const stablecoinPayout = { output: "USDC" as const, minOut: "1" }
    expect(releaseRecipient({ recipient: RECIPIENT, stablecoinPayout })).toBe(RECIPIENT)
  })
})
