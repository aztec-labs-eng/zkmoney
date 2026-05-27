/**
 * Unit tests for EmailRegistryServer.addJWK / removeJWK error propagation.
 *
 * These methods previously swallowed on-chain failures. Now they rethrow: a swallowed failure
 * lets JWKSyncService record the key in the DB anyway (the DB write follows the contract call),
 * desyncing the registry from on-chain — and, once fees are paid via the PasswordFPC, a fee
 * failure must abort the run rather than silently advance the DB. This guards the rethrow.
 */

import { describe, it, expect, vi, beforeEach } from "vitest"
import { EmailRegistryServer } from "../src/services/EmailRegistryServer.js"

function makeServer(send: () => Promise<unknown>) {
  // ServiceContractBase's constructor only stores fields + kicks off a fire-and-forget
  // registerContractWithName; a stub that resolves is enough.
  const contractService = { registerContractWithName: vi.fn().mockResolvedValue(undefined) }
  const admin = { getAddress: () => AztecAddressStub } as any
  const server = new EmailRegistryServer({} as any, admin, "netid", contractService as any)

  const registry = {
    withWallet: () => ({
      methods: {
        add_jwk: () => ({ send }),
        remove_jwk: () => ({ send }),
      },
    }),
  }
  vi.spyOn(server, "getEmailRegistry").mockResolvedValue(registry as any)
  // getSendOptions is protected; stub it so the JWK path doesn't touch a real wallet.
  vi.spyOn(server as any, "getSendOptions").mockResolvedValue({ from: AztecAddressStub })
  return server
}

const AztecAddressStub = { toString: () => "0xadmin" } as any

describe("EmailRegistryServer JWK error propagation (fail-closed for the PasswordFPC fee path)", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    vi.spyOn(console, "error").mockImplementation(() => {})
    vi.spyOn(console, "log").mockImplementation(() => {})
  })

  it("addJWK propagates the on-chain failure instead of swallowing it", async () => {
    const server = makeServer(() => Promise.reject(new Error("simulation reverted: invalid password")))
    await expect(server.addJWK(123n)).rejects.toThrow("invalid password")
  })

  it("removeJWK propagates the on-chain failure instead of swallowing it", async () => {
    const server = makeServer(() => Promise.reject(new Error("nullifier conflict")))
    await expect(server.removeJWK(123n)).rejects.toThrow("nullifier conflict")
  })

  it("addJWK resolves normally when the send succeeds", async () => {
    const server = makeServer(() => Promise.resolve({ txHash: "0xok" }))
    await expect(server.addJWK(123n)).resolves.toBeUndefined()
  })
})
