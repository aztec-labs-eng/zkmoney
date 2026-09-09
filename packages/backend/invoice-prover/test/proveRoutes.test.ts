/**
 * POST /prove end to end.
 *
 * The case that matters most is the first one: with no circuit configured the service builds the
 * whole witness and then refuses. It does not answer with the amount it just computed on the way
 * past, because a figure this service asserted would look exactly like a proven one to the caller
 * and mean nothing to a verifier.
 */

import { describe, expect, it, afterEach } from "vitest"

import createApp from "../app.js"
import { PUBLIC_INPUT_NAMES } from "../src/witness/circuit.js"
import { withCorpusDns, type CorpusDns } from "./harness/dns.js"
import { fakeProver } from "./harness/fakeProver.js"
import { testConfig } from "./harness/config.js"
import { messageBytes, vector } from "./harness/vectors.js"
import { withServer } from "./harness/withServer.js"

let dns: CorpusDns | null = null

afterEach(() => {
  dns?.restore()
  dns = null
})

const invoice = () => messageBytes(vector("invoice-nine-figures")).toString("base64")

const post = (base: string, body: unknown, token?: string) =>
  fetch(`${base}/prove`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  })

describe("POST /prove", () => {
  it("builds the witness and then refuses when no circuit is configured", async () => {
    dns = withCorpusDns()
    const { app } = createApp(testConfig(), { resolveKey: dns.resolveKey })
    await withServer(app, async (base) => {
      const res = await post(base, { message: invoice() })
      expect(res.status).toBe(503)
      const body = (await res.json()) as Record<string, unknown>
      expect(body.reason).toBe("circuit_unavailable")
      // Nothing that could be mistaken for a result.
      expect(Object.keys(body).sort()).toEqual(["error", "reason"])
    })
  })

  it("returns the proof and its public inputs, named and positional", async () => {
    dns = withCorpusDns()
    const prover = fakeProver()
    const { app } = createApp(testConfig(), { resolveKey: dns.resolveKey, prover })
    await withServer(app, async (base) => {
      const res = await post(base, { message: invoice() })
      expect(res.status).toBe(200)
      const body = (await res.json()) as {
        now: number
        proof: string[]
        publicInputFields: string[]
        publicInputs: Record<string, string>
      }
      expect(body.proof).toEqual(["0x01", "0x02"])
      expect(body.publicInputFields.length).toBe(PUBLIC_INPUT_NAMES.length + 1)
      expect(Object.keys(body.publicInputs)).toEqual(["now", ...PUBLIC_INPUT_NAMES])
      expect(body.publicInputs.now).toBe(body.publicInputFields[0])
      // The clock is the service's, and it is the value the verifier sees.
      expect(Math.abs(body.now - Math.floor(Date.now() / 1000))).toBeLessThan(30)
    })
    expect(prover.seen.length).toBe(1)
  })

  it("refuses a public-input layout that is not this circuit's", async () => {
    dns = withCorpusDns()
    const { app } = createApp(testConfig(), {
      resolveKey: dns.resolveKey,
      prover: fakeProver({ publicInputs: 4 }),
    })
    await withServer(app, async (base) => {
      const res = await post(base, { message: invoice() })
      expect(res.status).toBe(500)
      expect(((await res.json()) as { reason: string }).reason).toBe("public_input_layout")
    })
  })

  it("accepts anchors that agree with the message", async () => {
    dns = withCorpusDns()
    const prover = fakeProver()
    const { app } = createApp(testConfig(), { resolveKey: dns.resolveKey, prover })
    await withServer(app, async (base) => {
      expect((await post(base, { message: invoice() })).status).toBe(200)
      const derived = prover.seen[0]!
      const res = await post(base, {
        message: invoice(),
        anchors: {
          dkimField: derived.dkim.anchors.dkimField,
          fromField: derived.dkim.anchors.fromField,
          sdid: derived.dkim.anchors.sdid,
          fromDomain: derived.dkim.anchors.fromDomain,
          bodyHashIndex: derived.dkim.anchors.bodyHashIndex,
          expiry: derived.dkim.anchors.expiry,
          candidateOffsets: derived.classify.candidateOffsets,
        },
      })
      expect(res.status).toBe(200)
    })
  })

  it("refuses an anchor that points somewhere else, naming the field", async () => {
    dns = withCorpusDns()
    const { app } = createApp(testConfig(), { resolveKey: dns.resolveKey, prover: fakeProver() })
    await withServer(app, async (base) => {
      const res = await post(base, {
        message: invoice(),
        anchors: { sdid: { index: 0, length: 4 } },
      })
      expect(res.status).toBe(409)
      const body = (await res.json()) as { reason: string; field: string }
      expect(body.reason).toBe("anchor_mismatch")
      expect(body.field).toBe("sdid")
    })
  })

  it("refuses a candidate list that is not the whole set", async () => {
    dns = withCorpusDns()
    const prover = fakeProver()
    const { app } = createApp(testConfig(), { resolveKey: dns.resolveKey, prover })
    await withServer(app, async (base) => {
      await post(base, { message: invoice() })
      // Dropping one figure is exactly the move the completeness rule exists to stop.
      const offsets = prover.seen[0]!.classify.candidateOffsets.slice(1)
      const res = await post(base, { message: invoice(), anchors: { candidateOffsets: offsets } })
      expect(res.status).toBe(409)
      expect(((await res.json()) as { field: string }).field).toBe("candidateOffsets")
    })
  })

  it("takes the base64url Gmail hands the scanner", async () => {
    dns = withCorpusDns()
    const { app } = createApp(testConfig(), { resolveKey: dns.resolveKey, prover: fakeProver() })
    await withServer(app, async (base) => {
      const url = messageBytes(vector("invoice-nine-figures")).toString("base64url")
      expect(url).not.toBe(invoice())
      expect((await post(base, { message: url })).status).toBe(200)
    })
  })

  it("rejects a body that is not base64", async () => {
    dns = withCorpusDns()
    const { app } = createApp(testConfig(), { resolveKey: dns.resolveKey })
    await withServer(app, async (base) => {
      const res = await post(base, { message: "not base64 at all !!!" })
      expect(res.status).toBe(400)
      expect(((await res.json()) as { reason: string }).reason).toBe("invalid_message")
    })
  })

  it("rejects a request that is missing the message", async () => {
    dns = withCorpusDns()
    const { app } = createApp(testConfig(), { resolveKey: dns.resolveKey })
    await withServer(app, async (base) => {
      const res = await post(base, { anchors: {} })
      expect(res.status).toBe(400)
      const body = (await res.json()) as { reason: string; details: { field: string }[] }
      expect(body.reason).toBe("invalid_request")
      expect(body.details[0]!.field).toBe("message")
    })
  })
})

