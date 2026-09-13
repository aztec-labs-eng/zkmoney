// @vitest-environment node
/**
 * The hand-off in two steps. `resolveHandoff`: which anchor names the account over two candidates,
 * how the address hint narrows without ever deciding, and that resolving writes nothing.
 * `adoptHandoff`: the order of the writes, and what a failure between them leaves behind.
 */
import { Fr } from "@aztec/aztec.js/fields"
import type { RecoverPasskeyResult } from "@obsidion/sdk"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { AnchorTier, CandidateProbe } from "@obsidion/front-core"

const h = vi.hoisted(() => ({
  adoptKnownPasskey: vi.fn(),
  beginRecovery: vi.fn(),
  recoverFromHandoffMaterial: vi.fn(),
  recoverFromCache: vi.fn(),
  awaitHandoffMaterial: vi.fn(),
  commitSecret: vi.fn(),
  recordRecoveryMetadata: vi.fn(),
  addWebauthnAccount: vi.fn(),
  readAlphaKeyStatus: vi.fn(),
  tiers: [] as AnchorTier[],
}))

vi.mock("../src/platform/auth/useAuthenticator", () => ({
  getAuthService: () => ({
    rpId: "localhost",
    adoptKnownPasskey: h.adoptKnownPasskey,
    beginRecovery: h.beginRecovery,
    recoverFromHandoffMaterial: h.recoverFromHandoffMaterial,
    recoverFromCache: h.recoverFromCache,
    commitSecret: h.commitSecret,
    recordRecoveryMetadata: h.recordRecoveryMetadata,
  }),
}))
vi.mock("../src/platform/storage/handoffMaterial", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/platform/storage/handoffMaterial")>()),
  awaitHandoffMaterial: h.awaitHandoffMaterial,
}))
vi.mock("../src/features/onboarding/recoveryProbes", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/features/onboarding/recoveryProbes")>()),
  anchorTiers: async () => h.tiers,
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  AccountStorage: { get: () => ({ addWebauthnAccount: h.addWebauthnAccount }) },
}))

const { adoptHandoff, resolveHandoff, HANDOFF_POLICY_VERSION } = await import(
  "../src/features/onboarding/oxideOnboarding"
)

const first = Fr.random()
const second = Fr.random()
const FIRST_ADDR = `0x${"11".repeat(32)}`
const SECOND_ADDR = `0x${"2a".repeat(32)}`
const ADDRESS = { [first.toString()]: FIRST_ADDR, [second.toString()]: SECOND_ADDR }
const wallet = {
  deriveAccountAddress: async (msk: Fr) => ({ toString: () => ADDRESS[msk.toString()]! }),
} as never
const config = {} as never
const gate = async () => undefined
const hints = { credentialId: "cred", pubkeyHex: "ab" }
const current = (expectedL2Address: string) => ({
  ...hints,
  expectedL2Address,
  policyVersion: HANDOFF_POLICY_VERSION,
})

function recovered(partial: Partial<RecoverPasskeyResult> = {}): RecoverPasskeyResult {
  return {
    authProvider: { getPubkeys: async () => [Buffer.alloc(32, 1), Buffer.alloc(32, 2)] } as never,
    credentialId: "cred",
    pubkey: "ab",
    candidates: { first, second },
    preferredSlot: "first",
    hasPersistedSlot: false,
    candidateSource: "webauthn",
    ...partial,
  } as RecoverPasskeyResult
}

/** A probe that anchors the listed addresses and answers absent for the rest. */
const anchoring =
  (...addresses: string[]): CandidateProbe =>
  async (_msk, address) =>
    addresses.includes(address) ? "anchored" : "absent"
const absent: CandidateProbe = async () => "absent"
const tier = (name: string, probe: CandidateProbe): AnchorTier => ({ name, probes: [probe] })

beforeEach(() => {
  vi.clearAllMocks()
  h.adoptKnownPasskey.mockResolvedValue(recovered())
  h.awaitHandoffMaterial.mockResolvedValue(null)
  h.recoverFromCache.mockResolvedValue(undefined)
  h.tiers = []
})

