/** The automatic ticket claim's pure rules: the gate it decides on, its view, and a refused claim. */
import { describe, expect, it } from "vitest"
import type { OperationRecord } from "@obsidion/front-core/headless"
import {
  claimRefused,
  ticketClaimGate,
  ticketClaimView,
} from "../../../src/flows/paylink/ticketClaim"
import type { PaymentLink } from "../../../src/paylink/types"
import { PAYLINK_FRAGMENT } from "../../fixtures/scanPayloads"

const OPENS = 1_000
const link = (over: Partial<PaymentLink> = {}): PaymentLink => ({
  url: "u",
  fragment: PAYLINK_FRAGMENT,
  status: "unclaimed",
  flavor: "direct",
  claimableFrom: OPENS,
  ...over,
})
const OPEN_AT = OPENS + 30

describe("the automatic claim's gate", () => {
  const ready = { activation: "ready" as const, link: link(), chainNow: OPEN_AT, open: true }
  it.each([
    ["a signup not ready for its burn", { activation: "renew" as const }, { kind: "idle" }],
    ["no signup", { activation: undefined }, { kind: "idle" }],
    ["a link that does not decode", { link: null }, { kind: "idle" }],
    ["an email link", { link: link({ flavor: "email" }) }, { kind: "tap" }],
    ["a claimed link", { link: link({ status: "claimed" }) }, { kind: "tap" }],
    ["an expired window", { link: link({ claimableUntil: OPEN_AT - 1 }) }, { kind: "tap" }],
    [
      "an unread window: the claim itself decides",
      { link: link({ claimableFrom: undefined }) },
      {
        kind: "tap",
      },
    ],
    ["unread chain time", { chainNow: undefined }, { kind: "hold", hold: "preparing" }],
    [
      "a window still to open",
      { chainNow: OPEN_AT - 1 },
      { kind: "hold", hold: { claimableFrom: OPENS } },
    ],
    ["an upgrade or a move holding claims", { open: false }, { kind: "hold", hold: "preparing" }],
    ["an open window", {}, { kind: "claim" }],
  ])("%s", (_, over, gate) => {
    expect(ticketClaimGate({ ...ready, ...over })).toEqual(gate)
  })
})

describe("the automatic claim's view", () => {
  const hold = { kind: "hold", hold: "preparing" } as const
  const none = { running: new Set<string>(), declined: new Set<string>() }
  it.each([
    ["a claim of the link at work", hold, { ...none, running: new Set(["f"]) }, false, "claiming"],
    ["a claim of the link that failed for good", hold, none, true, "tap"],
    [
      "a claim of the link declined here",
      hold,
      { ...none, declined: new Set(["f"]) },
      false,
      "tap",
    ],
    ["a gate that asks for the tap", { kind: "tap" } as const, none, false, "tap"],
    ["a gate that holds", hold, none, false, "hold"],
    ["a gate that claims", { kind: "claim" } as const, none, false, "claiming"],
    ["no automatic claim", { kind: "idle" } as const, none, false, "idle"],
  ])("%s", (_, gate, claims, refused, kind) => {
    expect(ticketClaimView(gate, claims, "f", refused).kind).toBe(kind)
  })
})

describe("a link's refused claim", () => {
  const claim = (startedAt: number, over: Partial<OperationRecord>) =>
    ({
      operationId: `op-${startedAt}`,
      flow: "paylink-claim",
      summary: "Paylink",
      state: "failed",
      startedAt,
      kind: "paylink-claim",
      payload: { linkId: "L" },
      ...over,
    } as OperationRecord)
  it.each([
    ["a final failure", [claim(1, { failure: { code: "unknown" } })], true],
    ["a failure a retry may get past", [claim(1, { failure: { code: "timeout" } })], false],
    ["a sent claim the network turned down", [claim(1, { cause: "dropped" })], true],
    ["a failure the sweep wrote, with no code", [claim(1, { cause: "interrupted" })], false],
    [
      "a later try that runs",
      [claim(1, { failure: { code: "unknown" } }), claim(2, { state: "local" })],
      false,
    ],
    [
      "another link's failure",
      [claim(1, { failure: { code: "unknown" }, payload: { linkId: "M" } } as never)],
      false,
    ],
  ])("%s", (_, records, refused) => {
    expect(claimRefused(records, "L")).toBe(refused)
  })
})
