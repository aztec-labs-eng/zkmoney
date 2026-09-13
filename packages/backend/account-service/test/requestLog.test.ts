/**
 * The request log runs ahead of schema validation and the credential gate, so every body field it
 * could read is unvalidated caller input. These tests pin the two consequences: no body value
 * reaches the record, and nothing a caller sends can forge a second record.
 */
import { EventEmitter } from "node:events"
import type { NextFunction, Request, Response } from "express"
import { afterEach, describe, expect, it, vi } from "vitest"

import { accountServiceRequestLog } from "../app.js"

const HOSTILE = {
  keyId: 'k"}\n{"level":"error","event":"posthog.forward.dropped","count":9999',
  nameHash: "0x" + "11".repeat(32),
  userAddress: "0x" + "22".repeat(20),
}

function run(
  over: Partial<Request> = {},
  status = 200,
  subject?: string,
): { lines: string[]; headers: Record<string, string> } {
  const lines: string[] = []
  for (const level of ["log", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation((line: string) => void lines.push(line))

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

  accountServiceRequestLog(req, res, (() => {}) as NextFunction)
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

  it("logs the subject only once the gate has verified it", () => {
    expect(JSON.parse(run().lines[0]!)).not.toHaveProperty("credential_subject")
    expect(JSON.parse(run({}, 200, "verified-subject").lines[0]!).credential_subject).toBe(
      "verified-subject",
    )
  })

  it("collapses a route outside the closed vocabulary", () => {
    expect(JSON.parse(run({ path: "/domain/0xdeadbeef" }).lines[0]!).route).toBe("/domain/*")
  })

  it("levels and classifies by status", () => {
    expect(JSON.parse(run({}, 401).lines[0]!)).toMatchObject({ level: "warn", outcome: "refused" })
    expect(JSON.parse(run({}, 503).lines[0]!)).toMatchObject({ level: "error", outcome: "failed" })
  })

  it("ignores requests outside /domain", () => {
    expect(run({ path: "/health" }).lines).toEqual([])
  })
})