describe("resolveHandoff", () => {
  it("a hand-off before the deposit registered the name resolves through the campaign's record", async () => {
    const registry = vi.fn(absent)
    const campaign = vi.fn(anchoring(SECOND_ADDR))
    h.tiers = [tier("registry", registry), tier("campaign", campaign)]
    const resolved = await resolveHandoff(wallet, config, hints, gate)
    expect(resolved.msk.toString()).toBe(second.toString())
    expect(resolved.slot).toBe("second")
    expect(registry).toHaveBeenCalledTimes(2)
    expect(h.adoptKnownPasskey).toHaveBeenCalledWith(hints)
    // Resolving decides only: nothing is committed or recorded until adoption.
    expect(h.commitSecret).not.toHaveBeenCalled()
    expect(h.recordRecoveryMetadata).not.toHaveBeenCalled()
  })

  it("the Registry record wins over the campaign's answer", async () => {
    const campaign = vi.fn(anchoring(FIRST_ADDR, SECOND_ADDR))
    h.tiers = [tier("registry", anchoring(FIRST_ADDR)), tier("campaign", campaign)]
    const resolved = await resolveHandoff(wallet, config, hints, gate)
    expect(resolved.slot).toBe("first")
    expect(campaign).not.toHaveBeenCalled()
  })

  it("an address hint under the current policy probes only the candidate it names", async () => {
    const registry = vi.fn(anchoring(SECOND_ADDR))
    h.tiers = [tier("registry", registry)]
    // Hex digits are compared case-insensitively; the `0x` prefix is part of the contract.
    const resolved = await resolveHandoff(wallet, config, current(`0x${"2A".repeat(32)}`), gate)
    expect(resolved.slot).toBe("second")
    expect(registry).toHaveBeenCalledTimes(1)
    expect(registry.mock.calls[0]![1]).toBe(SECOND_ADDR)
  })

  it("a hint naming the sibling costs one more pass over both candidates, not the account", async () => {
    const registry = vi.fn(anchoring(FIRST_ADDR))
    h.tiers = [tier("registry", registry)]
    const resolved = await resolveHandoff(wallet, config, current(SECOND_ADDR), gate)
    expect(resolved.slot).toBe("first")
    // One narrowed probe of the sibling, then both candidates.
    expect(registry).toHaveBeenCalledTimes(3)
  })

  it("a hint under an unknown policy version, matching neither candidate, or malformed is ignored", async () => {
    const registry = vi.fn(anchoring(FIRST_ADDR))
    h.tiers = [tier("registry", registry)]
    await resolveHandoff(wallet, config, { ...hints, expectedL2Address: SECOND_ADDR }, gate)
    await resolveHandoff(wallet, config, current(`0x${"33".repeat(32)}`), gate)
    await resolveHandoff(wallet, config, current("2a".repeat(32)), gate)
    await resolveHandoff(wallet, config, current(`0X${"2a".repeat(32)}`), gate)
    expect(registry).toHaveBeenCalledTimes(8)
  })

  it("this browser's own record for the passkey beats the hint and asks no anchor", async () => {
    h.adoptKnownPasskey.mockResolvedValue(recovered({ expectedAddress: FIRST_ADDR }))
    const registry = vi.fn(anchoring(SECOND_ADDR))
    h.tiers = [tier("registry", registry)]
    const resolved = await resolveHandoff(wallet, config, current(SECOND_ADDR), gate)
    expect(resolved.slot).toBe("first")
    expect(registry).not.toHaveBeenCalled()
  })

  it("no anchor is a refusal with nothing written", async () => {
    h.tiers = [tier("registry", absent), tier("campaign", absent)]
    await expect(resolveHandoff(wallet, config, hints, gate)).rejects.toMatchObject({
      name: "NoWalletForPasskeyError",
    })
    expect(h.commitSecret).not.toHaveBeenCalled()
    expect(h.recordRecoveryMetadata).not.toHaveBeenCalled()
  })

  it("an anchor that cannot answer aborts instead of refusing", async () => {
    h.tiers = [
      tier("registry", absent),
      tier("campaign", async () => {
        throw new Error("campaign down")
      }),
    ]
    await expect(resolveHandoff(wallet, config, hints, gate)).rejects.toThrow(/campaign down/)
  })

  it("bridge material for the hinted credential is adopted with no ceremony", async () => {
    const material = {
      v: 1,
      derivedAt: 1,
      rpId: "localhost",
      credentialId: "cred",
      pubkeyHex: "0xab",
      candidates: {},
    }
    h.awaitHandoffMaterial.mockResolvedValue(material)
    h.recoverFromHandoffMaterial.mockResolvedValue(recovered())
    h.tiers = [tier("registry", anchoring(SECOND_ADDR))]
    const resolved = await resolveHandoff(wallet, config, hints, gate)
    expect(resolved.slot).toBe("second")
    expect(h.awaitHandoffMaterial).toHaveBeenCalledWith("cred", "localhost", 2_000)
    expect(h.recoverFromHandoffMaterial).toHaveBeenCalledWith(material)
    expect(h.adoptKnownPasskey).not.toHaveBeenCalled()
    expect(h.beginRecovery).not.toHaveBeenCalled()
  })

  it("material no anchor names is spent once, then the ceremony decides", async () => {
    h.awaitHandoffMaterial.mockResolvedValue({ credentialId: "cred" })
    h.recoverFromHandoffMaterial.mockResolvedValue(recovered())
    let probes = 0
    h.tiers = [
      tier("registry", async (_msk, address) =>
        ++probes > 2 && address === FIRST_ADDR ? "anchored" : "absent",
      ),
    ]
    const resolved = await resolveHandoff(wallet, config, hints, gate)
    expect(resolved.slot).toBe("first")
    expect(h.awaitHandoffMaterial).toHaveBeenCalledTimes(1)
    expect(h.adoptKnownPasskey).toHaveBeenCalledTimes(1)
    expect(h.adoptKnownPasskey).toHaveBeenCalledWith(hints)
  })

  it("a discoverable hand-off falls back to a discoverable ceremony, not a pinned one", async () => {
    h.awaitHandoffMaterial.mockResolvedValue({ credentialId: "cred" })
    h.recoverFromHandoffMaterial.mockResolvedValue(recovered())
    h.beginRecovery.mockResolvedValue(recovered())
    let probes = 0
    h.tiers = [
      tier("registry", async (_msk, address) =>
        ++probes > 2 && address === FIRST_ADDR ? "anchored" : "absent",
      ),
    ]
    const resolved = await resolveHandoff(wallet, config, { ...hints, discover: true }, gate)
    expect(resolved.slot).toBe("first")
    // The fallback carries `discover` through, so it asks openly instead of pinning the credential.
    expect(h.beginRecovery).toHaveBeenCalledWith({ discover: true })
    expect(h.adoptKnownPasskey).not.toHaveBeenCalled()
  })

  it("material that does not derive this browser's own record is spent, then the ceremony decides", async () => {
    h.awaitHandoffMaterial.mockResolvedValue({ credentialId: "cred" })
    // The campaign evaluated one slot; this browser recorded the account under the other.
    h.recoverFromHandoffMaterial.mockResolvedValue(
      recovered({ candidates: { first }, expectedAddress: SECOND_ADDR }),
    )
    h.adoptKnownPasskey.mockResolvedValue(recovered({ expectedAddress: SECOND_ADDR }))
    const registry = vi.fn(absent)
    h.tiers = [tier("registry", registry)]
    const resolved = await resolveHandoff(wallet, config, hints, gate)
    expect(resolved.slot).toBe("second")
    expect(h.adoptKnownPasskey).toHaveBeenCalledTimes(1)
    expect(registry).not.toHaveBeenCalled()
  })

  it("the session's own key serves a hand-off for the same passkey with no ceremony", async () => {
    h.recoverFromCache.mockResolvedValue(recovered())
    h.tiers = [tier("registry", anchoring(FIRST_ADDR))]
    const resolved = await resolveHandoff(wallet, config, hints, gate)
    expect(resolved.slot).toBe("first")
    expect(h.adoptKnownPasskey).not.toHaveBeenCalled()
  })

  it("a held key for another passkey does not answer a hand-off naming a different one", async () => {
    h.recoverFromCache.mockResolvedValue(recovered({ credentialId: "someone-else" }))
    h.tiers = [tier("registry", anchoring(FIRST_ADDR))]
    await resolveHandoff(wallet, config, hints, gate)
    expect(h.adoptKnownPasskey).toHaveBeenCalledTimes(1)
  })

  it("without a public key the credential is recovered instead of adopted", async () => {
    h.beginRecovery.mockResolvedValue(recovered())
    h.tiers = [tier("registry", anchoring(FIRST_ADDR))]
    await resolveHandoff(wallet, config, { credentialId: "cred" }, gate)
    expect(h.beginRecovery).toHaveBeenCalledWith({ credentialId: "cred" })
    expect(h.adoptKnownPasskey).not.toHaveBeenCalled()
  })

  /** A fresh-browser recovery: the key is one of two until the account names it. */
  function unsettled() {
    const settle = vi.fn(async (pubkey?: string) => recovered({ pubkey: pubkey ?? "ab" }))
    return {
      credentialId: "cred",
      candidates: { first, second },
      preferredSlot: "first" as const,
      expectedAddress: undefined,
      candidateSource: "webauthn" as const,
      authenticatorType: "platform" as const,
      pubkeyCandidates: ["ab", "cd"],
      settle,
    }
  }
  const reading = { ...(wallet as object), readAlphaKeyStatus: h.readAlphaKeyStatus } as never

  it("a fresh browser's recovery is settled from the account before it is returned", async () => {
    const begun = unsettled()
    h.beginRecovery.mockResolvedValue(begun)
    h.readAlphaKeyStatus.mockResolvedValue({ initialized: true, enabled: ["cd"] })
    h.tiers = [tier("registry", anchoring(SECOND_ADDR))]
    const resolved = await resolveHandoff(reading, config, { credentialId: "cred" }, gate)
    expect(h.readAlphaKeyStatus).toHaveBeenCalledWith(second, ["ab", "cd"])
    expect(begun.settle).toHaveBeenCalledWith("cd")
    expect(resolved.recovered.pubkey).toBe("cd")
    expect(resolved.slot).toBe("second")
  })

  it("spent material, then a fallback recovery on a fresh browser, is settled the same way", async () => {
    h.awaitHandoffMaterial.mockResolvedValue({ credentialId: "cred" })
    h.recoverFromHandoffMaterial.mockResolvedValue(recovered())
    const begun = unsettled()
    h.beginRecovery.mockResolvedValue(begun)
    h.readAlphaKeyStatus.mockResolvedValue({ initialized: true, enabled: ["ab"] })
    let probes = 0
    h.tiers = [
      tier("registry", async (_msk, address) =>
        ++probes > 2 && address === FIRST_ADDR ? "anchored" : "absent",
      ),
    ]
    const resolved = await resolveHandoff(reading, config, { credentialId: "cred" }, gate)
    expect(h.beginRecovery).toHaveBeenCalledTimes(1)
    expect(begun.settle).toHaveBeenCalledWith("ab")
    expect(resolved.recovered.pubkey).toBe("ab")
  })

  it("a hint, material or the session's key settles nothing and reads nothing", async () => {
    h.recoverFromCache.mockResolvedValue(recovered())
    h.tiers = [tier("registry", anchoring(FIRST_ADDR))]
    await resolveHandoff(reading, config, hints, gate)
    h.recoverFromCache.mockResolvedValue(undefined)
    await resolveHandoff(reading, config, hints, gate)
    expect(h.adoptKnownPasskey).toHaveBeenCalledTimes(1)
    expect(h.readAlphaKeyStatus).not.toHaveBeenCalled()
  })
})

