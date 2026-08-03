/**
 * The web registry-resolution binder's manifest freshness contract: debounced type-ahead
 * resolutions share ONE manifest fetch via the process tuple cache, while the commit path
 * (add-contact confirm, handshake verifyTag) refetches — a manifest rotated between resolution and
 * commit surfaces as staleRollup instead of persisting the stale record.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const REGISTRY = "0x0b903b955dbc0c97252f1ce9e43f8c26e8f5635f"
const ACCOUNT = "0x00000000000000000000000000000000000000aa"
const ZERO = "0x0000000000000000000000000000000000000000"
const L2_ADDRESS = `0x${"11".repeat(32)}`
// The binder resolves its manifest URL through `loadConfig(import.meta.env)`, which vitest fills
// from any `.env.local` present — so without pinning these, WHICH url the fetch stub has to match
// depends on the deployment the developer happens to be pointed at, and the suite goes red for
// anyone doing testnet work. These assertions are about manifest freshness, not about deployment.
const REGISTRY_URL = "http://localhost:8082"
const MANIFEST_URL = `${REGISTRY_URL}/oxide/sandbox.json`

// Mutable stubs the mocked viem client and fetch read on every call.
const state = vi.hoisted(() => ({
  account: "0x00000000000000000000000000000000000000aa",
  recordRollupVersion: 4n,
  manifestRollupVersion: "4",
  manifestFetches: 0,
}))

vi.mock("viem", async (importOriginal) => {
  const actual = await importOriginal<typeof import("viem")>()
  return {
    ...actual,
    createPublicClient: () => ({
      readContract: async ({ functionName }: { functionName: string }) => {
        if (functionName === "userByNameHash") return state.account
        if (functionName === "getUser")
          return {
            nameHash: "0x00",
            l2Address: L2_ADDRESS,
            rollupVersion: state.recordRollupVersion,
            stealthPublicKey: { x: 1n, y: 2n },
            resolver: state.account,
          }
        if (functionName === "getData") return "0x"
        throw new Error(`unexpected read: ${functionName}`)
      },
    }),
  }
})

vi.stubGlobal("fetch", async (url: string) => {
  if (url !== MANIFEST_URL) throw new Error(`unexpected fetch: ${url}`)
  state.manifestFetches++
  return {
    ok: true,
    json: async () => ({
      schemaVersion: "2",
      versions: {
        v4: {
          current: {
            timestamp: "2026-07-29T00:00:00Z",
            portal: REGISTRY,
            token: REGISTRY,
            l2Token: L2_ADDRESS,
            enclaveUrl: "http://localhost:9999",
            rollupVersion: state.manifestRollupVersion,
            registry: REGISTRY,
            ensDomain: "oxidestaging.eth",
          },
        },
      },
    }),
  }
})

/** Fresh module graph so the getOxideTuple cache starts empty per test. */
async function loadBinder() {
  vi.resetModules()
  return import("../src/features/contacts/registryResolution")
}

beforeEach(() => {
  // Stubbed before `loadBinder()` re-imports the module graph, so the fresh `config/env` reads these
  // rather than the ambient values. Blanking the VITE_OXIDE_* pair matters too: either one set would
  // override the sandbox profile these tests are written against.
  vi.stubEnv("VITE_NETWORK", "sandbox")
  vi.stubEnv("VITE_REGISTRY_URL", REGISTRY_URL)
  vi.stubEnv("VITE_OXIDE_MANIFEST_URL", "")
  vi.stubEnv("VITE_OXIDE_VERSION", "")
  state.account = ACCOUNT
  state.recordRollupVersion = 4n
  state.manifestRollupVersion = "4"
  state.manifestFetches = 0
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("web registry resolution binder", () => {
  it("repeated type-ahead resolutions fetch the manifest once", async () => {
    const binder = await loadBinder()
    for (let i = 0; i < 3; i++) {
      const r = await binder.resolveTagViaRegistry("alice")
      expect(r.status).toBe("resolved")
    }
    expect(state.manifestFetches).toBe(1)
  }, 30_000)

  it("the commit path refetches — a rotated manifest never persists the stale record", async () => {
    const binder = await loadBinder()
    expect((await binder.resolveTagViaRegistry("alice")).status).toBe("resolved")
    expect(state.manifestFetches).toBe(1)

    // Deployment rotates under the user between type-ahead and confirm.
    state.manifestRollupVersion = "5"

    expect((await binder.resolveTagForCommit("alice")).status).toBe("staleRollup")
    expect(state.manifestFetches).toBe(2)

    // Type-ahead keeps reading its cached tuple (no new fetch).
    expect((await binder.resolveTagViaRegistry("alice")).status).toBe("resolved")
    expect(state.manifestFetches).toBe(2)
  }, 30_000)

  it("maps resolved / notFound / staleRollup from record vs tuple state", async () => {
    const binder = await loadBinder()

    expect((await binder.resolveTagForCommit("alice")).status).toBe("resolved")

    state.account = ZERO
    expect((await binder.resolveTagForCommit("ghost")).status).toBe("notFound")

    state.account = ACCOUNT
    state.recordRollupVersion = 3n
    expect((await binder.resolveTagForCommit("olduser")).status).toBe("staleRollup")
  }, 30_000)

  it("verifyTag maps non-discoverable to null and surfaces the identity when resolved", async () => {
    const binder = await loadBinder()

    expect(await binder.verifyTag("alice")).toEqual({
      l2Address: L2_ADDRESS,
      xmtpAddress: undefined,
    })
    expect(await binder.verifyTag("not a valid tag!")).toBeNull()

    state.account = ZERO
    expect(await binder.verifyTag("ghost")).toBeNull()
  }, 30_000)
})
