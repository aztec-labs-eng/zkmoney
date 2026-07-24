// makeRegistryAddressUpdate — the own account comes from the shared helper (which
// sources the factory from the address registry on mainnet) and the tuple from the
// overlay-applying manifest loader: a mainnet-shaped tuple (no accountFactory in
// the manifest; entryPoint from the app overlay) must produce a working update.
import { describe, expect, it, vi } from "vitest"
import type { Address } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"

vi.mock("../../src/config", () => ({ NETWORK: "sandbox" }))
vi.mock("../../src/platform/oxide/loadOxideManifestTuple", () => ({
  loadOxideManifestTuple: vi.fn(),
}))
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

// Post-overlay mainnet shape: registry from the manifest, entryPoint overlaid by
// the app, NO accountFactory (the shared helper sources it from the address registry).
const TUPLE = {
  registry: REGISTRY,
  entryPoint: ENTRY_POINT,
  rollupVersion: "7",
} as OxideEnvTuple

function make(overrides: Partial<Parameters<typeof makeRegistryAddressUpdate>[0]> = {}) {
  const resolveOwnAccount = vi.fn(async () => OWN_ACCOUNT)
  const runUpdate = vi.fn(async () => undefined)
  const update = makeRegistryAddressUpdate({
    accountServiceUrl: "https://account.test",
    accountServiceTestMode: false,
    isTestAccount: false,
    l1RpcUrl: "https://l1.test",
    chain: undefined,
    l2Address: L2,
    getSecretKey: async () => ({ toString: () => "0xabcd" }),
    loadTuple: async () => TUPLE,
    getWebAuthnData: async () => ({ credentialId: "cred", pubkey: "0x04" }) as never,
    makeL1Reader: () => ({ getAuthKeys: vi.fn() }) as never,
    resolveOwnAccount: resolveOwnAccount as never,
    runUpdate: runUpdate as never,
    ...overrides,
  })
  return { update, resolveOwnAccount, runUpdate }
}

describe("makeRegistryAddressUpdate", () => {
  it("works against a mainnet-shaped tuple with no accountFactory", async () => {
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

  it("still fails loud when the tuple lacks registry/entryPoint", async () => {
    const { update } = make({
      loadTuple: async () => ({ rollupVersion: "7" }) as OxideEnvTuple,
    })
    await expect(update()).rejects.toThrow("registry/entryPoint")
  })
})
