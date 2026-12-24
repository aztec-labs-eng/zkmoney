/** Where a deposit address's broadcast stands, as the status line under the address reads it. */
import { expect, it } from "vitest"
import type { SipaBroadcast } from "@obsidion/front-core/headless"
import { broadcastStatus } from "../../src/broadcasts/broadcastStatus"

const job = (over: Partial<SipaBroadcast>): SipaBroadcast => ({
  kind: "deposit",
  source: { type: "slot" },
  state: "queued",
  createdAt: 0,
  failures: 0,
  ...over,
})

it("reads a landed broadcast as published, and one being built or sent as proving", () => {
  expect(broadcastStatus(job({ state: "landed" }), 0)).toBe("published")
  expect(broadcastStatus(job({ state: "proving" }), 0)).toBe("proving")
  expect(broadcastStatus(job({ state: "sent" }), 0)).toBe("proving")
})

it("names what a deferred broadcast waits for", () => {
  expect(broadcastStatus(job({ wait: "unlock" }), 0)).toBe("unlock")
  expect(broadcastStatus(job({ wait: "registration" }), 0)).toBe("registration")
  expect(broadcastStatus(job({ wait: "balanceMove" }), 0)).toBe("moving")
  expect(broadcastStatus(job({ wait: "allowance" }), 0)).toBe("allowance")
  expect(broadcastStatus(job({ wait: "fees" }), 0)).toBe("fees")
})

it("reads a wait for an earlier relay request as waiting, not as a failure", () => {
  expect(broadcastStatus(job({ wait: "relay", retryAt: 100 }), 50)).toBe("waiting")
})

it("reads a failed or backed-off broadcast as retrying until its retry time passes", () => {
  expect(broadcastStatus(job({ failures: 1 }), 0)).toBe("retrying")
  expect(broadcastStatus(job({ retryAt: 100 }), 50)).toBe("retrying")
  expect(broadcastStatus(job({ retryAt: 100 }), 150)).toBe("waiting")
  expect(broadcastStatus(job({}), 0)).toBe("waiting")
})
