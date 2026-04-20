import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { runSendPayment } from "../src/commands/sendPayment.ts"
import { resolveConfig } from "../src/config.ts"
import { loadOrCreateIdentity } from "../src/identity.ts"
import { computeTagHash } from "../src/registry.ts"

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
    xmtpRegistryUrl: "http://test.local:5060",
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

  test("aborts when xmtp-registry resolve returns 404", async () => {
    await loadOrCreateIdentity({ tag: "alice", network: "sandbox", fresh: false, home })

    vi.stubGlobal("fetch", async (url: string) => {
      if (url.includes("/resolve/")) return new Response("", { status: 404 })
      return new Response("", { status: 500 })
    })

    await expect(
      runSendPayment({
        tag: "alice",
        recipient: "ghost",
        amountAtomic: "100",
        config: makeConfig(),
      }),
    ).rejects.toThrow(/not found in xmtp-registry/)
  })

  test("aborts before any on-chain transfer when ens-gateway resolve returns 404", async () => {
    await loadOrCreateIdentity({ tag: "alice", network: "sandbox", fresh: false, home })

    vi.stubGlobal("fetch", async (url: string) => {
      if (url.includes("test.local:5060/resolve/" + computeTagHash("ghost"))) {
        return new Response(
          JSON.stringify({ xmtpAddress: "0x" + "ab".repeat(20), xmtpInboxId: "inbox-1" }),
          { status: 200 },
        )
      }
      if (url.includes("test.local:8082/resolve/")) {
        return new Response("", { status: 404 })
      }
      return new Response("", { status: 500 })
    })

    await expect(
      runSendPayment({
        tag: "alice",
        recipient: "ghost",
        amountAtomic: "100",
        config: makeConfig(),
      }),
    ).rejects.toThrow(/not found in ens-gateway/)
  })
})
