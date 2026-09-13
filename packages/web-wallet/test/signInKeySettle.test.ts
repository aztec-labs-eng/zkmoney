// @vitest-environment node
/**
 * A fresh-browser sign-in settles the passkey's public key after the anchors name the master key:
 * from the account's own answer when it is set up and names exactly one candidate, otherwise from
 * the passkey again, behind the gate. Every doubt falls back; a cancelled attempt stops at the
 * steps this adds; nothing is written before the key is settled.
 */
import { Fr } from "@aztec/aztec.js/fields"
import type { RecoverPasskeyResult } from "@obsidion/sdk"
import type { AnchorTier, CandidateProbe } from "@obsidion/front-core"
import { PhoneUnreachableError } from "@obsidion/passkey-web"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  beginRecovery: vi.fn(),
  adoptKnownPasskey: vi.fn(),
  recoverFromCache: vi.fn(),
  commitSecret: vi.fn(async () => true),
  recordRecoveryMetadata: vi.fn(),
  addWebauthnAccount: vi.fn(),
  readNameOf: vi.fn(),
  readAlphaKeyStatus: vi.fn(),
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
const wallet = {
  deriveAccountAddress: async (candidate: Fr) => ({
    toString: () => (candidate.toString() === msk.toString() ? ADDR : "0xother"),
  }),
  createObsidionAccount,
  readAlphaKeyStatus: h.readAlphaKeyStatus,
} as never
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
  const settle = vi.fn(async (pubkey?: string) => settled(pubkey ?? REAL))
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

const enter = (gate: ReturnType<typeof gateFor>["gate"]) =>
  enterWithPasskey(wallet, config, undefined, { gate, tiers: registry, chooser: true })

const expectNothingAdopted = () => {
  expect(createObsidionAccount).not.toHaveBeenCalled()
  expect(h.recordRecoveryMetadata).not.toHaveBeenCalled()
  expect(h.commitSecret).not.toHaveBeenCalled()
  expect(h.addWebauthnAccount).not.toHaveBeenCalled()
}

beforeEach(() => {
  vi.clearAllMocks()
  h.recoverFromCache.mockResolvedValue(undefined)
  h.readNameOf.mockResolvedValue(`0x${"0".repeat(64)}`)
  h.readAlphaKeyStatus.mockResolvedValue({ initialized: true, enabled: [REAL] })
})
afterEach(() => {
  vi.useRealTimers()
})

