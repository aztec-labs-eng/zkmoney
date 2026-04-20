import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Schnorr, SchnorrSignature } from "@aztec/foundation/crypto/schnorr"
import { Point } from "@aztec/foundation/curves/grumpkin"
import { computeRegisterMessage as serverComputeRegisterMessage } from "../../../backend/ens-gateway/src/utils/schnorrAuth.ts"
import { loadOrCreateIdentity } from "../src/identity.ts"
import { computeRegisterMessage, registerTag } from "../src/ens.ts"

let home: string

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "xmtp-bot-test-"))
})

afterEach(() => {
  rmSync(home, { recursive: true, force: true })
  vi.unstubAllGlobals()
})

describe("computeRegisterMessage", () => {
  test("produces the same hash as ens-gateway's computeRegisterMessage", () => {
    const tag = "alice"
    const l2 = "0x" + "11".repeat(32)
    const pk = "0x" + "22".repeat(32)
    expect(computeRegisterMessage(tag, l2, pk).toString("hex")).toBe(
      serverComputeRegisterMessage(tag, l2, pk).toString("hex"),
    )
  })

  test("lowercases l2Address and taggingPublicKey", () => {
    const tag = "alice"
    const l2Lower = "0x" + "ab".repeat(32)
    const l2Upper = "0x" + "AB".repeat(32)
    const pk = "0x" + "cd".repeat(32)
    expect(computeRegisterMessage(tag, l2Upper, pk).toString("hex")).toBe(
      computeRegisterMessage(tag, l2Lower, pk).toString("hex"),
    )
  })
})

describe("registerTag (signature verification)", () => {
  test("produces a Schnorr signature that the gateway's verifier accepts", async () => {
    const identity = await loadOrCreateIdentity({
      tag: "alice",
      network: "sandbox",
      fresh: false,
      home,
    })
    const l2Address = "0x" + "33".repeat(32)
    const rollupId = "test-rollup"

    let captured: { body: unknown; url: string } | null = null
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      captured = { url, body: JSON.parse(init.body as string) }
      return new Response(JSON.stringify({ ok: true }), { status: 201 })
    })

    const result = await registerTag({
      identity,
      l2Address,
      rollupId,
      gatewayUrl: "http://test.local",
    })
    expect(result.status).toBe("registered")
    expect(captured).not.toBeNull()
    expect(captured!.url).toBe("http://test.local/register-tag")

    const body = captured!.body as Record<string, string>
    expect(body.tag).toBe("alice")
    expect(body.l2Address).toBe(l2Address.toLowerCase())
    expect(body.taggingPublicKey).toBe(identity.persisted.taggingPublicKey)
    expect(body.rollupId).toBe(rollupId)
    expect(body.signature).toMatch(/^0x[0-9a-f]+$/)

    // Verify the signature against the canonical message + persisted public key
    // using the same Schnorr implementation the server uses.
    const msg = computeRegisterMessage(body.tag, body.l2Address, body.taggingPublicKey)
    const sig = SchnorrSignature.fromString(body.signature)
    const pubKey = Point.fromString(body.taggingPublicKey)
    const valid = await new Schnorr().verifySignature(msg, pubKey, sig)
    expect(valid).toBe(true)
  })

  test("409 response is treated as already-registered", async () => {
    const identity = await loadOrCreateIdentity({
      tag: "alice",
      network: "sandbox",
      fresh: false,
      home,
    })
    vi.stubGlobal("fetch", async () => {
      return new Response(JSON.stringify({ error: "tag already taken" }), { status: 409 })
    })
    const result = await registerTag({
      identity,
      l2Address: "0x" + "33".repeat(32),
      rollupId: "test-rollup",
      gatewayUrl: "http://test.local",
    })
    expect(result.status).toBe("already-registered")
  })

  test("non-2xx, non-409 surfaces server body in error", async () => {
    const identity = await loadOrCreateIdentity({
      tag: "alice",
      network: "sandbox",
      fresh: false,
      home,
    })
    vi.stubGlobal("fetch", async () => {
      return new Response("invalid signature format", { status: 400 })
    })
    await expect(
      registerTag({
        identity,
        l2Address: "0x" + "33".repeat(32),
        rollupId: "test-rollup",
        gatewayUrl: "http://test.local",
      }),
    ).rejects.toThrow(/400.*invalid signature format/)
  })
})
