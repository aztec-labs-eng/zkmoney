/**
 * The request log runs ahead of schema validation and the credential gate, so every body field it
 * could read is unvalidated caller input. These tests pin the two consequences: no body value
 * reaches the record, and nothing a caller sends can forge a second record.
 */
import { EventEmitter } from "node:events"
import type { NextFunction, Request, Response } from "express"
import { afterEach, describe, expect, it, vi } from "vitest"

import { createApp, createAccountServiceRequestLog } from "../../app.js"
import { IdentityHasher } from "../../src/stores/identityHash.js"
import { domainOnlyConfig } from "../harness/config.js"
import { withServer } from "../harness/withServer.js"

const HOSTILE = {
  keyId: 'k"}\n{"level":"error","event":"posthog.forward.dropped","count":9999',
  nameHash: "0x" + "11".repeat(32),
  userAddress: "0x" + "22".repeat(20),
}

const requestLog = createAccountServiceRequestLog(new IdentityHasher("request-log-test-pepper"))

function captureLines(): string[] {
  const lines: string[] = []
  for (const level of ["log", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation((line: string) => void lines.push(line))
  return lines
}

function run(
  over: Partial<Request> = {},
  status = 200,
  subject?: string,
): { lines: string[]; headers: Record<string, string> } {
  const lines = captureLines()

  const headers: Record<string, string> = {}
  const res = Object.assign(new EventEmitter(), {
    statusCode: status,
    setHeader: (name: string, value: string) => void (headers[name] = value),
  }) as unknown as Response
  const req = {
    path: "/domain/sign",
    method: "POST",
    body: HOSTILE,
    credentialSubject: subject,
    ...over,
  } as unknown as Request

  requestLog(req, res, (() => {}) as NextFunction)
  ;(res as unknown as EventEmitter).emit("finish")
  return { lines, headers }
}

afterEach(() => vi.restoreAllMocks())

describe("account-service request log", () => {
  it("records the route, not any caller-supplied body field", () => {
    const { lines } = run()
    expect(lines).toHaveLength(1)
    const record = JSON.parse(lines[0]!)
    expect(record).toMatchObject({
      service: "account-service",
      event: "http.request.completed",
      route: "/domain/sign",
      method: "POST",
      status: 200,
      outcome: "succeeded",
    })
    for (const value of Object.values(HOSTILE)) expect(lines[0]).not.toContain(value)
    expect(record).not.toHaveProperty("keyId")
    expect(record).not.toHaveProperty("nameHash")
    expect(record).not.toHaveProperty("userAddress")
  })

  it("cannot be made to emit a second record by a crafted body", () => {
    const { lines } = run()
    expect(lines[0]!.split("\n")).toHaveLength(1)
    expect(JSON.parse(lines[0]!)).not.toHaveProperty("count")
  })

  it("returns the request id it logged, so support can quote it", () => {
    const { lines, headers } = run()
    expect(JSON.parse(lines[0]!).request_id).toBe(headers["X-Request-ID"])
    expect(headers["X-Request-ID"]).toMatch(/^[0-9a-f-]{36}$/)
  })

  it("mints a fresh request id per request", () => {
    expect(JSON.parse(run().lines[0]!).request_id).not.toBe(JSON.parse(run().lines[0]!).request_id)
  })

  it("logs a stable keyed digest only once the gate has verified the subject", () => {
    const subject = `0x${"33".repeat(20)}`
    const absent = JSON.parse(run().lines[0]!)
    const first = run({}, 200, subject)
    const second = run({}, 200, subject)
    const other = run({}, 200, `0x${"44".repeat(20)}`)

    expect(absent).not.toHaveProperty("credential_subject_digest")
    expect(first.lines[0]).not.toContain(subject)
    const firstRecord = JSON.parse(first.lines[0]!)
    expect(firstRecord).not.toHaveProperty("credential_subject")
    expect(firstRecord.credential_subject_digest).toMatch(/^[0-9a-f]{64}$/)
    expect(firstRecord.credential_subject_digest).toBe(
      JSON.parse(second.lines[0]!).credential_subject_digest,
    )
    expect(firstRecord.credential_subject_digest).not.toBe(
      JSON.parse(other.lines[0]!).credential_subject_digest,
    )
  })

  it("collapses a route outside the closed vocabulary", () => {
    expect(JSON.parse(run({ path: "/domain/0xdeadbeef" }).lines[0]!).route).toBe("/domain/*")
  })

  it("labels a golden ticket redemption by its own route, with nothing off its body", () => {
    const { lines } = run({ path: "/domain/golden-ticket", body: { ...HOSTILE, proof: "0xabcd" } })
    const record = JSON.parse(lines[0]!)
    expect(record.route).toBe("/domain/golden-ticket")
    expect(lines[0]).not.toContain("0xabcd")
    for (const value of Object.values(HOSTILE)) expect(lines[0]).not.toContain(value)
  })

  it("labels a draw by its own route, with nothing off its body", () => {
    const { lines } = run({ path: "/domain/draw", body: { ensDomain: "hostile.example.eth" } })
    expect(JSON.parse(lines[0]!).route).toBe("/domain/draw")
    expect(lines[0]).not.toContain("hostile.example.eth")
  })

  it("canonicalizes case variants that Express routes successfully", async () => {
    const lines = captureLines()
    const { app, shutdown } = await createApp(domainOnlyConfig())
    try {
      await withServer(app, async (base) => {
        expect((await fetch(`${base}/DOMAIN/INFO`)).status).toBe(200)
      })
    } finally {
      await shutdown()
    }

    expect(lines).toHaveLength(1)
    expect(JSON.parse(lines[0]!)).toMatchObject({ route: "/domain/info", status: 200 })
  })

  it("logs malformed JSON rejected by the body parser", async () => {
    const lines = captureLines()
    const { app, shutdown } = await createApp(domainOnlyConfig())
    try {
      await withServer(app, async (base) => {
        const response = await fetch(`${base}/domain/sign`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{",
        })
        expect(response.status).toBe(400)
        expect(response.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/)
      })
    } finally {
      await shutdown()
    }

    expect(lines).toHaveLength(1)
    expect(JSON.parse(lines[0]!)).toMatchObject({
      level: "warn",
      event: "http.request.completed",
      route: "/domain/sign",
      status: 400,
      outcome: "refused",
    })
  })

  it("levels and classifies by status", () => {
    expect(JSON.parse(run({}, 401).lines[0]!)).toMatchObject({ level: "warn", outcome: "refused" })
    expect(JSON.parse(run({}, 503).lines[0]!)).toMatchObject({ level: "error", outcome: "failed" })
  })

  it("ignores requests outside /domain", () => {
    expect(run({ path: "/health" }).lines).toEqual([])
  })
})
