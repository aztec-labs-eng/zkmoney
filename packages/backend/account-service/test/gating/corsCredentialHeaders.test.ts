/**
 * The CORS preflight must allow every header a `CredentialVerifier` reads. A browser refuses to send
 * a custom header the preflight omits, so an incomplete `Access-Control-Allow-Headers` blocks the
 * request before the gate ever runs — the credential is never presented and the failure looks like
 * a client bug. The same set is whitelisted on the CloudFront origin-request policy.
 */
import { describe, expect, it } from "vitest"
import cors from "cors"
import express, { type Express } from "express"

import { CREDENTIAL_HEADERS } from "../../src/gating/credential.js"
import { BOOTSTRAP_SIGNATURE_HEADER } from "../../src/gating/bootstrapKeyCredential.js"
import { withServer } from "../harness/withServer.js"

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
  app.post("/domain/sign", (_req, res) => res.json({ ok: true }))
  return app
}

describe("CORS credential headers", () => {
  it("names the bootstrap-key signature header", () => {
    expect([...CREDENTIAL_HEADERS]).toEqual(expect.arrayContaining([BOOTSTRAP_SIGNATURE_HEADER]))
  })

  it("allows the header on preflight", async () => {
    await withServer(corsApp(), async (base) => {
      const res = await fetch(`${base}/domain/sign`, {
        method: "OPTIONS",
        headers: {
          "Origin": "https://wallet.example",
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers": `content-type,${BOOTSTRAP_SIGNATURE_HEADER}`,
        },
      })
      expect(res.status).toBe(204)

      // cors() echoes the configured list; a browser matches it case-insensitively.
      const allowed = (res.headers.get("access-control-allow-headers") ?? "")
        .split(",")
        .map((h) => h.trim().toLowerCase())
      expect(allowed).toContain(BOOTSTRAP_SIGNATURE_HEADER.toLowerCase())
    })
  })
})