describe("enterWithPasskey settles the key from the account", () => {
  it("a set-up account naming one key: one gate, one prompt, adopted with that key", async () => {
    const begun = unsettled()
    h.beginRecovery.mockResolvedValue(begun)
    const { gate } = gateFor()
    const result = await enter(gate)
    expect(result).toMatchObject({ entered: false, reason: "unclaimed" })
    expect(gate).toHaveBeenCalledTimes(1)
    expect(h.readAlphaKeyStatus).toHaveBeenCalledWith(msk, [REAL, WRONG])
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

  it.each([
    ["not set up", { initialized: false, enabled: [] }],
    ["set up with neither key", { initialized: true, enabled: [] }],
    ["set up with both keys", { initialized: true, enabled: [REAL, WRONG] }],
    ["naming a key while not set up", { initialized: false, enabled: [REAL] }],
  ])("%s: the passkey is asked again behind the gate", async (_, status) => {
    const begun = unsettled()
    h.beginRecovery.mockResolvedValue(begun)
    h.readAlphaKeyStatus.mockResolvedValue(status)
    const { gate, controller } = gateFor()
    await enter(gate)
    expect(gate).toHaveBeenCalledTimes(2)
    expect(gate).toHaveBeenLastCalledWith({ again: controller.signal })
    expect(begun.settle).toHaveBeenCalledWith(undefined, controller.signal)
    expect(h.commitSecret).toHaveBeenCalledTimes(1)
  })

  it("a read that fails falls back and the sign-in still completes", async () => {
    const begun = unsettled()
    h.beginRecovery.mockResolvedValue(begun)
    h.readAlphaKeyStatus.mockRejectedValue(new Error("pxe down"))
    const { gate, controller } = gateFor()
    const result = await enter(gate)
    expect(result).toMatchObject({ entered: false, reason: "unclaimed" })
    expect(gate).toHaveBeenCalledTimes(2)
    expect(begun.settle).toHaveBeenCalledWith(undefined, controller.signal)
  })

  it("a read that outruns its budget falls back, and its late answer changes nothing", async () => {
    vi.useFakeTimers()
    const begun = unsettled()
    h.beginRecovery.mockResolvedValue(begun)
    let answer!: (status: unknown) => void
    h.readAlphaKeyStatus.mockImplementation(() => new Promise((resolve) => (answer = resolve)))
    const { gate, controller } = gateFor()
    const entering = enter(gate)
    await vi.advanceTimersByTimeAsync(10_000)
    const result = await entering
    expect(result).toMatchObject({ entered: false, reason: "unclaimed" })
    expect(gate).toHaveBeenCalledTimes(2)
    expect(begun.settle).toHaveBeenCalledTimes(1)
    expect(begun.settle).toHaveBeenCalledWith(undefined, controller.signal)
    answer({ initialized: true, enabled: [REAL] })
    await vi.advanceTimersByTimeAsync(0)
    expect(begun.settle).toHaveBeenCalledTimes(1)
    expect(gate).toHaveBeenCalledTimes(2)
  })

  it("a passkey no anchor names costs one prompt: no read, no second gate, no settle", async () => {
    const begun = unsettled()
    h.beginRecovery.mockResolvedValue(begun)
    const { gate } = gateFor()
    const result = await enterWithPasskey(wallet, config, undefined, {
      gate,
      tiers: [],
      chooser: true,
    })
    expect(result).toEqual({ entered: false, reason: "unknown" })
    expect(gate).toHaveBeenCalledTimes(1)
    expect(h.readAlphaKeyStatus).not.toHaveBeenCalled()
    expect(begun.settle).not.toHaveBeenCalled()
    expectNothingAdopted()
  })
})

describe("a cancelled attempt stops at the new steps", () => {
  it("cancelled during the read, which then names the key: nothing settles", async () => {
    const begun = unsettled()
    h.beginRecovery.mockResolvedValue(begun)
    const { gate, controller } = gateFor()
    h.readAlphaKeyStatus.mockImplementation(async () => {
      controller.abort()
      return { initialized: true, enabled: [REAL] }
    })
    await expect(enter(gate)).rejects.toSatisfy(isGateCancelled)
    expect(begun.settle).not.toHaveBeenCalled()
    expect(gate).toHaveBeenCalledTimes(1)
    expectNothingAdopted()
  })

  it("cancelled during the read, which then falls back: no gate opens", async () => {
    const begun = unsettled()
    h.beginRecovery.mockResolvedValue(begun)
    const { gate, controller } = gateFor()
    h.readAlphaKeyStatus.mockImplementation(async () => {
      controller.abort()
      return { initialized: false, enabled: [] }
    })
    await expect(enter(gate)).rejects.toSatisfy(isGateCancelled)
    expect(gate).toHaveBeenCalledTimes(1)
    expect(begun.settle).not.toHaveBeenCalled()
    expectNothingAdopted()
  })

  it("already cancelled when the settle starts: the account is never asked", async () => {
    const begun = unsettled()
    h.beginRecovery.mockResolvedValue(begun)
    const { gate, controller } = gateFor()
    h.beginRecovery.mockImplementation(async () => {
      controller.abort()
      return begun
    })
    await expect(enter(gate)).rejects.toSatisfy(isGateCancelled)
    expect(h.readAlphaKeyStatus).not.toHaveBeenCalled()
    expect(begun.settle).not.toHaveBeenCalled()
    expectNothingAdopted()
  })

  it("a retry after a cancel completes while the old attempt's read is still pending", async () => {
    const stale = unsettled()
    const fresh = unsettled()
    h.beginRecovery.mockResolvedValueOnce(stale).mockResolvedValueOnce(fresh)
    let answerStale!: (status: unknown) => void
    h.readAlphaKeyStatus
      .mockImplementationOnce(() => new Promise((resolve) => (answerStale = resolve)))
      .mockResolvedValueOnce({ initialized: true, enabled: [REAL] })
    const first = gateFor()
    const firstEntering = enter(first.gate)
    await new Promise((resolve) => setTimeout(resolve, 0))
    first.controller.abort()

    const second = gateFor()
    await expect(enter(second.gate)).resolves.toMatchObject({ entered: false, reason: "unclaimed" })
    expect(fresh.settle).toHaveBeenCalledWith(REAL)
    expect(second.gate).toHaveBeenCalledTimes(1)

    answerStale({ initialized: true, enabled: [REAL] })
    await expect(firstEntering).rejects.toSatisfy(isGateCancelled)
    expect(stale.settle).not.toHaveBeenCalled()
    expect(h.commitSecret).toHaveBeenCalledTimes(1)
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
    expect(h.readAlphaKeyStatus).not.toHaveBeenCalled()
    expectNothingAdopted()
  })

  it("cancelled during a read that never answers: the cancel lands at once", async () => {
    const begun = unsettled()
    h.beginRecovery.mockResolvedValue(begun)
    h.readAlphaKeyStatus.mockImplementation(() => new Promise(() => {}))
    const { gate, controller } = gateFor()
    const entering = enter(gate)
    await new Promise((resolve) => setTimeout(resolve, 0))
    controller.abort()
    await expect(entering).rejects.toSatisfy(isGateCancelled)
    expect(gate).toHaveBeenCalledTimes(1)
    expect(begun.settle).not.toHaveBeenCalled()
    expectNothingAdopted()
  })

  it("the tap resolves but the cancel lands first: no second prompt", async () => {
    const begun = unsettled()
    h.beginRecovery.mockResolvedValue(begun)
    h.readAlphaKeyStatus.mockResolvedValue({ initialized: false, enabled: [] })
    const { gate, controller } = gateFor(async () => controller.abort())
    await expect(enter(gate)).rejects.toSatisfy(isGateCancelled)
    expect(begun.settle).not.toHaveBeenCalled()
    expectNothingAdopted()
  })

  it("a cancel during the second prompt ends it, and reads as the cancel", async () => {
    const begun = unsettled()
    h.beginRecovery.mockResolvedValue(begun)
    h.readAlphaKeyStatus.mockResolvedValue({ initialized: false, enabled: [] })
    const { gate, controller } = gateFor()
    begun.settle.mockImplementation(async () => {
      controller.abort()
      throw new DOMException("The operation was aborted.", "AbortError")
    })
    await expect(enter(gate)).rejects.toSatisfy(isGateCancelled)
    expect(begun.settle).toHaveBeenCalledWith(undefined, controller.signal)
    expectNothingAdopted()
  })

  it("the second prompt answered after a cancel: nothing adopted", async () => {
    const begun = unsettled()
    h.beginRecovery.mockResolvedValue(begun)
    h.readAlphaKeyStatus.mockResolvedValue({ initialized: false, enabled: [] })
    const { gate, controller } = gateFor()
    begun.settle.mockImplementation(async () => {
      controller.abort()
      return settled(REAL)
    })
    await expect(enter(gate)).rejects.toSatisfy(isGateCancelled)
    expect(begun.settle).toHaveBeenCalledTimes(1)
    expectNothingAdopted()
  })

  it("the gate cancelled at the tap: the cancel propagates, nothing written", async () => {
    const begun = unsettled()
    h.beginRecovery.mockResolvedValue(begun)
    h.readAlphaKeyStatus.mockResolvedValue({ initialized: false, enabled: [] })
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
    h.readAlphaKeyStatus.mockResolvedValue({ initialized: false, enabled: [] })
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
    h.readAlphaKeyStatus.mockResolvedValue({ initialized: false, enabled: [] })
    const { gate } = gateFor()
    await expect(enter(gate)).rejects.toMatchObject({ name: "NotAllowedError" })
    expectNothingAdopted()
  })
})

describe("reusePasskeyAccount settles after the address match", () => {
  it("adopts with the key the account names", async () => {
    const begun = unsettled()
    h.beginRecovery.mockResolvedValue(begun)
    const { gate } = gateFor()
    const keys = await reusePasskeyAccount(wallet, ADDR, undefined, gate)
    expect(begun.settle).toHaveBeenCalledWith(REAL)
    expect(keys.pubkeyHex).toBe(`0x${REAL}`)
    expect(h.commitSecret).toHaveBeenCalledTimes(1)
  })

  it("a passkey deriving another address settles nothing", async () => {
    const begun = unsettled()
    h.beginRecovery.mockResolvedValue(begun)
    const { gate } = gateFor()
    await expect(
      reusePasskeyAccount(wallet, "0xelsewhere", undefined, gate),
    ).rejects.toBeInstanceOf(PasskeyMismatchError)
    expect(h.readAlphaKeyStatus).not.toHaveBeenCalled()
    expect(begun.settle).not.toHaveBeenCalled()
    expectNothingAdopted()
  })
})
