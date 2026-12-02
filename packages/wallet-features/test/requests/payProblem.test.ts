import { describe, expect, it } from "vitest"
import { refusesRequester } from "../../src/requests/payProblem"

describe("refusesRequester", () => {
  it.each([
    ["requesterMoved", true],
    ["requesterChanged", true],
    ["requesterMismatch", true],
    ["expired", false],
    ["unknownPayee", false],
    ["notUpgraded", false],
  ] as const)("%s refuses the requester: %s", (problem, refused) => {
    expect(refusesRequester(problem)).toBe(refused)
  })
})
