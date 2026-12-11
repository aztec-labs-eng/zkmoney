/**
 * The account on a rollup a cutover left is opened once per node from the session's key pair: a
 * session signing with another key re-signs it, a failed re-sign keeps the account as it was, and
 * an account that is not the session's opens nothing. Its PXE stops before the page leaves.
 */
import { afterEach, describe, expect, it, vi } from "vitest"
import { sandboxConfig } from "../support/seedBootConfig"
import { IPHONE_BB_SETTINGS, offMacUserAgent, onMacUserAgent } from "../support/macUserAgent"

const h = vi.hoisted(() => ({
  sessionKeys: vi.fn(),
  accountRecord: vi.fn(),
  providerFor: vi.fn(),
  create: vi.fn(),
  createObsidionAccount: vi.fn(),
  stop: vi.fn(async () => {}),
  opfs: { createPxeStore: async () => ({ close: async () => {} }) },
}))

vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createNode: () => ({
    getL1ContractAddresses: async () => ({ rollupAddress: { toString: () => "0xrollup" } }),
  }),
  ObsidionWallet: { create: h.create },
}))
vi.mock("@obsidion/front-core/opfs", async (load) => ({ ...(await load<object>()), ...h.opfs })) // debt-check-ignore: the base mocked web's createPxeStore.ts, now behind ./opfs

const config = await sandboxConfig()
const { openSourceRollupWallet } = await import("../../src/platform/sourceRollupWallet")
const { leavePage } = await import("../../src/platform/storage/pageExit")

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
/** The session's wallet: the source rollup's reads its token immutables from it. */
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
  h.create.mockResolvedValue({
    createObsidionAccount: h.createObsidionAccount,
    pxe: { stop: h.stop },
  })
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
    // A stale account handed in later is refused too, and the session's account stays.
    await expect(open(node, accountOn({}))).rejects.toMatchObject({
      code: "account.sessionChanged",
    })
    expect(await open(node, accountOn(alice.authProvider))).toBe(first)
    expect(h.createObsidionAccount).toHaveBeenCalledTimes(1)
  })

  it("stops its PXE before the page leaves, once an open in flight ends", async () => {
    const alice = session()
    const node = setup(alice)
    const order: string[] = []
    const stop = async () => void order.push("pxe")
    let opened!: () => void
    h.create.mockReturnValueOnce(
      new Promise((resolve) => {
        opened = () => resolve({ createObsidionAccount: h.createObsidionAccount, pxe: { stop } })
      }),
    )
    vi.stubGlobal("location", { assign: () => order.push("navigate") })
    try {
      const opening = open(node, accountOn(alice.authProvider))
      const leaving = leavePage("/claim")
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(order).toEqual([])
      opened()
      await opening
      await leaving
      expect(order).toEqual(["pxe", "navigate"])
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe("the source rollup wallet's bb.js start", () => {
  afterEach(offMacUserAgent)

  /** The options the source rollup's PXE prover starts bb.js on. */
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
