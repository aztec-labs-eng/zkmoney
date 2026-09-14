// @vitest-environment node
/**
 * A fresh-browser sign-in settles the passkey's public key before the anchors name the master key:
 * from a key the caller names, otherwise from the passkey again, behind the gate. The address is
 * derived under the settled key, so a wrong key derives no anchored address. A cancelled attempt
 * stops before the adoption; nothing is written before the key is settled and the anchor named.
 */
import { Fr } from "@aztec/aztec.js/fields"
import type { RecoverPasskeyResult } from "@obsidion/sdk"
import type { AnchorTier, CandidateProbe } from "@obsidion/front-core"
import { PhoneUnreachableError } from "@obsidion/passkey-web"
import { beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  beginRecovery: vi.fn(),
  adoptKnownPasskey: vi.fn(),
  recoverFromCache: vi.fn(),
  commitSecret: vi.fn(async () => true),
  recordRecoveryMetadata: vi.fn(),
  addWebauthnAccount: vi.fn(),
  readNameOf: vi.fn(),
}))

vi.mock("../src/platform/auth/useAuthenticator", () => ({
  getAuthService: () => ({
    rpId: "localhost",
    beginRecovery: h.beginRecovery,
    adoptKnownPasskey: h.adoptKnownPasskey,
    recoverFromCache: h.recoverFromCache,
    commitSecret: h.commitSecret,
    recordRecoveryMetadata: h.recordRecoveryMetadata,
  }),
}))
vi.mock("../src/config/oxideTuple", () => ({
  getOxideTuple: async () => ({
    accountFactory: `0x${"11".repeat(20)}`,
    registry: `0x${"22".repeat(20)}`,
    ensDomain: "zkmoney.eth",
  }),
  requireTupleField: (tuple: Record<string, string>, key: string) => tuple[key],
  l1PublicClient: () => ({}),
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  AccountStorage: { get: () => ({ addWebauthnAccount: h.addWebauthnAccount }) },
  createOxideL1Reader: () => ({
    predictAccountAddress: async () => `0x${"33".repeat(20)}`,
    readNameOf: h.readNameOf,
  }),
}))

const { enterWithPasskey, reusePasskeyAccount, PasskeyMismatchError } = await import(
  "../src/features/onboarding/oxideOnboarding"
)
const { GateCancelledError, isGateCancelled } = await import(
  "../src/features/identity/ceremonyGate"
)

const msk = Fr.random()
const sibling = Fr.random()
const ADDR = `0x${"aa".repeat(32)}`
const REAL = "ab".repeat(64)
const WRONG = "cd".repeat(64)
const account = {
  getAddress: () => ({ toString: () => ADDR }),
  getCompleteAddress: () => ({ toString: () => `${ADDR}:complete` }),
}
const createObsidionAccount = vi.fn(async () => account)
/** The account address is a function of the master key AND the signing key: only the real pair derives it. */
const deriveAccountAddress = vi.fn(async (candidate: Fr, pubkeyHex: string) => ({
  toString: () =>
    candidate.toString() === msk.toString() && pubkeyHex === REAL ? ADDR : "0xother",
}))
const wallet = { deriveAccountAddress, createObsidionAccount } as never
const config = { rpId: "localhost" } as never

const anchoring: CandidateProbe = async (_msk, address) =>
  address === ADDR ? "anchored" : "absent"
const registry: AnchorTier[] = [{ name: "registry", probes: [anchoring] }]

/** A settled recovery for `pubkey`, as `settle` produces. */
function settled(pubkey: string): RecoverPasskeyResult {
  return {
    authProvider: {
      getPubkeys: async () => [
        Buffer.from(pubkey.slice(0, 64), "hex"),
        Buffer.from(pubkey.slice(64), "hex"),
      ],
    } as never,
    credentialId: "cred",
    pubkey,
    candidates: { first: msk, second: sibling },
    preferredSlot: "first",
    hasPersistedSlot: false,
    candidateSource: "webauthn",
    authenticatorType: "platform",
  }
}

