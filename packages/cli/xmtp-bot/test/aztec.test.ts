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

function makeConfig() {
  return resolveConfig({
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
        amountAtomic: "0",
        config: makeConfig(),
      }),
    ).rejects.toThrow(/positive integer/)

    expect(fetchCalled).toBe(false)
  })

  test("aborts before any on-chain transfer when ens-gateway resolve returns 404", async () => {
    await loadOrCreateIdentity({ tag: "alice", network: "sandbox", fresh: false, home })

    vi.stubGlobal("fetch", async () => new Response("", { status: 404 }))

    await expect(
      runSendPayment({
        tag: "alice",
        recipient: "ghost",
        amountAtomic: "100",
        config: makeConfig(),
      }),
    ).rejects.toThrow(/not found in ens-gateway/)
  })

  test("surfaces 'no xmtp binding' when ens-gateway returns a row without xmtpInboxId", async () => {
    await loadOrCreateIdentity({ tag: "alice", network: "sandbox", fresh: false, home })

    vi.stubGlobal("fetch", async () =>
      new Response(
        JSON.stringify({
          l2Address: "0x" + "11".repeat(32),
          taggingPublicKey: "0x" + "22".repeat(32),
          rollupId: "aztec-sandbox-test",
          xmtpAddress: null,
          xmtpInboxId: null,
        }),
        { status: 200 },
      ),
    )

    await expect(
      runSendPayment({
        tag: "alice",
        recipient: "ghost",
        amountAtomic: "100",
        config: makeConfig(),
      }),
    ).rejects.toThrow(/has no xmtp binding/)
  })
})
