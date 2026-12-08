/**
 * OxideEnvRegistryClient — unit tests.
 *
 * The client is pure HTTP plus in-memory state, so everything here runs offline
 * with an injected fetchFunction. The fixture
 * (`fixtures/manifest.v4.json`) is the CANONICAL manifest fixture.
 *
 * Covered invariants (plan U2):
 *   - atomic frozen tuple
 *   - an incompatible manifest or a failed fetch applies nothing, fail-closed
 *   - initialize() lifecycle, with a boot retry only while no tuple exists
 *   - dispose() cancels timers and aborts an in-flight fetch
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { readFileSync } from "fs"
import { fileURLToPath } from "url"
import { dirname, resolve } from "path"
import { Network } from "@obsidion/core/constants"
import { pinnedEntryPolicy } from "@obsidion/core/oxide"
import {
  OxideEnvRegistryClient,
  OxideManifestValidationError,
  extractPinnedOxideEnvTuple,
} from "../../src/services/OxideEnvRegistryClient.js"
import type { FetchFunction, OxideEnvProfile } from "@obsidion/core/types"

const __dirname = dirname(fileURLToPath(import.meta.url))
const FIXTURE_PATH = resolve(__dirname, "fixtures/manifest.v4.json")
const fixture = JSON.parse(readFileSync(FIXTURE_PATH, "utf-8"))
const pinnedEntry = (doc: any) => doc.deployments.find((d: { label: string }) => d.label === "v1")

const NAME_REGISTRY = "0x239474855dff1eb58dca3ee877d599e3c6bd0bd2"
const METADATA_REGISTRY = "0xb22f566d8dc7b00d26fe4269e671a4afddce4999"

const PROFILE: OxideEnvProfile = {
  manifestUrl: "https://manifest.invalid/staging.v4.json",
  portal: pinnedEntry(fixture).portal,
}

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })

const fetchReturning = (body: unknown, status = 200): FetchFunction => {
  return async () => jsonResponse(body, status)
}

const fetchThrowing = (): FetchFunction => {
  return async () => {
    throw new Error("network down")
  }
}

function clone(value: unknown): any {
  return JSON.parse(JSON.stringify(value))
}

describe("OxideEnvRegistryClient", () => {
  let clients: OxideEnvRegistryClient[]

  beforeEach(() => {
    clients = []
  })
  afterEach(() => {
    for (const c of clients) c.dispose()
    vi.useRealTimers()
  })

  function makeClient(deps: Partial<ConstructorParameters<typeof OxideEnvRegistryClient>[0]>) {
    const client = new OxideEnvRegistryClient({ profile: PROFILE, ...deps })
    clients.push(client)
    return client
  }

  it("applies a valid manifest as one frozen tuple", async () => {
    const client = makeClient({ fetchFunction: fetchReturning(fixture) })

    await client.initialize()

    const tuple = client.getCurrentTuple()
    expect(tuple).not.toBeNull()
    expect(Object.isFrozen(tuple)).toBe(true)
    expect(tuple?.enclaveUrl).toBe(pinnedEntry(fixture).enclaveUrl)
  })

  it("double-initialize is a no-op (single underlying lifecycle)", async () => {
    let calls = 0
    const counting: FetchFunction = async () => {
      calls += 1
      return jsonResponse(fixture)
    }
    const client = makeClient({ fetchFunction: counting })
    await Promise.all([client.initialize(), client.initialize()])
    await client.initialize()
    expect(calls).toBe(1)
  })

  describe("deployment-identity gitSha drift WARN", () => {
    const FIXTURE_GIT_SHA = pinnedEntry(fixture).gitSha as string
    const DRIFT_SUBSTRING = "rolled away from the vendored pin"
    let warnSpy: ReturnType<typeof vi.spyOn>

    beforeEach(() => {
      warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {})
    })
    afterEach(() => {
      warnSpy.mockRestore()
    })

    const driftWarnings = () =>
      warnSpy.mock.calls.filter((args) => String(args[0]).includes(DRIFT_SUBSTRING))

    it.each([Network.MAINNET, Network.TESTNET])(
      "warns and applies git SHA drift on %s",
      async (network) => {
        const profile: OxideEnvProfile = { ...PROFILE, expectedGitSha: "0".repeat(40) }
        const client = makeClient({
          profile,
          extractOptions: pinnedEntryPolicy({ network, expectedGitSha: profile.expectedGitSha }),
          fetchFunction: fetchReturning(fixture),
        })

        await client.initialize()

        // Non-blocking: the drifted tuple still applied.
        expect(client.getCurrentTuple()?.gitSha).toBe(FIXTURE_GIT_SHA)
        // And the drift was surfaced.
        expect(driftWarnings()).toHaveLength(1)
      },
    )
    it("is silent when the live gitSha matches expectedGitSha (full-sha)", async () => {
      const profile: OxideEnvProfile = { ...PROFILE, expectedGitSha: FIXTURE_GIT_SHA }
      const client = makeClient({ profile, fetchFunction: fetchReturning(fixture) })
      await client.initialize()
      expect(client.getCurrentTuple()?.gitSha).toBe(FIXTURE_GIT_SHA)
      expect(driftWarnings()).toHaveLength(0)
    })

    it('is silent when the manifest omits gitSha (parser defaults it to "")', async () => {
      const noSha = clone(fixture)
      delete pinnedEntry(noSha).gitSha
      const profile: OxideEnvProfile = { ...PROFILE, expectedGitSha: "0".repeat(40) }
      const client = makeClient({ profile, fetchFunction: fetchReturning(noSha) })
      await client.initialize()
      expect(client.getCurrentTuple()?.gitSha).toBe("")
      expect(driftWarnings()).toHaveLength(0)
    })

    it("is silent for a profile without expectedGitSha (staging) regardless of gitSha", async () => {
      // Module PROFILE carries no expectedGitSha — the staging posture.
      const client = makeClient({ fetchFunction: fetchReturning(fixture) })
      await client.initialize()
      expect(client.getCurrentTuple()?.gitSha).toBe(FIXTURE_GIT_SHA)
      expect(driftWarnings()).toHaveLength(0)
    })
  })

  const malformedAddresses = clone(fixture)
  pinnedEntry(malformedAddresses).portal = "0x1234"

  it.each([
    ["a network failure", PROFILE, fetchThrowing()],
    ["an unknown schema", PROFILE, fetchReturning({ ...clone(fixture), schemaVersion: "9" })],
    [
      "a missing pinned portal",
      { ...PROFILE, portal: "0x" + "9".repeat(40) },
      fetchReturning(fixture),
    ],
    ["malformed addresses", PROFILE, fetchReturning(malformedAddresses)],
  ])("applies no tuple on %s", async (_case, profile, fetchFunction) => {
    const client = makeClient({ profile, fetchFunction })
    await client.initialize()
    expect(client.getCurrentTuple()).toBeNull()
  })

  it("fetch timeout aborts the request and applies no tuple", async () => {
    let observedSignal: AbortSignal | undefined
    const hanging: FetchFunction = (_url, init) =>
      new Promise((_resolve, reject) => {
        observedSignal = init?.signal ?? undefined
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")))
      })
    const client = makeClient({ fetchFunction: hanging, timeoutMs: 20 })
    await client.initialize()
    expect(observedSignal?.aborted).toBe(true)
    expect(client.getCurrentTuple()).toBeNull()
  })

  it("boot retry: a failed fetch retries and applies without an external trigger", async () => {
    vi.useFakeTimers()
    let attempt = 0
    const flaky: FetchFunction = async () => {
      attempt += 1
      if (attempt < 3) throw new Error("blip")
      return jsonResponse(fixture)
    }
    const client = makeClient({ fetchFunction: flaky })

    await client.initialize()
    expect(client.getCurrentTuple()).toBeNull()

    // Two scheduled retries: the second succeeds.
    await vi.advanceTimersByTimeAsync(10_000)
    await vi.advanceTimersByTimeAsync(10_000)

    expect(attempt).toBe(3)
    expect(client.getCurrentTuple()).not.toBeNull()

    // A tuple is applied, so no further retry fetches.
    await vi.advanceTimersByTimeAsync(600_000)
    expect(attempt).toBe(3)
  })

  it("dispose() cancels pending retries: no further fetch", async () => {
    vi.useFakeTimers()
    let calls = 0
    const failing: FetchFunction = async () => {
      calls += 1
      throw new Error("network down")
    }
    const client = makeClient({ fetchFunction: failing })

    await client.initialize()
    client.dispose()
    await vi.advanceTimersByTimeAsync(600_000)

    expect(calls).toBe(1)
    expect(client.getCurrentTuple()).toBeNull()
  })

  it("dispose() during in-flight fetch ABORTS the request (R14); a late completion does not apply; double-dispose is a no-op", async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    let observedSignal: AbortSignal | undefined
    const gated: FetchFunction = async (_url, init) => {
      observedSignal = init?.signal ?? undefined
      await gate
      return jsonResponse(fixture)
    }
    const client = makeClient({ fetchFunction: gated })

    const initializing = client.initialize()
    await vi.waitFor(() => expect(observedSignal).toBeDefined())
    expect(observedSignal!.aborted).toBe(false)

    client.dispose()
    client.dispose()
    // The in-flight request was actively cancelled, not just ignored.
    expect(observedSignal!.aborted).toBe(true)

    release()
    await initializing

    expect(client.getCurrentTuple()).toBeNull()
  })
})
