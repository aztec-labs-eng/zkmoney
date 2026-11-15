import { SOURCE_GENERATION_PROTOCOL } from "@obsidion/core/types"
import { beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  versions: new Map<string, string>(),
  rollups: new Map<string, string>(),
  getNodeInfo: vi.fn(),
  openBundle: vi.fn(),
}))

vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createNode: (url: string, apiKey?: string) => ({
    getNodeInfo: () => h.getNodeInfo(url, apiKey),
  }),
}))
const config = {
  nodeUrl: "https://v6.rpc.example",
  nodeApiKey: "key",
  sourceRollupApiKey: "build-key",
  sourceRollups: [{ nodeUrl: "https://v6r.rpc.example" }, { nodeUrl: "https://v5r.rpc.example" }],
} as never

const { WebAuthnAlphaAuthProvider } = await import("@obsidion/sdk")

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
const {
  checkedModule,
  isOtherGeneration,
  loadSourceGeneration,
  nodeAztecMajor,
  retiredRollupMajor,
  sourceAccountKeys,
  withSourceSigner,
} = await import("../../src/platform/sourceGeneration")

beforeEach(() => {
  h.getNodeInfo.mockReset()
  h.getNodeInfo.mockImplementation(async (url: string) => ({
    nodeVersion: h.versions.get(url),
    l1ContractAddresses: { rollupAddress: h.rollups.get(url) ?? "0x00" },
  }))
  h.versions.set("https://v6.rpc.example", "6.0.0")
})

describe("nodeAztecMajor", () => {
  it("reads the major version, whatever the patch or prefix", async () => {
    h.versions.set("https://a.example", "v5.0.0")
    await expect(nodeAztecMajor(config, "https://a.example")).resolves.toBe("5")
  })

  it("asks a node once, and again after a failed read", async () => {
    h.getNodeInfo.mockRejectedValueOnce(new Error("down"))
    await expect(nodeAztecMajor(config, "https://b.example")).rejects.toThrow("down")
    h.versions.set("https://b.example", "5.2.0")
    await expect(nodeAztecMajor(config, "https://b.example")).resolves.toBe("5")
    await nodeAztecMajor(config, "https://b.example")
    expect(h.getNodeInfo).toHaveBeenCalledTimes(2)
  })
})

describe("isOtherGeneration", () => {
  it("compares the source node's major version with the active node's", async () => {
    h.versions.set("https://v5.rpc.example", "5.2.0")
    h.versions.set("https://v6b.rpc.example", "6.1.0")
    await expect(isOtherGeneration(config, "https://v5.rpc.example")).resolves.toBe(true)
    await expect(isOtherGeneration(config, "https://v6b.rpc.example")).resolves.toBe(false)
  })
})

describe("retiredRollupMajor", () => {
  it("names the major of a source rollup on another generation, and nothing for the active one", async () => {
    h.versions.set("https://v5r.rpc.example", "5.2.0")
    h.rollups.set("https://v5r.rpc.example", "0x5555")
    h.versions.set("https://v6r.rpc.example", "6.1.0")
    h.rollups.set("https://v6r.rpc.example", "0x6666")
    await expect(retiredRollupMajor(config, "0x5555")).resolves.toBe("5")
    await expect(retiredRollupMajor(config, "0x6666")).resolves.toBeUndefined()
    await expect(retiredRollupMajor(config, "0x7777")).resolves.toBeUndefined()
  })

  it("still names the source rollup's major when the active node does not answer", async () => {
    vi.resetModules()
    const fresh = await import("../../src/platform/sourceGeneration")
    h.versions.set("https://v5r.rpc.example", "5.2.0")
    h.rollups.set("https://v5r.rpc.example", "0x5555")
    h.getNodeInfo.mockImplementation(async (url: string) => {
      if (url === "https://v6.rpc.example") throw new Error("down")
      return {
        nodeVersion: h.versions.get(url),
        l1ContractAddresses: { rollupAddress: h.rollups.get(url) ?? "0x00" },
      }
    })
    await expect(fresh.retiredRollupMajor(config, "0x5555")).resolves.toBe("5")
  })
})

describe("the probe's API key", () => {
  it("sends the active node its own key and a source node the build's", async () => {
    vi.resetModules()
    const fresh = await import("../../src/platform/sourceGeneration")
    h.versions.set("https://v5.rpc.example", "5.2.0")
    await fresh.isOtherGeneration(config, "https://v5.rpc.example")
    expect(h.getNodeInfo).toHaveBeenCalledWith("https://v6.rpc.example", "key")
    expect(h.getNodeInfo).toHaveBeenCalledWith("https://v5.rpc.example", "build-key")
  })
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
  const v5 = "https://v5r.rpc.example"
  // The v5 bundle as the build serves it; its PXE store admits one session per rollup at a time.
  const bundle = async () =>
    ({ protocol: SOURCE_GENERATION_PROTOCOL, aztecVersion: "5.2.0", open: h.openBundle } as never)
  const openHeldStore = () => {
    let held = false
    h.openBundle.mockImplementation(async () => {
      if (held) throw Object.assign(new Error("pool is busy"), { name: "SqlitePoolBusyError" })
      held = true
      return { address: "0xv5" }
    })
  }

  it("reads the old network through one session when a backup add moves the account", async () => {
    vi.resetModules()
    const fresh = await import("../../src/platform/sourceGeneration")
    h.versions.set(v5, "5.2.0")
    openHeldStore()
    const oneKey = sessionOn(signerOf(ROOT), "0x0001")
    const rotated = sessionOn(signerOf(ROOT), "0x0002", twoKey(ROOT, true))

    const before = await fresh.openSourceGenerationSession(
      config,
      v5,
      oneKey.account,
      oneKey.auth,
      bundle,
    )
    const after = await fresh.openSourceGenerationSession(
      config,
      v5,
      rotated.account,
      rotated.auth,
      bundle,
    )

    expect(after).toBe(before)
  })

  it("reads the root's account under the backup passkey, which cannot sign there", async () => {
    vi.resetModules()
    const fresh = await import("../../src/platform/sourceGeneration")
    h.versions.set(v5, "5.2.0")
    openHeldStore()
    const root = sessionOn(signerOf(ROOT), "0x0002", twoKey(ROOT, true))
    const backup = sessionOn(signerOf(BACKUP), "0x0002", twoKey(BACKUP, false))

    const keys = await fresh.sourceAccountKeys(backup.account, backup.auth)
    expect(keys.passkey.publicKey).toEqual({
      x: `0x${ROOT.slice(0, 64)}`,
      y: `0x${ROOT.slice(64)}`,
    })
    await expect(keys.passkey.sign(new Uint8Array(32))).rejects.toThrow(/first passkey/)
    const opened = await fresh.openSourceGenerationSession(
      config,
      v5,
      root.account,
      root.auth,
      bundle,
    )
    await expect(
      fresh.openSourceGenerationSession(config, v5, backup.account, backup.auth, bundle),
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
