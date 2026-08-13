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

async function makeConfig() {
  return await resolveConfig({
    home,
    ensGatewayUrl: "http://test.local:8082",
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
