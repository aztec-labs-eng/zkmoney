// @vitest-environment node
/**
 * A fresh-browser sign-in over the real auth service and real P-256 signatures, with only an anchor
 * that looks at the master key (as the campaign's signup record does). The key the L1 account
 * installed is the credential's own, so the sign-in takes one assertion and adopts that key; with
 * no installed key the second assertion recovers the same one.
 */
import { Fr } from "@aztec/aztec.js/fields"
import type { AnchorTier, CandidateProbe } from "@obsidion/front-core"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { WebAlphaAuthService } from "../src/platform/auth/WebAlphaAuthService"
import { FakePasskeyCeremony, MemoryStorage } from "./support/fakePasskeyCeremony"

const h = vi.hoisted(() => ({
  service: undefined as unknown,
  addWebauthnAccount: vi.fn(),
  getCode: vi.fn(),
  readAuthKeys: vi.fn(),
}))

vi.mock("../src/platform/auth/useAuthenticator", () => ({ getAuthService: () => h.service }))
vi.mock("../src/config/env", () => ({ getConfig: () => ({ rpId: "localhost" }) }))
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
    readNameOf: async () => `0x${"0".repeat(64)}`,
    getCode: h.getCode,
    readAuthKeys: h.readAuthKeys,
  }),
}))

const { enterWithPasskey } = await import("../src/features/onboarding/oxideOnboarding")
const { credentialIdToMetadata } = await import("@obsidion/front-core")

const ADDR = `0x${"aa".repeat(32)}`
const account = {
  getAddress: () => ({ toString: () => ADDR }),
  getCompleteAddress: () => ({ toString: () => `${ADDR}:complete` }),
}
const config = { rpId: "localhost" } as never

/** A gate that starts one attempt and lets the approve-again tap through. */
function gateFor() {
  const controller = new AbortController()
  const gate = vi.fn(
    async (options?: { again?: AbortSignal }) => options?.again ?? controller.signal,
  )
  return { gate, controller }
}

const serviceOver = (ceremony: FakePasskeyCeremony) =>
  new WebAlphaAuthService({
    storage: new MemoryStorage(),
    rpId: "localhost",
    ceremony,
    posture: () => "phone",
  })

/** A passkey created on one browser, and a second browser with nothing stored signing in with it. */
async function freshBrowserWithPasskey() {
  const ceremony = new FakePasskeyCeremony({ route: "local" })
  const created = await serviceOver(ceremony).createPasskey("@alice")
  h.service = serviceOver(ceremony)
  ceremony.asserts.length = 0
  const createObsidionAccount = vi.fn(async () => account)
  // Only the passkey's own master key AND its own signing key derive the account.
  const deriveAccountAddress = vi.fn(async (msk: Fr, pubkeyHex: string) => ({
    toString: () =>
      msk.equals(created.secretKey) && pubkeyHex === created.pubkey ? ADDR : `0x${"bb".repeat(32)}`,
  }))
  const wallet = { deriveAccountAddress, createObsidionAccount }
  return { ceremony, created, wallet, createObsidionAccount, deriveAccountAddress }
}

beforeEach(() => {
  vi.clearAllMocks()
  const store = new Map<string, string>()
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  })
  h.getCode.mockResolvedValue(undefined)
  h.readAuthKeys.mockResolvedValue([])
})
afterEach(() => vi.unstubAllGlobals())

describe("a sign-in anchored only by the master key adopts the credential's real key", () => {
  const masterKeyOnly = (secret: Fr): AnchorTier[] => {
    const probe: CandidateProbe = async (msk) => (msk.equals(secret) ? "anchored" : "absent")
    return [{ name: "campaign", probes: [probe] }]
  }

  it("the installed key settles the sign-in in one assertion", async () => {
    const { ceremony, created, wallet, createObsidionAccount, deriveAccountAddress } =
      await freshBrowserWithPasskey()
    h.getCode.mockResolvedValue("0x6080")
    h.readAuthKeys.mockResolvedValue([
      {
        key: { qx: `0x${created.pubkey.slice(0, 64)}`, qy: `0x${created.pubkey.slice(64)}` },
        metadata: credentialIdToMetadata(created.credentialId),
      },
    ])
    const { gate } = gateFor()
    const result = await enterWithPasskey(wallet as never, config, undefined, {
      gate,
      tiers: masterKeyOnly(created.secretKey),
      chooser: true,
    })
    expect(result).toMatchObject({ entered: false, reason: "unclaimed" })
    expect(h.readAuthKeys).toHaveBeenCalled()
    expect(ceremony.asserts).toHaveLength(1)
    expect(gate).toHaveBeenCalledTimes(1)
    expect(new Set(deriveAccountAddress.mock.calls.map(([, key]) => key))).toEqual(
      new Set([created.pubkey]),
    )
    expect(createObsidionAccount).toHaveBeenCalledWith(created.secretKey, expect.anything())
    expect(h.addWebauthnAccount).toHaveBeenCalledWith(
      "Account 1",
      `${ADDR}:complete`,
      expect.objectContaining({ credentialId: created.credentialId, pubkey: created.pubkey }),
    )
  })

  it("with no installed key the second assertion recovers the same key", async () => {
    const { ceremony, created, wallet, deriveAccountAddress } = await freshBrowserWithPasskey()
    const { gate } = gateFor()
    const result = await enterWithPasskey(wallet as never, config, undefined, {
      gate,
      tiers: masterKeyOnly(created.secretKey),
      chooser: true,
    })
    expect(result).toMatchObject({ entered: false, reason: "unclaimed" })
    expect(ceremony.asserts).toHaveLength(2)
    expect(gate).toHaveBeenCalledTimes(2)
    expect(new Set(deriveAccountAddress.mock.calls.map(([, key]) => key))).toEqual(
      new Set([created.pubkey]),
    )
    expect(h.addWebauthnAccount).toHaveBeenCalledWith(
      "Account 1",
      `${ADDR}:complete`,
      expect.objectContaining({ pubkey: created.pubkey }),
    )
  })
})
