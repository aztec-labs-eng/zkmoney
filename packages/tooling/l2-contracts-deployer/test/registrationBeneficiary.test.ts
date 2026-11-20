import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@oxide/l1-contracts", () => ({ ForwardingTableAbi: [] }))
vi.mock("viem", async (importOriginal) => ({
  ...(await importOriginal<typeof import("viem")>()),
  createPublicClient: vi.fn(),
}))

import { createPublicClient } from "viem"
import { beneficiaryPlan, ensureFunderBeneficiary } from "../src/registrationBeneficiary.js"

const FUNDER = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"
const TABLE = "0x" + "1".repeat(40)
const OTHER = "0x" + "2".repeat(40)
const OWNER = "0x" + "3".repeat(40)

describe("beneficiaryPlan", () => {
  it("skips a manifest without a funder", () => {
    expect(beneficiaryPlan(undefined, FUNDER)).toBe("no-funder")
    expect(beneficiaryPlan("0x0000000000000000000000000000000000000000", FUNDER)).toBe("no-funder")
  })

  it("flags a funder that is not the table's beneficiary", () => {
    expect(beneficiaryPlan(FUNDER, FUNDER.toLowerCase())).toBe("beneficiary")
    expect(beneficiaryPlan(FUNDER, OTHER)).toBe("missing")
  })
})

describe("ensureFunderBeneficiary", () => {
  const readContract = vi.fn()
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(createPublicClient).mockReturnValue({ readContract } as never)
  })

  const reads = (beneficiary: string) =>
    readContract.mockImplementation(({ functionName }: { functionName: string }) =>
      Promise.resolve(functionName === "owner" ? OWNER : beneficiary),
    )
  const check = (fpcFunder: string | undefined) =>
    ensureFunderBeneficiary({ l1RpcUrl: "http://l1", forwardingTable: TABLE, fpcFunder, log() {} })

  it("returns no-funder without touching the chain", async () => {
    expect(await check(undefined)).toBe("no-funder")
    expect(createPublicClient).not.toHaveBeenCalled()
  })

  it("passes the table's beneficiary", async () => {
    reads(FUNDER)
    expect(await check(FUNDER)).toBe("beneficiary")
    expect(readContract).toHaveBeenCalledWith(
      expect.objectContaining({ address: TABLE, functionName: "$beneficiary" }),
    )
  })

  it("refuses another beneficiary, naming the table owner and the call to make", async () => {
    reads(OTHER)
    await expect(check(FUNDER)).rejects.toThrow(
      `only the table owner ${OWNER} can set it: cast send ${TABLE} 'setBeneficiary(address)' ${FUNDER}`,
    )
  })
})
