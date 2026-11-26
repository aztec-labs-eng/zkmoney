import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@obsidion/l1-contracts/artifacts.js", () => ({ NameRegistryAbi: [] }))
vi.mock("@obsidion/l1-contracts/name_registry.js", () => ({ readRegistrationController: vi.fn() }))
vi.mock("@obsidion/l1-contracts/registration_controller.js", () => ({ readIsBeneficiary: vi.fn() }))
vi.mock("viem", async (importOriginal) => ({
  ...(await importOriginal<typeof import("viem")>()),
  createPublicClient: vi.fn(),
}))

import { readIsBeneficiary } from "@obsidion/l1-contracts/registration_controller.js"
import { readRegistrationController } from "@obsidion/l1-contracts/name_registry.js"
import { createPublicClient } from "viem"
import { beneficiaryPlan, ensureFunderBeneficiary } from "../src/registrationBeneficiary.js"

const FUNDER = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"
const REGISTRY = "0x" + "1".repeat(40)
const CONTROLLER = "0x" + "2".repeat(40)
const OWNER = "0x" + "3".repeat(40)

describe("beneficiaryPlan", () => {
  it("skips a manifest without a funder", () => {
    expect(beneficiaryPlan(undefined, false)).toBe("no-funder")
    expect(beneficiaryPlan("0x0000000000000000000000000000000000000000", false)).toBe("no-funder")
  })

  it("flags only a funder that is missing", () => {
    expect(beneficiaryPlan(FUNDER, true)).toBe("allowlisted")
    expect(beneficiaryPlan(FUNDER, false)).toBe("missing")
  })
})

describe("ensureFunderBeneficiary", () => {
  const readContract = vi.fn()
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(createPublicClient).mockReturnValue({ readContract } as never)
    vi.mocked(readRegistrationController).mockResolvedValue(CONTROLLER)
    readContract.mockResolvedValue(OWNER)
  })

  const check = (fpcFunder: string | undefined) =>
    ensureFunderBeneficiary({ l1RpcUrl: "http://l1", nameRegistry: REGISTRY, fpcFunder, log() {} })

  it("returns no-funder without touching the chain", async () => {
    expect(await check(undefined)).toBe("no-funder")
    expect(createPublicClient).not.toHaveBeenCalled()
  })

  it("passes a listed funder", async () => {
    vi.mocked(readIsBeneficiary).mockResolvedValue(true)
    expect(await check(FUNDER)).toBe("allowlisted")
    expect(readIsBeneficiary).toHaveBeenCalledWith(expect.anything(), CONTROLLER, FUNDER)
    expect(readContract).not.toHaveBeenCalled()
  })

  it("refuses a missing funder, naming the registry owner and the call to make", async () => {
    vi.mocked(readIsBeneficiary).mockResolvedValue(false)
    await expect(check(FUNDER)).rejects.toThrow(
      `only the NameRegistry owner ${OWNER} can add it: cast send ${CONTROLLER} 'addBeneficiary(address)' ${FUNDER}`,
    )
    expect(readContract).toHaveBeenCalledWith(
      expect.objectContaining({ address: REGISTRY, functionName: "owner" }),
    )
  })
})
