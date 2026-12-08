/** Whether a verified address takes deposits, read from its record at a given time. */
import { describe, expect, it } from "vitest"
import type { Address } from "viem"
import {
  VERIFIED_DEPOSIT_MARGIN_SECONDS as MARGIN,
  verifiedReadiness,
  type VerifiedAuthorization,
  type VerifiedReadiness,
} from "../../../src/engine/deposits/sipaDeposits"

const SIPA = `0x${"a1".repeat(20)}` as Address
const NOW = 1_000_000_000
/** Unix seconds, a day after `NOW`. */
const DAY_AFTER = NOW / 1000 + 86_400

const authorization = (over: Partial<VerifiedAuthorization> = {}): VerifiedAuthorization => ({
  operationId: "auth-1",
  deadline: DAY_AFTER,
  maxAmount: "100",
  ...over,
})
const landed = { operationId: "broadcast", landed: true } as const

describe("verifiedReadiness", () => {
  it.each<[string, VerifiedAuthorization[] | undefined, VerifiedReadiness]>([
    ["a plain address", undefined, { status: "none" }],
    ["a verified address never authorized", [], { status: "none" }],
    ["an authorization not settled", [authorization()], { status: "authorizing" }],
    [
      "an authorization whose broadcast has not landed",
      [authorization({ authorized: true, log: { operationId: "broadcast" } })],
      { status: "publishing", deadline: DAY_AFTER },
    ],
    [
      "a landed log broadcast",
      [authorization({ authorized: true, log: landed })],
      { status: "ready", address: SIPA, deadline: DAY_AFTER },
    ],
    [
      "a landed log broadcast once an Outbox one is sent",
      [authorization({ authorized: true, log: landed, outbox: { operationId: "outbox" } })],
      { status: "publishing", deadline: DAY_AFTER },
    ],
    [
      "a landed Outbox broadcast",
      [authorization({ authorized: true, outbox: landed })],
      { status: "ready", address: SIPA, deadline: DAY_AFTER },
    ],
    [
      "a landed broadcast while a newer authorization is sent",
      [
        authorization({ authorized: true, outbox: landed }),
        authorization({ operationId: "auth-2", deadline: DAY_AFTER + 86_400 }),
      ],
      { status: "ready", address: SIPA, deadline: DAY_AFTER },
    ],
    [
      "the newer of two landed broadcasts",
      [
        authorization({ authorized: true, outbox: landed }),
        authorization({
          operationId: "auth-2",
          deadline: DAY_AFTER + 86_400,
          authorized: true,
          log: landed,
        }),
      ],
      { status: "ready", address: SIPA, deadline: DAY_AFTER + 86_400 },
    ],
    [
      "a landed broadcast past its deadline",
      [authorization({ authorized: true, outbox: landed, deadline: NOW / 1000 })],
      { status: "none" },
    ],
    [
      "a landed broadcast inside the margin before its deadline",
      [authorization({ authorized: true, outbox: landed, deadline: NOW / 1000 + MARGIN - 1 })],
      { status: "none" },
    ],
    [
      "a landed broadcast just before that margin",
      [authorization({ authorized: true, outbox: landed, deadline: NOW / 1000 + MARGIN + 1 })],
      { status: "ready", address: SIPA, deadline: NOW / 1000 + MARGIN + 1 },
    ],
  ])("reads %s", (_, authorizations, readiness) => {
    const verified = authorizations && { authorizations }
    expect(verifiedReadiness({ sipaAddress: SIPA, verified }, NOW)).toEqual(readiness)
  })
})
