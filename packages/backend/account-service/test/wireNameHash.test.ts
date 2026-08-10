/**
 * Wire nameHash parity (backend ↔ front-core): both sides pin the SAME vector so a drift in either
 * copy of `composeWireNameHash` — or between @aztec/viem and upstream viem — fails CI rather than
 * at the /domain/sign binding. Front-core's half is test/services/wireDomain.test.ts.
 */
import { describe, expect, it } from "vitest"

import { composeWireNameHash } from "../src/services/domain/wireNameHash.js"

const EXPECTED_ALICE_OXIDESTAGING =
  "0x362ff52ec1322af82c3743567f194601ce6513a0f846f8851a1334e3bdd706cd"

describe("composeWireNameHash (backend copy)", () => {
  it("matches the pinned cross-package vector", () => {
    expect(composeWireNameHash("alice", "oxidestaging.eth")).toBe(EXPECTED_ALICE_OXIDESTAGING)
  })

  it("does not double-append an already-qualified tag", () => {
    expect(composeWireNameHash("alice.oxidestaging.eth", "oxidestaging.eth")).toBe(
      EXPECTED_ALICE_OXIDESTAGING,
    )
  })
})
