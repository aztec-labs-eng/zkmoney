/**
 * The CORS preflight must allow every header a `CredentialVerifier` reads. A browser refuses to send
 * a custom header the preflight omits, so an incomplete `Access-Control-Allow-Headers` blocks the
 * request before the gate ever runs — the credential is never presented and the failure looks like
 * a client bug. The same set is whitelisted on the CloudFront origin-request policy.
 */
import { describe, expect, it } from "vitest"
import type { AddressInfo } from "node:net"
import cors from "cors"
import express, { type Express } from "express"

import { CREDENTIAL_HEADERS } from "../src/gating/credential.js"
import { ASSERTION_HEADER } from "../src/gating/appAttestCredential.js"
import {
  SESSION_COUNTER_HEADER,
  SESSION_HEADER,
  SESSION_SIGNATURE_HEADER,
} from "../src/gating/xSessionCredential.js"

/** Mirrors createApp()'s cors() options; app.ts is not importable without a live config + DB. */
function corsApp(): Express {
  const app = express()
  app.use(
    cors({
      credentials: true,
      origin: true,
      methods: ["GET", "POST", "PUT", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization", ...CREDENTIAL_HEADERS],
      optionsSuccessStatus: 204,
    }),
  )
  app.post("/bundler/deploy", (_req, res) => res.json({ ok: true }))
  return app
}

async function withServer(app: Express, fn: (base: string) => Promise<void>): Promise<void> {
  const server = app.listen(0)
  await new Promise((r) => server.once("listening", r))
  const port = (server.address() as AddressInfo).port
  try {
    await fn(`http://127.0.0.1:${port}`)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

describe("CORS credential headers", () => {
  it("names every credential header the verifiers read", () => {
    expect([...CREDENTIAL_HEADERS]).toEqual(
      expect.arrayContaining([
        ASSERTION_HEADER,
        SESSION_HEADER,
        SESSION_SIGNATURE_HEADER,
        SESSION_COUNTER_HEADER,
      ]),
    )
  })

  it("allows the whole X-session trio on preflight, not just app-attest", async () => {
    await withServer(corsApp(), async (base) => {
      const requested = [
        "content-type",
        SESSION_HEADER,
        SESSION_SIGNATURE_HEADER,
        SESSION_COUNTER_HEADER,
      ]
      const res = await fetch(`${base}/bundler/deploy`, {
        method: "OPTIONS",
        headers: {
          "Origin": "https://wallet.example",
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers": requested.join(","),
        },
      })
      expect(res.status).toBe(204)

      // cors() echoes the configured list; a browser matches it case-insensitively.
      const allowed = (res.headers.get("access-control-allow-headers") ?? "")
        .split(",")
        .map((h) => h.trim().toLowerCase())
      for (const header of requested) expect(allowed).toContain(header.toLowerCase())
    })
  })
})
