import { beforeAll, describe, expect, it } from "vitest"
import { WITHDRAWAL_PHASE_COPY } from "@obsidion/front-core"
import type { NotificationEntry, WithdrawalRecord } from "@obsidion/front-core"
import { notificationText } from "../../src/ui/notificationText"
import copy from "../../src/ui/notifications.copy"
import { fmt } from "../../src/lib/fmt"
import { seedBridgeBootConfig } from "../support/seedBootConfig"

beforeAll(() =>
  seedBridgeBootConfig({
    provider: "across",
    apiUrl: "https://across.example",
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

const record = (phase: WithdrawalRecord["phase"]) =>
  ({
    localId: "w1",
    phase,
    amount: "25",
    startTime: 0,
    bridgeOut: {
      chainId: 8453,
      chainName: "Base",
      minReceived: "24900000",
      acrossFee: "1",
      nonce: "0x01",
    },
  } as unknown as WithdrawalRecord)

const text = (about: NotificationEntry["about"]) => notificationText({ about })

describe("bridge-out notifications", () => {
  it("names the destination chain while live and once it arrives", () => {
    const live = text({
      kind: "bridgeLive",
      item: { kind: "bridge.withdrawal", record: record("bridging") },
      migration: false,
    })
    expect(live.title).toBe(fmt(copy.bridge.bridgeOutLive, { chain: "Base" }))
    expect(live.description).toContain(WITHDRAWAL_PHASE_COPY.bridging.live)

    const done = text({
      kind: "bridgeEnded",
      item: { kind: "bridge.withdrawal", record: record("done") },
      outcome: "done",
      migration: false,
    })
    expect(done.title).toBe(fmt(copy.bridge.complete, { what: copy.bridge.bridgeOut }))
    expect(done.description).toBe(fmt(copy.bridge.arrivedOn, { amount: "$25", chain: "Base" }))
  })

  it("calls a failed one a bridge out", () => {
    const failed = text({
      kind: "bridgeEnded",
      item: { kind: "bridge.withdrawal", record: record("failed") },
      outcome: "failed",
      migration: false,
    })
    expect(failed.title).toBe(fmt(copy.bridge.failed, { what: copy.bridge.bridgeOut }))
  })
})

describe("bridge-in notifications", () => {
  it("says a bridge-in that never went through stayed in the wallet", () => {
    const failed = text({
      kind: "bridgeInEnded",
      record: {
        originTxHash: `0x${"ab".repeat(32)}`,
        originChainId: 8453,
        depositor: `0x${"a1".repeat(20)}`,
        recipient: `0x${"f0".repeat(20)}`,
        symbol: "USDC",
        inputAmount: "20500000",
        outputAmount: "20000000000000000000",
        fee: "500000",
        inputDecimals: 6,
        status: "failed",
        startTime: 0,
        endTime: 1,
      },
    })
    expect(failed).toEqual({
      title: copy.bridgeIn.failed,
      description: fmt(copy.bridgeIn.failedDescription, {
        amount: "20.50 USDC",
        network: "Base",
      }),
    })
  })
})