/** What `beginRecovery` returns on a fresh browser: both keys, and a settle step to spy on. */
function unsettled() {
  const settle = vi.fn(async (pubkey?: string) => {
    if (pubkey !== undefined && ![REAL, WRONG].includes(pubkey)) {
      throw new Error("That key is not a candidate of this sign-in's signature")
    }
    return settled(pubkey ?? REAL)
  })
  return {
    credentialId: "cred",
    candidates: { first: msk, second: sibling },
    preferredSlot: "first" as const,
    expectedAddress: undefined,
    candidateSource: "webauthn" as const,
    authenticatorType: "platform" as const,
    pubkeyCandidates: [REAL, WRONG],
    settle,
  }
}

/** A gate that starts one attempt and answers the "again" call like the real hook. */
function gateFor(again: (signal: AbortSignal) => Promise<void> = async () => {}) {
  const controller = new AbortController()
  const gate = vi.fn(async (options?: { again?: AbortSignal }) => {
    if (options?.again) {
      if (options.again.aborted) throw new GateCancelledError()
      await again(options.again)
      return options.again
    }
    return controller.signal
  })
  return { gate, controller }
}

const enter = (gate: ReturnType<typeof gateFor>["gate"], settleKey?: string) =>
  enterWithPasskey(wallet, config, undefined, {
    gate,
    tiers: registry,
    chooser: true,
    ...(settleKey ? { settleKey } : {}),
  })

const expectNothingAdopted = () => {
  expect(createObsidionAccount).not.toHaveBeenCalled()
  expect(h.recordRecoveryMetadata).not.toHaveBeenCalled()
  expect(h.commitSecret).not.toHaveBeenCalled()
  expect(h.addWebauthnAccount).not.toHaveBeenCalled()
}

/** The signing keys the wallet was asked to derive under. */
const keysDerivedUnder = () => new Set(deriveAccountAddress.mock.calls.map(([, key]) => key))

beforeEach(() => {
  vi.clearAllMocks()
  h.recoverFromCache.mockResolvedValue(undefined)
  h.readNameOf.mockResolvedValue(`0x${"0".repeat(64)}`)
})

