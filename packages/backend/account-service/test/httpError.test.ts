import express from "express"
import type { Address } from "viem"
import { describe, expect, it } from "vitest"

import { createAccountNamedReader } from "../src/clients.js"
import { respondHttpError } from "../src/httpError.js"
import { PROVIDER_KEY, consoleOutput, failedProviderRead } from "./harness/failingProvider.js"
import { withServer } from "./harness/withServer.js"

const REGISTRY = `0x${"11".repeat(20)}` as Address
const ACCOUNT = `0x${"22".repeat(20)}` as Address

describe("respondHttpError", () => {
  it.each([
    {
      name: "a failed provider read",
      error: () =>
        failedProviderRead((client) => createAccountNamedReader(client, REGISTRY)(ACCOUNT)),
    },
    {
      name: "an error whose cause quotes the keyed URL",
      error: async () =>
        new Error("lookup failed", {
          cause: new Error(`POST http://rpc.example/v2/${PROVIDER_KEY} answered 429`),
        }),
    },
  ])("answers 500 and logs $name without the provider key", async ({ error }) => {
    const err = await error()
    const app = express().get("/", (_req, res) => respondHttpError(res, err, "domain/test"))
    let response: { status: number; body: unknown } | undefined
    const logs = await consoleOutput(() =>
      withServer(app, async (base) => {
        const res = await fetch(base)
        response = { status: res.status, body: await res.json() }
      }),
    )
    expect(response).toEqual({ status: 500, body: { error: "internal error" } })
    expect(logs).toMatch(/^\[domain\/test\] error: \S/)
    expect(logs).not.toContain(PROVIDER_KEY)
  })
})