describe("adoptHandoff", () => {
  const account = {
    getAddress: () => ({ toString: () => SECOND_ADDR }),
    getCompleteAddress: () => ({ toString: () => `${SECOND_ADDR}:complete` }),
  }
  const building = { ...(wallet as object), createObsidionAccount: async () => account } as never
  const resolved = () => ({ recovered: recovered(), msk: second, slot: "second" as const })

  it("builds the account and its record, runs the caller's step, then commits and persists", async () => {
    const order: string[] = []
    h.recordRecoveryMetadata.mockImplementation(async () => void order.push("record"))
    h.commitSecret.mockImplementation(async () => void order.push("commit"))
    h.addWebauthnAccount.mockImplementation(async () => void order.push("persist"))
    const keys = await adoptHandoff(building, resolved(), async () => void order.push("before"))
    expect(order).toEqual(["record", "before", "commit", "persist"])
    expect(h.recordRecoveryMetadata).toHaveBeenCalledWith(
      expect.objectContaining({ l2Address: SECOND_ADDR, prfSlot: "second", isMskRoot: true }),
      undefined,
    )
    expect(h.addWebauthnAccount).toHaveBeenCalledWith(
      "Account 1",
      `${SECOND_ADDR}:complete`,
      expect.objectContaining({ credentialId: "cred", pubkey: "ab" }),
    )
    expect(keys.secretKey).toBe(second)
  })

  it("a step that fails before the commit leaves the session and the account record untouched", async () => {
    await expect(
      adoptHandoff(building, resolved(), async () => {
        throw new Error("hand-off cancelled")
      }),
    ).rejects.toThrow(/cancelled/)
    // The breadcrumb may exist: a later unlock only verifies against it.
    expect(h.commitSecret).not.toHaveBeenCalled()
    expect(h.addWebauthnAccount).not.toHaveBeenCalled()
  })

  it("a failed commit persists no account record", async () => {
    h.commitSecret.mockRejectedValueOnce(new Error("storage"))
    await expect(adoptHandoff(building, resolved())).rejects.toThrow(/storage/)
    expect(h.addWebauthnAccount).not.toHaveBeenCalled()
  })
})