describe("enterWithPasskey settles the key before the anchors decide", () => {
  it("a key the caller names: one gate, one prompt, adopted with that key", async () => {
    const begun = unsettled()
    h.beginRecovery.mockResolvedValue(begun)
    const { gate } = gateFor()
    const result = await enter(gate, REAL)
    expect(result).toMatchObject({ entered: false, reason: "unclaimed" })
    expect(gate).toHaveBeenCalledTimes(1)
    expect(begun.settle).toHaveBeenCalledWith(REAL)
    expect(h.recordRecoveryMetadata).toHaveBeenCalledWith(
      expect.objectContaining({ pubkey: REAL }),
      expect.any(Function),
    )
    expect(h.commitSecret).toHaveBeenCalledWith(
      expect.objectContaining({ secretKey: msk }),
      expect.any(Function),
    )
  })

  it("no key named: the passkey is asked again behind the gate, then the anchors decide", async () => {
    const begun = unsettled()
    h.beginRecovery.mockResolvedValue(begun)
    const { gate, controller } = gateFor()
    const order: string[] = []
    begun.settle.mockImplementation(async () => {
      order.push("settle")
      return settled(REAL)
    })
    deriveAccountAddress.mockImplementationOnce(async (candidate, key) => {
      order.push("derive")
      return { toString: () => (candidate.equals(msk) && key === REAL ? ADDR : "0xother") }
    })
    const result = await enter(gate)
    expect(result).toMatchObject({ entered: false, reason: "unclaimed" })
    expect(gate).toHaveBeenCalledTimes(2)
    expect(gate).toHaveBeenLastCalledWith({ again: controller.signal })
    expect(begun.settle).toHaveBeenCalledWith(undefined, controller.signal)
    expect(order.slice(0, 2)).toEqual(["settle", "derive"])
    expect(h.commitSecret).toHaveBeenCalledTimes(1)
  })

  it("every candidate is derived under the settled key, and only the real pair anchors", async () => {
    const begun = unsettled()
    h.beginRecovery.mockResolvedValue(begun)
    const { gate } = gateFor()
    await enter(gate, REAL)
    expect(keysDerivedUnder()).toEqual(new Set([REAL]))
    const derivedFor = (candidate: Fr) =>
      deriveAccountAddress.mock.calls.filter(([c]) => c.equals(candidate))
    expect(derivedFor(msk)).toHaveLength(1)
    expect(derivedFor(sibling)).toHaveLength(1)
    expect(h.commitSecret).toHaveBeenCalledWith(
      expect.objectContaining({ secretKey: msk }),
      expect.any(Function),
    )
  })

  it("a wrong settled key derives no anchored address: unknown, nothing adopted", async () => {
    const begun = unsettled()
    h.beginRecovery.mockResolvedValue(begun)
    const { gate } = gateFor()
    const result = await enter(gate, WRONG)
    expect(result).toEqual({ entered: false, reason: "unknown" })
    expect(keysDerivedUnder()).toEqual(new Set([WRONG]))
    expect(h.readNameOf).not.toHaveBeenCalled()
    expectNothingAdopted()
  })

  it("a named key the signature does not recover to surfaces as the refusal, nothing adopted", async () => {
    const begun = unsettled()
    h.beginRecovery.mockResolvedValue(begun)
    const { gate } = gateFor()
    await expect(enter(gate, "ef".repeat(64))).rejects.toThrow(/not a candidate/)
    expect(gate).toHaveBeenCalledTimes(1)
    expect(deriveAccountAddress).not.toHaveBeenCalled()
    expectNothingAdopted()
  })

  it("a passkey no anchor names costs the second prompt and adopts nothing", async () => {
    const begun = unsettled()
    h.beginRecovery.mockResolvedValue(begun)
    const { gate } = gateFor()
    const result = await enterWithPasskey(wallet, config, undefined, {
      gate,
      tiers: [],
      chooser: true,
    })
    expect(result).toEqual({ entered: false, reason: "unknown" })
    expect(gate).toHaveBeenCalledTimes(2)
    expect(begun.settle).toHaveBeenCalledTimes(1)
    expectNothingAdopted()
  })

  it("a recovery this browser already settled asks the passkey nothing more", async () => {
    h.beginRecovery.mockResolvedValue(settled(REAL))
    const { gate } = gateFor()
    const result = await enter(gate)
    expect(result).toMatchObject({ entered: false, reason: "unclaimed" })
    expect(gate).toHaveBeenCalledTimes(1)
    expect(keysDerivedUnder()).toEqual(new Set([REAL]))
  })
})

