import { describe, expect, it } from "vitest"
import type { NotificationEntry, WithdrawalRecord } from "@obsidion/front-core"
import { notificationText } from "../../src/ui/notificationText"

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
    expect(live.title).toBe("Bridging to Base")
    expect(live.description).toContain("Bridging")

    const done = text({
      kind: "bridgeEnded",
      item: { kind: "bridge.withdrawal", record: record("done") },
      outcome: "done",
      migration: false,
    })
    expect(done.title).toBe("Bridge out complete")
    expect(done.description).toBe("$25 arrived on Base")
  })

  it("calls a failed one a bridge out", () => {
    const failed = text({
      kind: "bridgeEnded",
      item: { kind: "bridge.withdrawal", record: record("failed") },
      outcome: "failed",
      migration: false,
    })
    expect(failed.title).toBe("Bridge out failed")
  })
})
