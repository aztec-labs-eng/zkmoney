// @vitest-environment node
/**
 * The build-time bake: what `vite build` fetches, checks and writes into the bundle, and what it
 * refuses. Every scenario runs the plugin's own functions against a fetch double — no build.
 */
import { createHash } from "node:crypto"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it, vi } from "vitest"
import {
  BAKED_PROFILE_MODULE_ID,
  bakeConfigProfile,
  bakeFeatures,
  bakeOhttpPin,
  bakedConfigProfile,
  renderBakedProfileModule,
  sandboxOhttpPinDir,
} from "../../bakedConfigProfile"
import { sandboxProfile, serve, testnetProfile } from "../fixtures/sandboxProfile"

const URL = "http://localhost:8083/profiles/sandbox.json"
const ENV = { VITE_CONFIG_PROFILE_URL: URL, VITE_CONFIG_EXPECTED_PROFILE_ID: "sandbox" }

/** Evaluates the rendered module the way the bundle would, returning its exports. */
function evaluateModule(source: string): { default: unknown; bakedOhttpPin: unknown } {
  const body = source
    .replace(/^export default /m, "const d = ")
    .replace(/^export const bakedOhttpPin = /m, "const p = ")
  return new Function(`${body}; return { default: d, bakedOhttpPin: p }`)()
}

/** One P-256 / HKDF-SHA256 / AES-128-GCM key config. */
const KEYS =
  "AEoBABAEaxfR8uEsQkf4vOblY6RA8ncDfYEt6zOg9KE5RdiYwpZP40Li/hp/m47n60p8D54WK84zV2sxXs7LtkBoN79R9QAEAAEAAQ=="

const PIN = {
  gatewayOrigin: "https://gateway.example",
  keyConfigs: KEYS,
  relays: [
    { name: "vendor", url: "https://relay.example/", independent: true },
    { name: "standin", url: "https://standin.example/", independent: false },
  ],
}

/** A pin directory holding `<profileId>.json` with these contents. */
function pinDir(profileId: string, contents: string): string {
  const dir = mkdtempSync(join(tmpdir(), "ohttp-pin-"))
  writeFileSync(join(dir, `${profileId}.json`), contents)
  return dir
}

