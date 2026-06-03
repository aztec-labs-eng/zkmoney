import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Schnorr, SchnorrSignature } from "@aztec/foundation/crypto/schnorr"
import { Point } from "@aztec/foundation/curves/grumpkin"
import { computeRegisterMessage as serverComputeRegisterMessage } from "../../../backend/ens-gateway/src/utils/schnorrAuth.ts"
import { loadOrCreateIdentity } from "../src/identity.ts"
import {
  computeRegisterMessage,
  getDepositStatus,
  registerTag,
  requestDepositAddress,
  resolveTag,
} from "../src/ens.ts"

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
    const xmtp = "0x" + "33".repeat(20)
    expect(computeRegisterMessage(tag, l2, pk, xmtp).toString("hex")).toBe(
      serverComputeRegisterMessage(tag, l2, pk, xmtp).toString("hex"),
    )
  })

  test("lowercases l2Address, taggingPublicKey, and xmtpAddress", () => {
    const tag = "alice"
    const l2Lower = "0x" + "ab".repeat(32)
    const l2Upper = "0x" + "AB".repeat(32)
    const pk = "0x" + "cd".repeat(32)
    const xmtpLower = "0x" + "ef".repeat(20)
    const xmtpUpper = "0x" + "EF".repeat(20)
    expect(computeRegisterMessage(tag, l2Upper, pk, xmtpUpper).toString("hex")).toBe(
      computeRegisterMessage(tag, l2Lower, pk, xmtpLower).toString("hex"),
    )
  })

  test("differs when xmtpAddress differs", () => {
    const tag = "alice"
    const l2 = "0x" + "11".repeat(32)
    const pk = "0x" + "22".repeat(32)
    const xmtpA = "0x" + "aa".repeat(20)
    const xmtpB = "0x" + "bb".repeat(20)
    expect(computeRegisterMessage(tag, l2, pk, xmtpA).toString("hex")).not.toBe(
      computeRegisterMessage(tag, l2, pk, xmtpB).toString("hex"),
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
    expect(body.xmtpAddress).toBe(identity.persisted.xmtpAddress)
    expect(body.spendingPublicKey).toMatch(/^0x0[23][0-9a-f]{64}$/)
    expect(body.viewingKeyNodeXpriv).toMatch(/^xprv/)
    expect(body.refundBasePublicKey).toMatch(/^0x0[23][0-9a-f]{64}$/)
    expect(body.stealthSignature).toMatch(/^0x[0-9a-f]{130}$/)
    expect(body.signature).toMatch(/^0x[0-9a-f]+$/)

    // Verify the signature against the canonical message + persisted public key
    // using the same Schnorr implementation the server uses.
    const msg = computeRegisterMessage(
      body.tag,
      body.l2Address,
      body.taggingPublicKey,
      body.xmtpAddress,
    )
    const sig = SchnorrSignature.fromString(body.signature)
    const pubKey = Point.fromString(body.taggingPublicKey)
    const valid = await new Schnorr().verifySignature(msg, pubKey, sig)
    expect(valid).toBe(true)
  })

  test("409 response is treated as an ownership conflict", async () => {
    const identity = await loadOrCreateIdentity({
      tag: "alice",
      network: "sandbox",
      fresh: false,
      home,
    })
    vi.stubGlobal("fetch", async () => {
      return new Response(JSON.stringify({ error: "tag already taken" }), { status: 409 })
    })
    await expect(
      registerTag({
        identity,
        l2Address: "0x" + "33".repeat(32),
        rollupId: "test-rollup",
        gatewayUrl: "http://test.local",
      }),
    ).rejects.toThrow(/409.*tag already taken/)
  })

  test("non-2xx surfaces server body in error", async () => {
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

describe("deposit helpers", () => {
  test("requestDepositAddress calls the gateway tag endpoint", async () => {
    vi.stubGlobal("fetch", async (url: string) => {
      expect(url).toBe("http://test.local/deposit-address/alice")
      return new Response(JSON.stringify({ depositAddress: "0x" + "11".repeat(20) }), {
        status: 200,
      })
    })

    const result = await requestDepositAddress({
      tag: "alice",
      gatewayUrl: "http://test.local/",
    })
    expect(result.depositAddress).toBe("0x" + "11".repeat(20))
  })

  test("requestDepositAddress surfaces non-2xx bodies", async () => {
    vi.stubGlobal("fetch", async () => new Response("missing stealth keys", { status: 404 }))
    await expect(
      requestDepositAddress({ tag: "alice", gatewayUrl: "http://test.local" }),
    ).rejects.toThrow(/404.*missing stealth keys/)
  })

  test("getDepositStatus returns gateway phase payload", async () => {
    const depositAddress = ("0x" + "11".repeat(20)) as `0x${string}`
    vi.stubGlobal("fetch", async (url: string) => {
      expect(url).toBe(`http://test.local/deposit-status/${depositAddress}`)
      return new Response(
        JSON.stringify({
          depositAddress,
          phase: "claiming",
          jobId: "job-1",
        }),
        { status: 200 },
      )
    })

    const status = await getDepositStatus({
      depositAddress,
      gatewayUrl: "http://test.local",
    })
    expect(status.phase).toBe("claiming")
    expect(status.jobId).toBe("job-1")
  })
})

describe("resolveTag", () => {
  test("404 returns null", async () => {
    vi.stubGlobal("fetch", async () => new Response("", { status: 404 }))
    const result = await resolveTag({
      tag: "ghost",
      rollupId: "test-rollup",
      gatewayUrl: "http://test.local",
    })
    expect(result).toBeNull()
  })

  test("200 returns the full identity bundle, normalizing missing xmtpAddress", async () => {
    vi.stubGlobal("fetch", async (url: string) => {
      expect(url).toContain("/resolve-l2/alice")
      expect(url).toContain("rollup=test-rollup")
      return new Response(
        JSON.stringify({
          l2Address: "0x" + "aa".repeat(32),
          taggingPublicKey: "0x" + "bb".repeat(32),
          rollupId: "test-rollup",
          xmtpAddress: "0x" + "cc".repeat(20),
        }),
        { status: 200 },
      )
    })
    const result = await resolveTag({
      tag: "alice",
      rollupId: "test-rollup",
      gatewayUrl: "http://test.local",
    })
    expect(result).not.toBeNull()
    expect(result!.l2Address).toBe("0x" + "aa".repeat(32))
    expect(result!.xmtpAddress).toBe("0x" + "cc".repeat(20))
  })

  test("legacy row with null xmtpAddress resolves without throwing", async () => {
    vi.stubGlobal("fetch", async () => {
      return new Response(
        JSON.stringify({
          l2Address: "0x" + "aa".repeat(32),
          taggingPublicKey: "0x" + "bb".repeat(32),
          rollupId: "test-rollup",
          xmtpAddress: null,
        }),
        { status: 200 },
      )
    })
    const result = await resolveTag({
      tag: "old",
      rollupId: "test-rollup",
      gatewayUrl: "http://test.local",
    })
    expect(result).not.toBeNull()
    expect(result!.xmtpAddress).toBeNull()
  })
})
