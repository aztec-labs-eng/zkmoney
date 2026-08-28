import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { runSendBadMetadata } from "../src/commands/sendBadMetadata.ts"
import { resolveConfig } from "../src/config.ts"
import { loadOrCreateIdentity } from "../src/identity.ts"

let home: string

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "xmtp-bot-test-"))
})

afterEach(() => {
  rmSync(home, { recursive: true, force: true })
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const PROFILE_DOC = {
  profileId: "sandbox",
  network: "sandbox",
  publishedAt: "2026-08-01T10:00:00.000Z",
  shared: { l1ChainId: 31337, xmtpEnv: "local", rollupVersion: "1" },
  current: "0.0.1",
  versions: {
    "0.0.1": {
      schemaVersion: "1",
      deployedAt: "2026-08-01T10:00:00.000Z",
      nodeUrl: "http://localhost:8080",
      l1RpcUrl: "http://localhost:8545",
      accountServiceUrl: "http://localhost:5060",
      zkmoneyApiUrl: "http://localhost:5070",
      paylinkDomain: "http://localhost:3000",
      oxide: {
        manifestUrl: "http://localhost:8083/oxide/sandbox.json",
        stack: "v5",
        expectedEntryTimestamp: "2026-08-01T09:00:00.000Z",
      },
      contracts: { accountFactory: { address: `0x${"a".repeat(40)}` } },
    },
  },
}

/** Injected fetch for the profile alone — the global-fetch stubs below stay observable. */
const profileFetch = (async () =>
  new Response(JSON.stringify(PROFILE_DOC), {
    status: 200,
    headers: { "content-type": "application/json" },
  })) as unknown as typeof fetch

async function makeConfig() {
  return await resolveConfig({
    home,
    configProfileUrl: "https://config.example/profiles/sandbox.json",
    fetchImpl: profileFetch,
    ensGatewayUrl: "http://test.local:8099",
    aztecNodeUrl: "http://test.local:8080",
    xmtpEnv: "dev",
    network: "sandbox",
    rollupId: "aztec-sandbox-test",
  })
}

describe("runSendBadMetadata", () => {
  test("rejects amountAtomic <= 0 before any network call", async () => {
    let fetchCalled = false
    vi.stubGlobal("fetch", async () => {
      fetchCalled = true
      return new Response("", { status: 200 })
    })

    await expect(
      runSendBadMetadata({
        tag: "alice",
        recipient: "bob",
        amountAtomic: "0",
        config: await makeConfig(),
      }),
    ).rejects.toThrow(/positive integer/)

    expect(fetchCalled).toBe(false)
  })

  test("rejects negative amountAtomic", async () => {
    await expect(
      runSendBadMetadata({
        tag: "alice",
        recipient: "bob",
        amountAtomic: "-100",
        config: await makeConfig(),
      }),
    ).rejects.toThrow(/positive integer/)
  })

  test("rejects non-numeric amountAtomic", async () => {
    await expect(
      runSendBadMetadata({
        tag: "alice",
        recipient: "bob",
        amountAtomic: "abc",
        config: await makeConfig(),
      }),
    ).rejects.toThrow(/positive integer/)
  })

  test("aborts when the recipient resolves nowhere (no contact, Registry unreachable)", async () => {
    // Pre-create the identity so loadOrCreate doesn't try to do anything weird.
    await loadOrCreateIdentity({ tag: "alice", network: "sandbox", fresh: false, home })

    vi.stubGlobal("fetch", async () => new Response("", { status: 404 }))

    await expect(
      runSendBadMetadata({
        tag: "alice",
        recipient: "ghost",
        amountAtomic: "100",
        config: await makeConfig(),
      }),
    ).rejects.toThrow()
  })
})