describe("a cancelled attempt stops before the adoption", () => {
  it("already cancelled when the settle starts: the passkey is never asked again", async () => {
    const begun = unsettled()
    const { gate, controller } = gateFor()
    h.beginRecovery.mockImplementation(async () => {
      controller.abort()
      return begun
    })
    await expect(enter(gate)).rejects.toSatisfy(isGateCancelled)
    expect(gate).toHaveBeenCalledTimes(1)
    expect(begun.settle).not.toHaveBeenCalled()
    expect(deriveAccountAddress).not.toHaveBeenCalled()
    expectNothingAdopted()
  })

  it("a cancel during the first prompt ends it, and reads as the cancel", async () => {
    const { gate, controller } = gateFor()
    h.beginRecovery.mockImplementation(async (request: { signal?: AbortSignal }) => {
      expect(request.signal).toBe(controller.signal)
      controller.abort()
      throw new DOMException("The operation was aborted.", "AbortError")
    })
    await expect(enter(gate)).rejects.toSatisfy(isGateCancelled)
    expect(h.beginRecovery).toHaveBeenCalledTimes(1)
    expect(deriveAccountAddress).not.toHaveBeenCalled()
    expectNothingAdopted()
  })

  it("the tap resolves but the cancel lands first: no second prompt", async () => {
    const begun = unsettled()
    h.beginRecovery.mockResolvedValue(begun)
    const { gate, controller } = gateFor(async () => controller.abort())
    await expect(enter(gate)).rejects.toSatisfy(isGateCancelled)
    expect(begun.settle).not.toHaveBeenCalled()
    expectNothingAdopted()
  })

  it("a cancel during the second prompt ends it, and reads as the cancel", async () => {
    const begun = unsettled()
    h.beginRecovery.mockResolvedValue(begun)
    const { gate, controller } = gateFor()
    begun.settle.mockImplementation(async () => {
      controller.abort()
      throw new DOMException("The operation was aborted.", "AbortError")
    })
    await expect(enter(gate)).rejects.toSatisfy(isGateCancelled)
    expect(begun.settle).toHaveBeenCalledWith(undefined, controller.signal)
    expectNothingAdopted()
  })

  it("the second prompt answered after a cancel: nothing derived, nothing adopted", async () => {
    const begun = unsettled()
    h.beginRecovery.mockResolvedValue(begun)
    const { gate, controller } = gateFor()
    begun.settle.mockImplementation(async () => {
      controller.abort()
      return settled(REAL)
    })
    await expect(enter(gate)).rejects.toSatisfy(isGateCancelled)
    expect(begun.settle).toHaveBeenCalledTimes(1)
    expect(deriveAccountAddress).not.toHaveBeenCalled()
    expectNothingAdopted()
  })

  it("cancelled while the anchors resolve: refused before the Registry is read", async () => {
    const begun = unsettled()
    h.beginRecovery.mockResolvedValue(begun)
    const { gate, controller } = gateFor()
    const aborting: CandidateProbe = async (_msk, address) => {
      controller.abort()
      return address === ADDR ? "anchored" : "absent"
    }
    await expect(
      enterWithPasskey(wallet, config, undefined, {
        gate,
        tiers: [{ name: "registry", probes: [aborting] }],
        chooser: true,
        settleKey: REAL,
      }),
    ).rejects.toSatisfy(isGateCancelled)
    expect(h.readNameOf).not.toHaveBeenCalled()
    expectNothingAdopted()
  })

  it("cancelled during the Registry read, which then answers: nothing adopted", async () => {
    const begun = unsettled()
    h.beginRecovery.mockResolvedValue(begun)
    const { gate, controller } = gateFor()
    h.readNameOf.mockImplementation(async () => {
      controller.abort()
      return `0x${"0".repeat(64)}`
    })
    await expect(enter(gate, REAL)).rejects.toSatisfy(isGateCancelled)
    expect(h.readNameOf).toHaveBeenCalledTimes(1)
    expectNothingAdopted()
  })

  it("a retry after a cancel completes while the old attempt's Registry read is still pending", async () => {
    const stale = unsettled()
    const fresh = unsettled()
    h.beginRecovery.mockResolvedValueOnce(stale).mockResolvedValueOnce(fresh)
    let answerStale!: (nameHash: string) => void
    h.readNameOf
      .mockImplementationOnce(() => new Promise((resolve) => (answerStale = resolve)))
      .mockResolvedValueOnce(`0x${"0".repeat(64)}`)
    const first = gateFor()
    const firstEntering = enter(first.gate, REAL)
    await new Promise((resolve) => setTimeout(resolve, 0))
    first.controller.abort()

    const second = gateFor()
    await expect(enter(second.gate, REAL)).resolves.toMatchObject({
      entered: false,
      reason: "unclaimed",
    })
    expect(h.commitSecret).toHaveBeenCalledTimes(1)

    answerStale(`0x${"0".repeat(64)}`)
    await expect(firstEntering).rejects.toSatisfy(isGateCancelled)
    expect(h.commitSecret).toHaveBeenCalledTimes(1)
    expect(createObsidionAccount).toHaveBeenCalledTimes(1)
  })

  it("the gate cancelled at the tap: the cancel propagates, nothing written", async () => {
    const begun = unsettled()
    h.beginRecovery.mockResolvedValue(begun)
    const { gate } = gateFor(async () => {
      throw new GateCancelledError()
    })
    await expect(enter(gate)).rejects.toSatisfy(isGateCancelled)
    expect(begun.settle).not.toHaveBeenCalled()
    expectNothingAdopted()
  })

  it("the fallback gate refusing a browser below the floor surfaces the refusal", async () => {
    const begun = unsettled()
    h.beginRecovery.mockResolvedValue(begun)
    const { gate } = gateFor(async () => {
      throw new PhoneUnreachableError()
    })
    await expect(enter(gate)).rejects.toMatchObject({ name: "PhoneUnreachableError" })
    expect(begun.settle).not.toHaveBeenCalled()
    expectNothingAdopted()
  })

  it("a dismissed second prompt surfaces as today's dismissal, nothing written", async () => {
    const begun = unsettled()
    begun.settle.mockRejectedValue(
      new DOMException("The operation was aborted.", "NotAllowedError"),
    )
    h.beginRecovery.mockResolvedValue(begun)
    const { gate } = gateFor()
    await expect(enter(gate)).rejects.toMatchObject({ name: "NotAllowedError" })
    expect(deriveAccountAddress).not.toHaveBeenCalled()
    expectNothingAdopted()
  })
})

