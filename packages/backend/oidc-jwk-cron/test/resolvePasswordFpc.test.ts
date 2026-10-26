/**
 * Unit tests for the fail-closed PasswordFPC resolver used by the JWK cron.
 * Pure — no PXE / sandbox; the deps are minimal structural mocks.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { resolvePasswordFpc, type PasswordFpcResolverDeps } from "../src/fpc/resolvePasswordFpc.js"

const FPC_ADDRESS = AztecAddress.fromBigIntUnsafe(0xabcn)
const VALID_PASSWORD = "s3cr3t-Passw0rd-never-leak-x12y" // 31 printable-ASCII chars

function makeDeps(overrides?: {
  address?: AztecAddress | undefined
  instance?: { address: AztecAddress } | undefined
}): { deps: PasswordFpcResolverDeps; register: ReturnType<typeof vi.fn> } {
  const address = "address" in (overrides ?? {}) ? overrides!.address : FPC_ADDRESS
  const instance = "instance" in (overrides ?? {}) ? overrides!.instance : { address: FPC_ADDRESS }
  const register = vi.fn().mockResolvedValue(undefined)
  // Cast the structural mock — the helper only needs these few methods, not full PXE/Node/CS.
  const deps = {
    contractService: {
      getContractAddress: vi.fn().mockResolvedValue(address),
      getArtifactForContract: vi.fn().mockResolvedValue({}),
    },
    node: { getContract: vi.fn().mockResolvedValue(instance) },
    pxe: {
      registerContractClass: vi.fn().mockResolvedValue(undefined),
      registerContract: register,
    },
  } as unknown as PasswordFpcResolverDeps
  return { deps, register }
}

describe("resolvePasswordFpc — fail-closed PasswordFPC resolution", () => {
  let savedEnv: string | undefined
  beforeEach(() => {
    savedEnv = process.env.FPC_PASSWORD
    delete process.env.FPC_PASSWORD
  })
  afterEach(() => {
    if (savedEnv === undefined) delete process.env.FPC_PASSWORD
    else process.env.FPC_PASSWORD = savedEnv
  })

  it("resolves, registers the FPC on the PXE, and returns the source on the happy path", async () => {
    const { deps, register } = makeDeps()
    const result = await resolvePasswordFpc(deps, VALID_PASSWORD)
    expect(result.address.equals(FPC_ADDRESS)).toBe(true)
    expect(result.password).toBe(VALID_PASSWORD)
    expect(register).toHaveBeenCalledOnce()
    // The artifact fetch is anchored on the resolved address, never re-derived.
    expect(deps.contractService.getArtifactForContract).toHaveBeenCalledWith(
      expect.anything(),
      FPC_ADDRESS,
    )
  })

  it("throws on a missing password (and never registers / never returns a fallback)", async () => {
    const { deps, register } = makeDeps()
    await expect(resolvePasswordFpc(deps, undefined)).rejects.toThrow(/FPC_PASSWORD/)
    expect(register).not.toHaveBeenCalled()
  })

  it("throws on the Terraform REPLACE placeholder", async () => {
    const { deps } = makeDeps()
    await expect(resolvePasswordFpc(deps, "REPLACE")).rejects.toThrow(/placeholder/)
  })

  it("throws when the PasswordFPC address is absent from the registry", async () => {
    const { deps, register } = makeDeps({ address: undefined })
    await expect(resolvePasswordFpc(deps, VALID_PASSWORD)).rejects.toThrow(
      /not found in the registry/,
    )
    expect(register).not.toHaveBeenCalled()
  })

  it("throws when the registered address is not present on-chain", async () => {
    const { deps, register } = makeDeps({ instance: undefined })
    await expect(resolvePasswordFpc(deps, VALID_PASSWORD)).rejects.toThrow(/not found on-chain/)
    expect(register).not.toHaveBeenCalled()
  })
})
