import { afterEach, describe, expect, it, vi } from "vitest"
import { zeroAddress, type Address } from "viem"

vi.mock("../src/config/env", () => ({ getConfig: () => ({ network: "testnet" }) }))

import { chooseBeneficiary } from "../src/features/onboarding/registrationTerms"

const CONTROLLER = "0xc32fd88cbd0f3908ba4756686707d5dedbd791c5" as Address
const FUNDER = "0xddf9b46c9f6337bf6e19c3f8eea8e07b1b74d68a" as Address
const OPERATOR = "0x078987244486ff338f74db48530afbd3aba60fd5" as Address

function chain(beneficiaries: Address[]) {
  return (fn: "beneficiaries" | "nextBeneficiaryId", args?: readonly [bigint]) => {
    if (fn === "nextBeneficiaryId") return Promise.resolve(BigInt(beneficiaries.length))
    return Promise.resolve(beneficiaries[Number(args![0])] ?? zeroAddress)
  }
}

describe("chooseBeneficiary", () => {
  afterEach(() => vi.restoreAllMocks())

  it("pays the configured id silently when the controller allowlists it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    await expect(chooseBeneficiary(chain([OPERATOR, FUNDER]), 1, CONTROLLER)).resolves.toBe(FUNDER)
    expect(warn).not.toHaveBeenCalled()
  })

  it("keeps the fallback to the newest id and reports the miss", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    await expect(chooseBeneficiary(chain([OPERATOR]), 1, CONTROLLER)).resolves.toBe(OPERATOR)
    expect(warn).toHaveBeenCalledTimes(1)
    const line = warn.mock.calls[0].map(String).join(" ")
    expect(line).toContain(CONTROLLER)
    expect(line).toContain("1")
    expect(line).toContain(OPERATOR)
  })

  it("throws when nothing is allowlisted", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {})
    await expect(chooseBeneficiary(chain([]), 1, CONTROLLER)).rejects.toThrow(
      /allowlists no fee beneficiary/,
    )
  })
})
