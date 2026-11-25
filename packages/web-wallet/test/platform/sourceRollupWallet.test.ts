/**
 * The account on a rollup a cutover left is opened once per node from the session's key pair: a
 * session signing with another key re-signs it, a failed re-sign keeps the account as it was, and
 * an account that is not the session's opens nothing.
 */
import { describe, expect, it, vi } from "vitest"
import { sandboxConfig } from "../support/seedBootConfig"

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
vi.mock("@obsidion/front-core/opfs", async (load) => ({ ...(await load<object>()), ...h.opfs })) // debt-check-ignore: the base mocked web's createPxeStore.ts, now behind ./opfs

const config = await sandboxConfig()
const { openSourceRollupWallet } = await import("../../src/platform/sourceRollupWallet")
const { SessionChangedError } = await import("../../src/platform/auth/sessionErrors")
const { WebAuthnAlphaAuthProvider } = await import("@obsidion/sdk")
type WebAuthnAlphaAuthProvider = InstanceType<typeof WebAuthnAlphaAuthProvider>

const A = "a1".repeat(64)
const B = "b2".repeat(64)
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
const open = (node: string, account: never) =>
  openSourceRollupWallet(config, node, { account } as never, auth)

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

  it("reads a rotated wallet at its one-key account, under either passkey", async () => {
    const rootSession = session(A)
    const node = setup(rootSession)
    const rootOnly = signerOf(A)
    h.providerFor.mockReturnValue(rootOnly)
    const set = { l2Address: "0xtwokey", passkeySet: [A, B] }
    h.accountRecord.mockResolvedValue({
      ...set,
      credentialId: "root-credential",
      pubkey: A,
      isMskRoot: true,
    })
    await open(node, accountOn(rootSession.authProvider))
    expect(h.providerFor).toHaveBeenCalledWith({
      credentialId: "root-credential",
      pubkeyHex: A,
      passkeys: [A],
    })
    expect(h.createObsidionAccount).toHaveBeenLastCalledWith(rootSession.secretKey, rootOnly)

    const backupSession = session(B)
    h.sessionKeys.mockResolvedValue(backupSession)
    h.accountRecord.mockResolvedValue({
      ...set,
      credentialId: "backup-credential",
      pubkey: B,
      isMskRoot: false,
    })
    const { account } = await open(node, accountOn(backupSession.authProvider))
    const provider = account.getAuthProvider() as WebAuthnAlphaAuthProvider
    const [x, y] = await provider.getPubkeys()
    expect(Buffer.concat([x, y]).toString("hex")).toBe(A)
    await expect(provider.signChallenge(Buffer.alloc(32))).rejects.toMatchObject({
      code: "backupPasskey.firstPasskeyRequired",
    })
  })

  it("opens nothing for an account that is not the session's", async () => {
    const alice = session()
    const node = setup(alice)
    await expect(open(node, accountOn({}))).rejects.toThrow(SessionChangedError)
    const first = await open(node, accountOn(alice.authProvider))
    // A stale account handed in later is refused too, and the session's account stays.
    await expect(open(node, accountOn({}))).rejects.toThrow(SessionChangedError)
    expect(await open(node, accountOn(alice.authProvider))).toBe(first)
    expect(h.createObsidionAccount).toHaveBeenCalledTimes(1)
  })
})