describe("the gates in front of proving", () => {
  it("caps the request envelope", async () => {
    dns = withCorpusDns()
    const { app } = createApp(testConfig({ maxRequestBytes: 2048 }), {
      resolveKey: dns.resolveKey,
    })
    await withServer(app, async (base) => {
      const res = await post(base, { message: "A".repeat(8192) })
      expect(res.status).toBe(413)
      expect(((await res.json()) as { reason: string }).reason).toBe("message_too_large")
    })
  })

  it("demands the bearer token off test mode", async () => {
    dns = withCorpusDns()
    const config = testConfig({ IS_TEST_MODE: false, authToken: "prover-token" })
    const { app } = createApp(config, { resolveKey: dns.resolveKey, prover: fakeProver() })
    await withServer(app, async (base) => {
      expect((await post(base, { message: invoice() })).status).toBe(401)
      expect((await post(base, { message: invoice() }, "wrong")).status).toBe(401)
      expect((await post(base, { message: invoice() }, "prover-token")).status).toBe(200)
    })
  })

  it("rate limits per caller", async () => {
    dns = withCorpusDns()
    const config = testConfig({
      IS_TEST_MODE: false,
      authToken: "t",
      rateLimit: { windowMs: 60_000, max: 2 },
    })
    const { app } = createApp(config, { resolveKey: dns.resolveKey, prover: fakeProver() })
    await withServer(app, async (base) => {
      expect((await post(base, { message: invoice() }, "t")).status).toBe(200)
      expect((await post(base, { message: invoice() }, "t")).status).toBe(200)
      const res = await post(base, { message: invoice() }, "t")
      expect(res.status).toBe(429)
      expect(((await res.json()) as { reason: string }).reason).toBe("rate_limited")
    })
  })

  it("refuses a proof when the machine is already busy proving", async () => {
    dns = withCorpusDns()
    const prover = fakeProver({ hold: true })
    const { app } = createApp(testConfig({ maxConcurrentProofs: 1 }), {
      resolveKey: dns.resolveKey,
      prover,
    })
    await withServer(app, async (base) => {
      const first = post(base, { message: invoice() })
      // Let the first request reach the gate before the second arrives.
      await new Promise((r) => setTimeout(r, 150))
      const second = await post(base, { message: invoice() })
      expect(second.status).toBe(429)
      expect(second.headers.get("retry-after")).toBeTruthy()
      expect(((await second.json()) as { reason: string }).reason).toBe("prover_busy")

      prover.release()
      expect((await first).status).toBe(200)
    })
  })

  it("holds the slot of a proof that outran its deadline", async () => {
    dns = withCorpusDns()
    const prover = fakeProver({ hold: true })
    const { app } = createApp(testConfig({ maxConcurrentProofs: 1, proveTimeoutMs: 100 }), {
      resolveKey: dns.resolveKey,
      prover,
    })
    await withServer(app, async (base) => {
      const timedOut = await post(base, { message: invoice() })
      expect(timedOut.status).toBe(504)
      expect(((await timedOut.json()) as { reason: string }).reason).toBe("prove_timeout")

      // The abandoned proof is still on the CPU, so the slot is still spent.
      const next = await post(base, { message: invoice() })
      expect(next.status).toBe(429)
      expect(((await next.json()) as { reason: string }).reason).toBe("prover_busy")

      prover.release()
      await new Promise((r) => setTimeout(r, 50))
      expect((await post(base, { message: invoice() })).status).toBe(200)
    })
  })

  it("freezes proving without a restart", async () => {
    dns = withCorpusDns()
    const { app } = createApp(testConfig({ freeze: true }), {
      resolveKey: dns.resolveKey,
      prover: fakeProver(),
    })
    await withServer(app, async (base) => {
      const res = await post(base, { message: invoice() })
      expect(res.status).toBe(503)
      expect(((await res.json()) as { reason: string }).reason).toBe("frozen")
      // Reads stay live so an operator can look.
      expect((await fetch(`${base}/health`)).status).toBe(200)
    })
  })
})

describe("GET /health", () => {
  it("says whether a circuit is loaded, without saying where it is", async () => {
    const { app } = createApp(testConfig({ circuitArtifactPath: "/opt/secret/zkEmail.json" }))
    await withServer(app, async (base) => {
      const body = (await (await fetch(`${base}/health`)).json()) as Record<string, unknown>
      expect(body.status).toBe("ok")
      expect(body.circuit).toBe("configured")
      expect(JSON.stringify(body)).not.toContain("/opt/secret")
    })
  })
})
