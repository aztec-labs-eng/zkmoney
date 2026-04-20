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

function makeConfig() {
  return resolveConfig({
    home,
    ensGatewayUrl: "http://test.local:8082",
    xmtpRegistryUrl: "http://test.local:5060",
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
        config: makeConfig(),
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
        config: makeConfig(),
      }),
    ).rejects.toThrow(/positive integer/)
  })

  test("rejects non-numeric amountAtomic", async () => {
    await expect(
      runSendBadMetadata({
        tag: "alice",
        recipient: "bob",
        amountAtomic: "abc",
        config: makeConfig(),
      }),
    ).rejects.toThrow(/positive integer/)
  })

  test("surfaces 'tag not found' when registry returns 404", async () => {
    // Pre-create the identity so loadOrCreate doesn't try to do anything weird.
    await loadOrCreateIdentity({ tag: "alice", network: "sandbox", fresh: false, home })

    vi.stubGlobal("fetch", async () => new Response("", { status: 404 }))

    await expect(
      runSendBadMetadata({
        tag: "alice",
        recipient: "ghost",
        amountAtomic: "100",
        config: makeConfig(),
      }),
    ).rejects.toThrow(/not found in xmtp-registry/)
  })
})
