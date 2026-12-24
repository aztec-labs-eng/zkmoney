/**
 * The browser's migration run is one session's: the account signed in under another passkey ends
 * its writes and its consent prompts, as another account signed in does.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { fakeReads } from "../../support/fakeReads"

const h = vi.hoisted(() => ({
  session: vi.fn(async (o: unknown) => o),
  sign: vi.fn(async () => ({ signature: "0x01" })),
}))

vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  createLocalMetadataMigrationSource: vi.fn(),
  FrozenMetadataMigrationSource: class {},
  frozenRuntimeFromSourceGeneration: vi.fn(),
}))
vi.mock("../../../../wallet-features/src/flows/migration/historicTokenContext", () => ({
  historicTokenContext: vi.fn(),
}))
vi.mock("../../../../wallet-features/src/flows/migration/sourceSipaSources", () => ({
  sourceSweptDeposits: vi.fn(),
}))

const { createWebMetadataMigration } = await import(
  "@obsidion/wallet-features/flows/migration/createWebMetadataMigration"
)
const { seedDeviceKeys, testCore, testPlatform } = await import("../../support/page")
const { webStorage } = await import("../../../src/platform/storage/WebStorageAdapter")
const { FakeLocks } = await import("../../support/fakeLocks")

type Run = {
  lock<T>(fn: () => Promise<T>): Promise<T>
  lockNow<T>(fn: () => Promise<T>): Promise<T>
  storage: { setItem(key: string, value: string): Promise<void> }
  passkey: { signChallenge(digest: `0x${string}`, opts?: unknown): Promise<unknown> }
}

const tuple = { portal: `0x${"ab".repeat(20)}` } as never
const passkey = { getPubkeys: async () => [Buffer.alloc(32, 1), Buffer.alloc(32, 2)] }
const account = {
  getAddress: () => `0x${"01".repeat(32)}`,
  getAuthProvider: () => passkey,
} as never

beforeEach(() => {
  localStorage.clear()
  h.sign.mockClear()
})

async function compose(): Promise<Run> {
  await seedDeviceKeys({ storageId: "wallet-1", credentialId: "cred-a" })
  const run = await createWebMetadataMigration({
    wallet: {} as never,
    account,
    deposits: { get: async () => undefined },
    auth: {
      signMetadataChallenge: h.sign,
      sessionKeys: async () => ({ secretKey: {}, authProvider: passkey }),
    } as never,
    own: {
      page: {
        config: { network: "sandbox" },
        chain: Object.assign(
          fakeReads({
            feeTokenBridgeTuple: async () => tuple,
            oxideEnv: async () => ({ env: { namePortalRecipient: "0x0e" } } as never),
          }),
          { l1MulticallClient: () => ({}) },
        ),
        platform: testPlatform(),
      },
      namespace: { id: "wallet-1" },
      device: testCore().device,
      balanceStore: {},
      transfers: { all: async () => [] },
    } as never,
    handle: undefined,
    contractService: {} as never,
    toTokenService: {} as never,
    historic: tuple,
    current: tuple,
    sourceChain: vi.fn(),
    steps: { session: h.session as never },
  })
  return run as unknown as Run
}

describe("the browser's migration run", () => {
  it("writes and asks consent while its session stays", async () => {
    const run = await compose()
    await run.storage.setItem("k", "v")
    expect(await webStorage.getItem("k")).toBe("v")
    await run.passkey.signChallenge("0xaa")
    expect(h.sign).toHaveBeenCalledWith("0xaa", undefined)
  })

  it("ends once the account is signed in under another passkey", async () => {
    const run = await compose()
    await seedDeviceKeys({ credentialId: "cred-b" })
    await expect(run.storage.setItem("k", "v")).rejects.toMatchObject({
      code: "account.sessionChanged",
    })
    expect(() => run.passkey.signChallenge("0xaa")).toThrow(
      expect.objectContaining({ code: "account.sessionChanged" }),
    )
    expect(h.sign).not.toHaveBeenCalled()
  })

  it("refuses lockNow while a pass holds the lock, and runs it once the pass ends", async () => {
    vi.stubGlobal("navigator", { ...navigator, locks: new FakeLocks() })
    const run = await compose()
    let endPass = () => {}
    const pass = run.lock(() => new Promise<void>((resolve) => (endPass = resolve)))
    await expect(run.lockNow(async () => "ran")).rejects.toMatchObject({
      code: "migration.sourceBusy",
    })
    endPass()
    await pass
    await expect(run.lockNow(async () => "ran")).resolves.toBe("ran")
    vi.unstubAllGlobals()
  })

  it("ends once another account is signed in", async () => {
    const run = await compose()
    await seedDeviceKeys({ storageId: "wallet-2" })
    await expect(run.storage.setItem("k", "v")).rejects.toMatchObject({
      code: "account.sessionChanged",
    })
  })
})