describe("bakeConfigProfile", () => {
  it("bakes the served document and stamps what it baked", async () => {
    const baked = await bakeConfigProfile(ENV, serve(sandboxProfile()))

    expect(baked).toBeDefined()
    expect(JSON.parse(baked!.payload).profileId).toBe("sandbox")
    expect(baked!.stamp).toEqual({
      profileId: "sandbox",
      network: "sandbox",
      current: "0.0.1",
      publishedAt: "2026-08-12T00:00:00.000Z",
      expiresAt: "2099-01-01T00:00:00.000Z",
      currentVersionGitSha: "c".repeat(40),
      sha256: createHash("sha256").update(baked!.payload).digest("hex"),
    })
  })

  it("records a null version sha when the current version carries none", async () => {
    const doc = sandboxProfile()
    delete doc.versions["0.0.1"].gitSha
    const baked = await bakeConfigProfile(ENV, serve(doc))
    expect(baked!.stamp.currentVersionGitSha).toBeNull()
  })

  it("bakes nothing when no profile URL is set, and never fetches", async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch
    expect(await bakeConfigProfile({}, fetchImpl)).toBeUndefined()
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it("fetches the document once", async () => {
    const fetchImpl = vi.fn(serve(sandboxProfile()))
    await bakeConfigProfile(ENV, fetchImpl as unknown as typeof fetch)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it("refuses a URL with no expected id", async () => {
    await expect(
      bakeConfigProfile({ VITE_CONFIG_PROFILE_URL: URL }, serve(sandboxProfile())),
    ).rejects.toThrow(/VITE_CONFIG_EXPECTED_PROFILE_ID/)
  })

  it("refuses an unknown VITE_NETWORK before fetching", async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch
    await expect(bakeConfigProfile({ ...ENV, VITE_NETWORK: "devnet" }, fetchImpl)).rejects.toThrow(
      /Unknown VITE_NETWORK "devnet"/,
    )
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it("bakes nothing on a 404 — the profile id does not exist yet", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    expect(await bakeConfigProfile(ENV, serve({}, 404))).toBeUndefined()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(URL))
    warn.mockRestore()
  })

  it.each([
    [
      "a fetch that throws",
      async () => Promise.reject(new TypeError("fetch failed")),
      /fetch failed/,
    ],
    ["a 5xx", serve({}, 503), /503/],
    ["a 403", serve({}, 403), /403/],
  ])("fails the build on %s, naming the URL", async (_name, fetchImpl, pattern) => {
    const failure = bakeConfigProfile(ENV, fetchImpl as unknown as typeof fetch)
    await expect(failure).rejects.toThrow(pattern)
    await expect(failure).rejects.toThrow(URL)
  })

  it("refuses a document for another profile, naming both ids", async () => {
    const failure = bakeConfigProfile(
      { ...ENV, VITE_CONFIG_EXPECTED_PROFILE_ID: "staging-v5" },
      serve(sandboxProfile()),
    )
    await expect(failure).rejects.toThrow(/identifies as "sandbox"/)
    await expect(failure).rejects.toThrow(/"staging-v5"/)
  })

  it("refuses a document for another network — the sandbox default included", async () => {
    await expect(
      bakeConfigProfile(
        { ...ENV, VITE_CONFIG_EXPECTED_PROFILE_ID: "staging-v5" },
        serve(testnetProfile()),
      ),
    ).rejects.toThrow(/is for network "testnet"/)
  })

  it("refuses a document whose current version this build cannot read", async () => {
    const doc = sandboxProfile()
    doc.versions["0.0.2"] = { schemaVersion: "2" }
    doc.current = "0.0.2"
    await expect(bakeConfigProfile(ENV, serve(doc))).rejects.toThrow(/app update/)
  })

  it("refuses an invalid or expired document", async () => {
    await expect(bakeConfigProfile(ENV, serve({ profileId: "sandbox" }))).rejects.toThrow(
      /schema violations/,
    )
    const expired = sandboxProfile()
    expired.expiresAt = "2026-08-13T00:00:00.000Z"
    await expect(bakeConfigProfile(ENV, serve(expired))).rejects.toThrow(/expired/)
  })

  // The schema already demands a pointer on every version, so that branch is unreachable here.
  describe("applies the wallet's profile policy", () => {
    it("a dev manifest on a durable network", async () => {
      const doc = testnetProfile()
      doc.versions["0.0.1"].oxide.manifestUrl = "https://manifest.example/dev.v4.json"
      await expect(
        bakeConfigProfile(
          { ...ENV, VITE_NETWORK: "testnet", VITE_CONFIG_EXPECTED_PROFILE_ID: "staging-v5" },
          serve(doc),
        ),
      ).rejects.toThrow(/dev or local manifest/)
    })

    it("a mainnet pointer with no expectedGitSha", async () => {
      const doc = testnetProfile()
      doc.profileId = "mainnet"
      doc.network = "mainnet"
      doc.shared.l1ChainId = 1
      delete doc.expiresAt
      await expect(
        bakeConfigProfile(
          { ...ENV, VITE_NETWORK: "mainnet", VITE_CONFIG_EXPECTED_PROFILE_ID: "mainnet" },
          serve(doc),
        ),
      ).rejects.toThrow(/expectedGitSha/)
    })
  })
})

describe("renderBakedProfileModule", () => {
  it("exports undefined when nothing was baked", () => {
    expect(evaluateModule(renderBakedProfileModule(undefined))).toEqual({
      default: undefined,
      bakedOhttpPin: undefined,
    })
  })

  it("round-trips the payload, an own __proto__ key included", () => {
    const payload = JSON.stringify({ meta: JSON.parse('{"__proto__": {"x": 1}, "y": 2}') })
    const value = evaluateModule(renderBakedProfileModule(payload)).default as { meta: object }
    expect(value).toEqual(JSON.parse(payload))
    expect(Object.hasOwn(value.meta, "__proto__")).toBe(true)
    expect(Object.getPrototypeOf(value.meta)).toBe(Object.prototype)
  })
})

describe("bakeFeatures", () => {
  const FEATURES_ENV = { VITE_CONFIG_EXPECTED_PROFILE_ID: "mock-v1", VITE_NETWORK: "sandbox" }
  const document = (overrides: object = {}) => ({
    schemaVersion: "1",
    profileId: "mock-v1",
    network: "sandbox",
    features: {},
    ...overrides,
  })
  const committed = (body: unknown, name = "mock-v1.json") => {
    const dir = mkdtempSync(join(tmpdir(), "baked-features-"))
    writeFileSync(join(dir, name), typeof body === "string" ? body : JSON.stringify(body, null, 2))
    return dir
  }

  it("bakes the committed document byte for byte", () => {
    const baked = bakeFeatures(FEATURES_ENV, committed(document()))
    expect(baked!.payload).toBe(JSON.stringify(document(), null, 2))
    expect(baked!.stamp).toMatchObject({ profileId: "mock-v1", publishedAt: null })
  })

  it("bakes nothing for a profile with no committed document", () => {
    expect(bakeFeatures(FEATURES_ENV, committed(document(), "mock-other-v1.json"))).toBeUndefined()
  })

  it.each<[string, unknown, RegExp]>([
    [
      "is for another profile",
      document({ profileId: "mock-other-v1" }),
      /mock-v1\.json: .*mock-other-v1/,
    ],
    ["is not JSON", "{", /mock-v1\.json: /],
    ["fails the wallet's checks", document({ schemaVersion: "2" }), /mock-v1\.json: .*schema/],
  ])("fails the build on a committed document that %s", (_, body, message) => {
    expect(() => bakeFeatures(FEATURES_ENV, committed(body))).toThrow(message)
  })
})

describe("the vite plugin", () => {
  type Hook = (...args: never[]) => unknown
  function drive(
    env: Record<string, string>,
    command: "build" | "serve",
    fetchImpl?: typeof fetch,
    ohttpPinDir?: string,
  ) {
    const plugin = bakedConfigProfile({ fetchImpl, ohttpPinDir })
    ;(plugin.configResolved as Hook)({ env, command } as never)
    return plugin
  }

  it("serves the baked document as the virtual module and stamps the manifest", async () => {
    const plugin = drive(ENV, "build", serve(sandboxProfile()))
    await (plugin.buildStart as Hook)()

    expect((plugin.resolveId as Hook)(BAKED_PROFILE_MODULE_ID as never)).toBe(
      "\0" + BAKED_PROFILE_MODULE_ID,
    )
    const source = (plugin.load as Hook)(("\0" + BAKED_PROFILE_MODULE_ID) as never) as string
    expect((evaluateModule(source).default as { profileId: string }).profileId).toBe("sandbox")

    const emitFile = vi.fn()
    ;(plugin.generateBundle as Hook).call({ emitFile } as never)
    const manifest = JSON.parse(emitFile.mock.calls[0][0].source)
    expect(emitFile.mock.calls[0][0].fileName).toBe("build-target.json")
    expect(manifest.VITE_CONFIG_EXPECTED_PROFILE_ID).toBe("sandbox")
    expect(manifest.bakedProfile.profileId).toBe("sandbox")
    expect(manifest.bakedProfile.current).toBe("0.0.1")
  })

  it("fails the build when the bake fails", async () => {
    const plugin = drive(ENV, "build", serve({}, 503))
    await expect((plugin.buildStart as Hook)() as Promise<void>).rejects.toThrow(
      /cannot bake the config profile: .*503/,
    )
  })

  it("bakes nothing under vite dev — the module still resolves", async () => {
    const fetchImpl = vi.fn() as unknown as typeof fetch
    const plugin = drive(ENV, "serve", fetchImpl)
    await (plugin.buildStart as Hook)()

    expect(fetchImpl).not.toHaveBeenCalled()
    const source = (plugin.load as Hook)(("\0" + BAKED_PROFILE_MODULE_ID) as never) as string
    expect(evaluateModule(source).default).toBeUndefined()
  })

  it("bakes nothing when the build sets no URL, and says so in the manifest", async () => {
    const plugin = drive({}, "build", vi.fn() as unknown as typeof fetch)
    await (plugin.buildStart as Hook)()

    const emitFile = vi.fn()
    ;(plugin.generateBundle as Hook).call({ emitFile } as never)
    expect(JSON.parse(emitFile.mock.calls[0][0].source).bakedProfile).toBeNull()
  })

  it.each([
    [{ VITE_DESKTOP_BUILD: "true" }, "true"],
    [{}, ""],
  ])("records the desktop flag %j in the manifest as %j", async (flag, recorded) => {
    const plugin = drive({ ...ENV, ...flag }, "build", serve(sandboxProfile()))
    await (plugin.buildStart as Hook)()

    const emitFile = vi.fn()
    ;(plugin.generateBundle as Hook).call({ emitFile } as never)
    expect(JSON.parse(emitFile.mock.calls[0][0].source).VITE_DESKTOP_BUILD).toBe(recorded)
  })

  it("bakes the profile's committed OHTTP pin beside the profile", async () => {
    const payload = JSON.stringify(PIN)
    const plugin = drive(ENV, "build", serve(sandboxProfile()), pinDir("sandbox", payload))
    await (plugin.buildStart as Hook)()

    const source = (plugin.load as Hook)(("\0" + BAKED_PROFILE_MODULE_ID) as never) as string
    expect(evaluateModule(source)).toMatchObject({
      default: { profileId: "sandbox" },
      bakedOhttpPin: PIN,
    })
    const emitFile = vi.fn()
    ;(plugin.generateBundle as Hook).call({ emitFile } as never)
    expect(JSON.parse(emitFile.mock.calls[0][0].source).ohttpPinSha256).toBe(
      createHash("sha256").update(payload).digest("hex"),
    )
  })

  it("fails a pinned build that bakes no profile, as when the store holds none yet", async () => {
    const plugin = drive(ENV, "build", serve({}, 404), pinDir("sandbox", JSON.stringify(PIN)))
    await expect((plugin.buildStart as Hook)() as Promise<void>).rejects.toThrow(
      /pins OHTTP but bakes no profile/,
    )
  })
})

describe("sandboxOhttpPinDir", () => {
  it("reads the sandbox's pin from the mock relay's directory", () => {
    expect(sandboxOhttpPinDir({ ...ENV, OHTTP_SANDBOX_PIN_DIR: "/pins" })).toBe("/pins")
    expect(sandboxOhttpPinDir(ENV)).toBeUndefined()
  })

  it("refuses it for any other profile", () => {
    const env = {
      ...ENV,
      VITE_CONFIG_EXPECTED_PROFILE_ID: "testnet-v5",
      OHTTP_SANDBOX_PIN_DIR: "/p",
    }

    expect(() => sandboxOhttpPinDir(env)).toThrow(/not the sandbox's/)
  })
})

describe("bakeOhttpPin", () => {
  it("bakes nothing for a profile with no committed pin", () => {
    expect(bakeOhttpPin(ENV, pinDir("staging-v5", JSON.stringify(PIN)))).toBeUndefined()
  })

  it.each([
    [
      "an invalid pin",
      "sandbox",
      JSON.stringify({ ...PIN, relays: [] }),
      /sandbox\.json: [\s\S]*relays/,
    ],
    [
      "a pin with no usable key",
      "sandbox",
      JSON.stringify({ ...PIN, keyConfigs: "AAAA" }),
      /sandbox\.json: /,
    ],
    ["a profile id that is not one", "../x", "{}", /not a profile id/],
  ])("refuses %s", (_, profileId, contents, message) => {
    const env = { ...ENV, VITE_CONFIG_EXPECTED_PROFILE_ID: profileId }
    expect(() => bakeOhttpPin(env, pinDir("sandbox", contents))).toThrow(message)
  })

  it.each([
    [{ VITE_NODE_API_KEY: "k" }, /VITE_NODE_API_KEY must be unset/],
    [{ VITE_PREDICATE_API_KEY: "k" }, /VITE_PREDICATE_API_KEY must be unset/],
    [{ VITE_OPTIMISM_RPC_URL: "https://opt.example/v2/k" }, /VITE_OPTIMISM_RPC_URL must be unset/],
    [
      { VITE_NODE_API_KEY: "k", VITE_PREDICATE_API_KEY: "k" },
      /VITE_NODE_API_KEY and VITE_PREDICATE_API_KEY must be unset/,
    ],
  ])("refuses a pinned build that sets %j, a key the gateway injects", (keys, message) => {
    const dir = pinDir("sandbox", JSON.stringify(PIN))

    expect(() => bakeOhttpPin({ ...ENV, ...keys }, dir)).toThrow(message)
  })

  it("pins a build whose keys are empty or the v5 archive node's own", () => {
    const env = {
      ...ENV,
      VITE_NODE_API_KEY: "",
      VITE_PREDICATE_API_KEY: "",
      VITE_V5_ARCHIVE_NODE_API_KEY: "archive-key",
    }

    expect(bakeOhttpPin(env, pinDir("sandbox", JSON.stringify(PIN)))?.pin).toEqual(PIN)
  })

  it("bakes a fetched or a file profile without its stand-in pick", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "profile-")), "sandbox.json")
    writeFileSync(
      file,
      JSON.stringify({ ...sandboxProfile(), ohttp: { ...PIN, relay: "standin" } }),
    )

    for (const baked of [
      await bakeConfigProfile(
        ENV,
        serve({ ...sandboxProfile(), ohttp: { ...PIN, relay: "standin" } }),
        PIN,
      ),
      await bakeConfigProfile({ ...ENV, VITE_BAKED_CONFIG_PROFILE_FILE: file }, undefined, PIN),
    ]) {
      expect(JSON.parse(baked!.payload).ohttp).toEqual(PIN)
    }
  })

  it.each<[Record<string, string>, RegExp | undefined]>([
    [{ VITE_NODE_URL: "", VITE_L1_RPC_URL: "" }, undefined],
    [
      { VITE_NODE_URL: "http://profile-node.test", VITE_L1_RPC_URL: "http://profile-l1.test" },
      undefined,
    ],
    [
      { VITE_L1_RPC_URL: "https://eth.example/v2/secret" },
      /VITE_L1_RPC_URL must be unset or http:\/\/profile-l1.test:/,
    ],
    [{ VITE_NODE_URL: "https://user:secret@node.example/" }, /VITE_NODE_URL must be unset/],
  ])(
    "bakes a pinned build with %j only if its target URLs are the profile's",
    async (urls, error) => {
      const baked = bakeConfigProfile({ ...ENV, ...urls }, serve(sandboxProfile()), PIN)

      if (error) await expect(baked).rejects.toThrow(error)
      else await expect(baked).resolves.toBeDefined()
      await baked.catch((e: Error) => expect(e.message).not.toMatch(/secret/))
    },
  )

  it.each([
    ["names another gateway", { ...PIN, gatewayOrigin: "https://other.example" }, /gateway/],
    ["picks the primary", { ...PIN, relay: "vendor" }, undefined],
    ["picks a relay the pin lacks, a pick the bake drops", { ...PIN, relay: "next" }, undefined],
  ])(
    "bakes a profile whose OHTTP block %s only if its gateway and relays agree with the pin",
    async (_, ohttp, error) => {
      const baked = bakeConfigProfile(ENV, serve({ ...sandboxProfile(), ohttp }), PIN)

      await (error ? expect(baked).rejects.toThrow(error) : expect(baked).resolves.toBeDefined())
    },
  )
})
