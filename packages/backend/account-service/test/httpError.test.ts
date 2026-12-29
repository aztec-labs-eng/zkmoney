import express from "express"
import { describe, expect, it } from "vitest"

import { respondHttpError } from "../src/httpError.js"
import { PROVIDER_KEY, consoleOutput } from "./harness/failingProvider.js"
import { withServer } from "./harness/withServer.js"

describe("respondHttpError", () => {
  it("answers 500 and logs an unexpected error without its cause chain", async () => {
    const err = new Error("lookup failed", {
      cause: new Error(`POST http://rpc.example/v2/${PROVIDER_KEY} answered 429`),
    })
    const app = express().get("/", (_req, res) => respondHttpError(res, err, "domain/test"))
    let response: { status: number; body: unknown } | undefined
    const logs = await consoleOutput(() =>
      withServer(app, async (base) => {
        const res = await fetch(base)
        response = { status: res.status, body: await res.json() }
      }),
    )
    expect(response).toEqual({ status: 500, body: { error: "internal error" } })
    expect(logs).toBe("[domain/test] error: lookup failed")
  })
})
