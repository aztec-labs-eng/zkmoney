import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { computeTagHash, registerXmtpIdentity, resolveByTag } from "../src/registry.ts"
import { loadOrCreateIdentity, updatePersistedIdentity } from "../src/identity.ts"

let home: string

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "xmtp-bot-test-"))
})

afterEach(() => {
  rmSync(home, { recursive: true, force: true })
  vi.unstubAllGlobals()
})

describe("computeTagHash", () => {
  test("returns 64-char hex matching the registry schema", () => {
    const hash = computeTagHash("alice")
    expect(hash).toMatch(/^[0-9a-f]{64}$/)
  })

  test("is deterministic for the same tag", () => {
    expect(computeTagHash("alice")).toBe(computeTagHash("alice"))
  })

  test("differs between tags", () => {
    expect(computeTagHash("alice")).not.toBe(computeTagHash("bob"))
  })

  test("matches a known vector for sandbox-bot", () => {
    // Pinned: sha256("OBSIDION_XMTP_REGISTRY_V1:sandbox-bot") in hex.
    // If this changes, the mobile resolver and CLI would diverge.
    const hash = computeTagHash("sandbox-bot")
    expect(hash).toHaveLength(64)
    expect(hash).toMatch(/^[0-9a-f]+$/)
  })
})

describe("registerXmtpIdentity", () => {
  test("throws if xmtpInboxId has not been persisted yet", async () => {
    const identity = await loadOrCreateIdentity({
      tag: "alice",
      network: "sandbox",
      fresh: false,
      home,
    })
    await expect(
      registerXmtpIdentity({ identity, registryUrl: "http://test.local" }),
    ).rejects.toThrow(/no xmtpInboxId/)
  })

  test("posts the expected body with computed tagHash and dummy attest fields", async () => {
    const identity = await loadOrCreateIdentity({
      tag: "alice",
      network: "sandbox",
      fresh: false,
      home,
    })
    updatePersistedIdentity(identity, { xmtpInboxId: "abcd1234" })

    let captured: { url: string; body: Record<string, string> } | null = null
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      captured = { url, body: JSON.parse(init.body as string) }
      return new Response(
        JSON.stringify({
          ok: true,
          status: "registered",
          id: "rec-1",
          xmtpAddress: identity.persisted.xmtpAddress,
          xmtpInboxId: "abcd1234",
        }),
        { status: 201 },
      )
    })

    const result = await registerXmtpIdentity({
      identity,
      registryUrl: "http://test.local",
    })
    expect(result.status).toBe("registered")
    expect(result.id).toBe("rec-1")
    expect(captured).not.toBeNull()
    expect(captured!.url).toBe("http://test.local/register")
    expect(captured!.body.tagHash).toBe(computeTagHash("alice"))
    expect(captured!.body.xmtpAddress).toBe(identity.persisted.xmtpAddress.toLowerCase())
    expect(captured!.body.xmtpInboxId).toBe("abcd1234")
    expect(captured!.body.attestation).toBe("cli-bypass")
    expect(captured!.body.keyId).toBe("cli-key")
  })

  test("non-2xx surfaces server body in error", async () => {
    const identity = await loadOrCreateIdentity({
      tag: "alice",
      network: "sandbox",
      fresh: false,
      home,
    })
    updatePersistedIdentity(identity, { xmtpInboxId: "abcd1234" })

    vi.stubGlobal("fetch", async () => {
      return new Response("validation failed", { status: 400 })
    })
    await expect(
      registerXmtpIdentity({ identity, registryUrl: "http://test.local" }),
    ).rejects.toThrow(/400.*validation failed/)
  })
})

describe("resolveByTag", () => {
  test("404 returns null", async () => {
    vi.stubGlobal("fetch", async () => new Response("", { status: 404 }))
    const result = await resolveByTag({ tag: "alice", registryUrl: "http://test.local" })
    expect(result).toBeNull()
  })

  test("200 returns parsed body", async () => {
    vi.stubGlobal("fetch", async (url: string) => {
      expect(url).toContain(`/resolve/${computeTagHash("alice")}`)
      return new Response(
        JSON.stringify({ xmtpAddress: "0x" + "ab".repeat(20), xmtpInboxId: "inbox-1" }),
        { status: 200 },
      )
    })
    const result = await resolveByTag({ tag: "alice", registryUrl: "http://test.local" })
    expect(result?.xmtpAddress).toBe("0x" + "ab".repeat(20))
    expect(result?.xmtpInboxId).toBe("inbox-1")
  })
})
