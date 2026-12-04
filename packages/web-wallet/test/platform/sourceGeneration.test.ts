import { SOURCE_GENERATION_PROTOCOL } from "@obsidion/core/types"
import { WebAuthnAlphaAuthProvider } from "@obsidion/sdk"
import { afterEach, describe, expect, it, vi } from "vitest"
import { IPHONE_BB_SETTINGS, offMacUserAgent, onMacUserAgent } from "../support/macUserAgent"
import {
  checkedModule,
  loadSourceGeneration,
  openSourceGenerationSession,
  sourceAccountKeys,
  withSourceSigner,
} from "../../src/platform/sourceGeneration"

const ROOT = "a1".repeat(64)
const BACKUP = "b2".repeat(64)
const signerOf = (
  key: string,
  sign = async (challenge: Buffer) => `raw ${challenge.toString("hex")}`,
) =>
  Object.assign(Object.create(WebAuthnAlphaAuthProvider.prototype), {
    getPubkeys: async () => [
      Buffer.from(key.slice(0, 64), "hex"),
      Buffer.from(key.slice(64), "hex"),
    ],
    signChallenge: sign,
  })
/** A session signing as `provider` over `record`, its account at `address`. */
const sessionOn = (provider: unknown, address: string, record?: object) => ({
  account: { getAddress: () => address, getAuthProvider: () => provider } as never,
  auth: {
    sessionKeys: async () => ({ secretKey: { toString: () => "0x01" }, authProvider: provider }),
    accountRecord: async () => record,
    providerFor: () => provider,
  } as never,
})
const twoKey = (pubkey: string, isMskRoot: boolean) => ({
  credentialId: `${pubkey.slice(0, 4)}-credential`,
  l2Address: "0x0002",
  pubkey,
  isMskRoot,
  passkeySet: [ROOT, BACKUP],
})

describe("loadSourceGeneration", () => {
  it("refuses a version this build ships no bundle for", async () => {
    await expect(loadSourceGeneration("4")).rejects.toThrow(/cannot read an Aztec 4 network/)
  })
})

describe("checkedModule", () => {
  const bundle = (protocol: number, aztecVersion: string) => ({ protocol, aztecVersion } as never)

  it("takes a bundle of this protocol and major version", () => {
    const module = bundle(SOURCE_GENERATION_PROTOCOL, "5.2.0")
    expect(checkedModule("5", module)).toBe(module)
  })

  it("refuses a protocol 5 bundle, which builds the executor call itself", () => {
    expect(() => checkedModule("5", bundle(5, "5.2.0"))).toThrow(
      `The Aztec 5 bundle speaks protocol 5, not ${SOURCE_GENERATION_PROTOCOL}`,
    )
  })

  it("refuses a bundle of another major version", () => {
    expect(() => checkedModule("5", bundle(SOURCE_GENERATION_PROTOCOL, "6.0.0"))).toThrow(
      /built for Aztec 6.0.0/,
    )
  })
})

describe("openSourceGenerationSession", () => {
  /** A page whose profile names one v5 node; each test takes its own, so no session carries over. */
  const pageOn = (nodeUrl: string) =>
    ({
      config: { sourceRollups: [{ nodeUrl }] },
      chain: { nodeGenerations: { major: async () => "5", isOther: async () => true } },
    } as never)
  /** The v5 bundle as the build serves it; its PXE store admits one session per rollup at a time. */
  const heldStoreBundle = () => {
    let held = false
    const open = vi.fn(async () => {
      if (held) throw Object.assign(new Error("pool is busy"), { name: "SqlitePoolBusyError" })
      held = true
      return { address: "0xv5" }
    })
    return async () =>
      ({ protocol: SOURCE_GENERATION_PROTOCOL, aztecVersion: "5.2.0", open } as never)
  }

  it("reads the old network through one session when a backup add moves the account", async () => {
    const v5 = "https://v5-moved.rpc.example"
    const page = pageOn(v5)
    const bundle = heldStoreBundle()
    const oneKey = sessionOn(signerOf(ROOT), "0x0001")
    const rotated = sessionOn(signerOf(ROOT), "0x0002", twoKey(ROOT, true))

    const before = await openSourceGenerationSession(page, v5, oneKey.account, oneKey.auth, bundle)
    const after = await openSourceGenerationSession(page, v5, rotated.account, rotated.auth, bundle)

    expect(after).toBe(before)
  })

  it("reads the root's account under the backup passkey, which cannot sign there", async () => {
    const v5 = "https://v5-backup.rpc.example"
    const page = pageOn(v5)
    const bundle = heldStoreBundle()
    const root = sessionOn(signerOf(ROOT), "0x0002", twoKey(ROOT, true))
    const backup = sessionOn(signerOf(BACKUP), "0x0002", twoKey(BACKUP, false))

    const keys = await sourceAccountKeys(backup.account, backup.auth)
    expect(keys.passkey.publicKey).toEqual({
      x: `0x${ROOT.slice(0, 64)}`,
      y: `0x${ROOT.slice(64)}`,
    })
    await expect(keys.passkey.sign(new Uint8Array(32))).rejects.toMatchObject({
      code: "backupPasskey.firstPasskeyRequired",
    })
    const opened = await openSourceGenerationSession(page, v5, root.account, root.auth, bundle)
    await expect(
      openSourceGenerationSession(page, v5, backup.account, backup.auth, bundle),
    ).resolves.toBe(opened)
  })
})

describe("withSourceSigner", () => {
  it("gives each overlapping build its own signer, one build at a time", async () => {
    const { account, auth } = sessionOn(signerOf(ROOT), "0x0001")
    const keys = await sourceAccountKeys(account, auth)
    const through = (run: string) =>
      ((sign: (c: Uint8Array) => Promise<unknown>) => async (c: Uint8Array) =>
        `${run}: ${await sign(c)}`) as never
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))

    const a = withSourceSigner(through("a"), async () => {
      await held
      return keys.passkey.sign(new Uint8Array([0xaa]))
    })
    const b = withSourceSigner(through("b"), () => keys.passkey.sign(new Uint8Array([0xbb])))
    release()

    expect(await a).toBe("a: raw aa")
    expect(await b).toBe("b: raw bb")
    expect(await keys.passkey.sign(new Uint8Array([0xcc]))).toBe("raw cc")
  })
})

describe("the v5 bundle's bb.js start", () => {
  afterEach(offMacUserAgent)

  /** The bb.js settings the page hands the v5 bundle, which starts its own bb.js on them. */
  async function bundleSettings(nodeUrl: string) {
    const open = vi.fn(async (_params: { bb: object }) => ({ address: "0xv5" }))
    const bundle = async () =>
      ({ protocol: SOURCE_GENERATION_PROTOCOL, aztecVersion: "5.2.0", open } as never)
    const page = {
      config: { sourceRollups: [{ nodeUrl }] },
      chain: { nodeGenerations: { major: async () => "5", isOther: async () => true } },
    } as never
    const { account, auth } = sessionOn(signerOf(ROOT), "0x0001")
    await openSourceGenerationSession(page, nodeUrl, account, auth, bundle)
    return open.mock.calls[0]![0].bb
  }

  it("gives a desktop-mode iPad the iPhone settings", async () => {
    onMacUserAgent(5)
    expect(await bundleSettings("https://v5-ipad.rpc.example")).toEqual(IPHONE_BB_SETTINGS)
  })

  it("gives a Mac none of them", async () => {
    onMacUserAgent(0)
    expect(await bundleSettings("https://v5-mac.rpc.example")).toEqual({})
  })
})
