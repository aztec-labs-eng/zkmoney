import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { runSendPayment } from "../src/commands/sendPayment.ts"
import { resolveConfig } from "../src/config.ts"
import { loadOrCreateIdentity } from "../src/identity.ts"

let home: string

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "xmtp-bot-test-"))
})

afterEach(() => {
  rmSync(home, { recursive: true, force: true })
  vi.unstubAllGlobals()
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

// `getOrCreateWallet` and `transferToTag` are end-to-end against the sandbox
// (real PXE bootstrap, real on-chain tx). They're exercised manually with
// `aztec start --local-network` running. Unit tests cover the orchestration
// guards before any network call.
describe("runSendPayment guards", () => {
  test("rejects amountAtomic <= 0 before any network call", async () => {
    let fetchCalled = false
    vi.stubGlobal("fetch", async () => {
      fetchCalled = true
      return new Response("", { status: 200 })
    })

    await expect(
      runSendPayment({
        tag: "alice",
        recipient: "bob",
        amount: "0",
        config: await makeConfig(),
      }),
    ).rejects.toThrow(/positive number/)

    expect(fetchCalled).toBe(false)
  })

  test("aborts before any on-chain transfer when the recipient resolves nowhere", async () => {
    await loadOrCreateIdentity({ tag: "alice", network: "sandbox", fresh: false, home })

    // No contact-store entry, and the Registry path's manifest fetch fails —
    // resolution must throw before any wallet bootstrap or transfer.
    vi.stubGlobal("fetch", async () => new Response("", { status: 404 }))

    await expect(
      runSendPayment({
        tag: "alice",
        recipient: "ghost",
        amount: "100",
        config: await makeConfig(),
      }),
    ).rejects.toThrow()
  })
})
