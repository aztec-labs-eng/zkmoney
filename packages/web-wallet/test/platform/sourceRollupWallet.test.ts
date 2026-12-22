import { afterEach, describe, expect, it, vi } from "vitest"
import { sandboxConfig } from "../support/seedBootConfig"
import { IPHONE_BB_SETTINGS, offMacUserAgent, onMacUserAgent } from "../support/macUserAgent"

const h = vi.hoisted(() => ({
  sessionKeys: vi.fn(),
  accountRecord: vi.fn(),
  providerFor: vi.fn(),
  create: vi.fn(),
  createObsidionAccount: vi.fn(),
  opfs: { createPxeStore: async () => ({ close: async () => {} }) },
}))

vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createNode: () => ({
    getL1ContractAddresses: async () => ({ rollupAddress: { toString: () => "0xrollup" } }),
  }),
  ObsidionWallet: { create: h.create },
}))
vi.mock("@obsidion/front-core/opfs", async (load) => ({ ...(await load<object>()), ...h.opfs }))

const config = await sandboxConfig()
const { openSourceRollupWallet } = await import("../../src/platform/sourceRollupWallet")

const A = "a1".repeat(64)
const signerOf = (key: string) => ({
  getPubkeys: async () => [Buffer.from(key.slice(0, 64), "hex"), Buffer.from(key.slice(64), "hex")],
})
const session = (key = A) => ({ secretKey: {}, authProvider: signerOf(key) })
const accountOn = (authProvider: unknown) =>
  ({ getAuthProvider: () => authProvider, getAddress: () => "0xtwokey" } as never)
const auth = {
  sessionKeys: h.sessionKeys,
  accountRecord: h.accountRecord,
  providerFor: h.providerFor,
} as never
const active = { tokenImmutables: {} }
const open = (node: string, account: never) =>
  openSourceRollupWallet(config, node, { account, wallet: active } as never, auth)

let nodes = 0
function setup(keys: ReturnType<typeof session>) {
  h.accountRecord.mockReset()
  h.accountRecord.mockResolvedValue(undefined)
  h.providerFor.mockReset()
  h.sessionKeys.mockReset()
  h.sessionKeys.mockResolvedValue(keys)
  h.createObsidionAccount.mockReset()
  h.createObsidionAccount.mockImplementation(async (_key: unknown, authProvider: unknown) =>
    accountOn(authProvider),
  )
  h.create.mockReset()
  h.create.mockResolvedValue({ createObsidionAccount: h.createObsidionAccount })
  return `https://node-${++nodes}.example`
}

describe("the source rollup wallet", () => {
  it("re-signs the account when the session signs with another key", async () => {
    const alice = session()
    const bob = session()
    const node = setup(alice)
    const first = await open(node, accountOn(alice.authProvider))
    h.sessionKeys.mockResolvedValue(bob)
    const resigned = await open(node, accountOn(bob.authProvider))
    expect(resigned.wallet).toBe(first.wallet)
    expect(resigned.account.getAuthProvider()).toBe(bob.authProvider)
    expect(h.createObsidionAccount).toHaveBeenLastCalledWith(bob.secretKey, bob.authProvider)
    expect(h.create).toHaveBeenCalledTimes(1)
    expect(h.create.mock.calls[0]![3].tokenImmutables).toBe(active.tokenImmutables)
    expect(await open(node, accountOn(bob.authProvider))).toBe(resigned)
    expect(h.createObsidionAccount).toHaveBeenCalledTimes(2)
  })

  it("keeps the account as it was when the re-sign fails", async () => {
    const alice = session()
    const node = setup(alice)
    const first = await open(node, accountOn(alice.authProvider))
    h.sessionKeys.mockResolvedValueOnce(undefined)
    await expect(open(node, accountOn({}))).rejects.toMatchObject({ code: "account.locked" })
    expect(await open(node, accountOn(alice.authProvider))).toBe(first)
    expect(h.createObsidionAccount).toHaveBeenCalledTimes(1)
  })

  it("opens nothing for an account that is not the session's", async () => {
    const alice = session()
    const node = setup(alice)
    await expect(open(node, accountOn({}))).rejects.toMatchObject({
      code: "account.sessionChanged",
    })
    const first = await open(node, accountOn(alice.authProvider))
    await expect(open(node, accountOn({}))).rejects.toMatchObject({
      code: "account.sessionChanged",
    })
    expect(await open(node, accountOn(alice.authProvider))).toBe(first)
    expect(h.createObsidionAccount).toHaveBeenCalledTimes(1)
  })
})

describe("the source rollup wallet's bb.js start", () => {
  afterEach(offMacUserAgent)

  async function proverOptions() {
    const alice = session()
    await open(setup(alice), accountOn(alice.authProvider))
    return h.create.mock.calls[0]![2].proverOrOptions as object
  }

  it("gives a desktop-mode iPad the iPhone settings", async () => {
    onMacUserAgent(5)
    expect(await proverOptions()).toMatchObject(IPHONE_BB_SETTINGS)
  })

  it("gives a Mac none of them", async () => {
    onMacUserAgent(0)
    const options = await proverOptions()
    expect(options).not.toHaveProperty("memory")
    expect(options).not.toHaveProperty("srsSize")
  })
})