describe("reusePasskeyAccount settles before the address match", () => {
  it("asks the passkey again behind the gate, then adopts the candidate deriving the address", async () => {
    const begun = unsettled()
    h.beginRecovery.mockResolvedValue(begun)
    const { gate, controller } = gateFor()
    const keys = await reusePasskeyAccount(wallet, ADDR, undefined, gate)
    expect(gate).toHaveBeenCalledTimes(2)
    expect(begun.settle).toHaveBeenCalledWith(undefined, controller.signal)
    expect(keysDerivedUnder()).toEqual(new Set([REAL]))
    expect(keys.pubkeyHex).toBe(`0x${REAL}`)
    expect(h.commitSecret).toHaveBeenCalledTimes(1)
  })

  it("a passkey deriving another address is settled, then adopts nothing", async () => {
    const begun = unsettled()
    h.beginRecovery.mockResolvedValue(begun)
    const { gate } = gateFor()
    await expect(
      reusePasskeyAccount(wallet, "0xelsewhere", undefined, gate),
    ).rejects.toBeInstanceOf(PasskeyMismatchError)
    expect(begun.settle).toHaveBeenCalledTimes(1)
    expectNothingAdopted()
  })

  it("a wrong settled key never derives the expected address", async () => {
    const begun = unsettled()
    begun.settle.mockResolvedValue(settled(WRONG))
    h.beginRecovery.mockResolvedValue(begun)
    const { gate } = gateFor()
    await expect(reusePasskeyAccount(wallet, ADDR, undefined, gate)).rejects.toBeInstanceOf(
      PasskeyMismatchError,
    )
    expect(keysDerivedUnder()).toEqual(new Set([WRONG]))
    expectNothingAdopted()
  })

  it("cancelled during the address match: nothing adopted", async () => {
    const begun = unsettled()
    h.beginRecovery.mockResolvedValue(begun)
    const { gate, controller } = gateFor()
    deriveAccountAddress.mockImplementationOnce(async () => {
      controller.abort()
      return { toString: () => ADDR }
    })
    await expect(reusePasskeyAccount(wallet, ADDR, undefined, gate)).rejects.toSatisfy(
      isGateCancelled,
    )
    expectNothingAdopted()
  })
})
