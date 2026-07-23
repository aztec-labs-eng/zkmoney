// makeRegistryAddressUpdate — the own account comes from the shared helper (which
// sources the factory from the address registry on mainnet), NOT from the raw
// manifest tuple: a mainnet-shaped manifest with no accountFactory must still
// produce a working update.
import { describe, expect, it, vi } from "vitest"
import type { Address } from "viem"

vi.mock("../../src/config", () => ({ NETWORK: "sandbox" }))
vi.mock("../../src/platform/oxide/oxideL2AddressUpdate", () => ({
  runOxideL2AddressUpdate: vi.fn(),
}))
vi.mock("../../src/platform/passkey/PasskeyAPIMobile", () => ({ PasskeyAPIMobile: class {} }))
vi.mock("../../src/platform/oxide/oxideR1UserOpSigner", () => ({
  makeOxideR1UserOpSigner: () => async () => "0xsig",
}))
vi.mock("../../src/platform/oxide/ownRegistryRecord", () => ({
  resolveOwnOxideAccount: vi.fn(),
}))
vi.mock("../../src/platform/oxide/oxideRegistrationDeps", () => ({
  createOxideL1Reader: vi.fn(),
}))
vi.mock("../../src/platform/accountService/AccountServiceClient", () => ({
  AccountServiceClient: class {},
}))
vi.mock("../../src/platform/accountService/AccountServiceAttestClient", () => ({
  AccountServiceAttestClient: class {},
}))
vi.mock("../../src/platform/appAttest/AppAttestStorage", () => ({
  AppAttestStorage: {
    get: () => ({ getAccountKeyId: async () => null, saveAccountKeyId: async () => undefined }),
  },
}))

import { makeRegistryAddressUpdate } from "../../src/migration/registryAddressUpdate"

const OWN_ACCOUNT = ("0x" + "42".repeat(20)) as Address
const REGISTRY = "0x" + "10".repeat(20)
const ENTRY_POINT = "0x" + "11".repeat(20)
const L2 = "0x" + "22".repeat(32)

// prod.json-shaped (schema v2): shared block WITHOUT accountFactory (mainnet omits it).
const CURRENT = {
  timestamp: "2026-07-23T00:00:00Z",
  portal: "0x" + "33".repeat(20),
  l2Token: "0x" + "44".repeat(32),
  enclaveUrl: "https://enclave.test",
  rollupVersion: "7",
}
const MANIFEST = {
  schemaVersion: "2",
  shared: { token: "0x" + "55".repeat(20), registry: REGISTRY, entryPoint: ENTRY_POINT },
  versions: { v5: { current: CURRENT } },
}

function make(overrides: Partial<Parameters<typeof makeRegistryAddressUpdate>[0]> = {}) {
  const resolveOwnAccount = vi.fn(async () => OWN_ACCOUNT)
  const runUpdate = vi.fn(async () => undefined)
  const update = makeRegistryAddressUpdate({
    manifestUrl: "https://manifest.test/prod.json",
    manifestVersion: "v5",
    accountServiceUrl: "https://account.test",
    accountServiceTestMode: false,
    isTestAccount: false,
    l1RpcUrl: "https://l1.test",
    chain: undefined,
    l2Address: L2,
    getSecretKey: async () => ({ toString: () => "0xabcd" }),
    fetchManifest: async () => MANIFEST,
    getWebAuthnData: async () => ({ credentialId: "cred", pubkey: "0x04" }) as never,
    makeL1Reader: () => ({ getAuthKeys: vi.fn() }) as never,
    resolveOwnAccount: resolveOwnAccount as never,
    runUpdate: runUpdate as never,
    ...overrides,
  })
  return { update, resolveOwnAccount, runUpdate }
}

describe("makeRegistryAddressUpdate", () => {
  it("works against a mainnet-shaped manifest with no accountFactory", async () => {
    const { update, resolveOwnAccount, runUpdate } = make()
    await update()
    expect(resolveOwnAccount).toHaveBeenCalledTimes(1)
    const args = runUpdate.mock.calls[0]?.[0] as unknown as Record<string, unknown>
    expect(args.oxideAccount).toBe(OWN_ACCOUNT)
    expect(args.registry).toBe(REGISTRY)
    expect(args.entryPoint).toBe(ENTRY_POINT)
    expect(args.rollupVersion).toBe(7n)
    expect(args.l2Address).toBe(L2)
  })

  it("still fails loud when the manifest lacks registry/entryPoint", async () => {
    const { update } = make({
      fetchManifest: async () => ({
        schemaVersion: "2",
        shared: { token: "0x" + "55".repeat(20) },
        versions: { v5: { current: CURRENT } },
      }),
    })
    await expect(update()).rejects.toThrow("registry/entryPoint")
  })
})
