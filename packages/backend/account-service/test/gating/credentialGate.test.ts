/**
 * The credential gate's dispatch + subject invariants against the bootstrap-key credential — the
 * sole credential this tier accepts.
 */
import { describe, expect, it, vi } from "vitest"
import express, { type Express } from "express"
import { privateKeyToAccount } from "viem/accounts"
import type { Hex } from "viem"

import { requireCredential, type CredentialVerifier } from "../../src/gating/credential.js"
import {
  BOOTSTRAP_SIGNATURE_HEADER,
  BootstrapKeyCredential,
} from "../../src/gating/bootstrapKeyCredential.js"
import { CredentialStoreUnavailable } from "../../src/stores/storeUnavailable.js"
import { withServer } from "../harness/withServer.js"

const PREIMAGE = (req: express.Request) => `TEST_PREIMAGE:${req.body.nameHash}`

function buildApp(verifiers: CredentialVerifier[], testMode = false): Express {
  const app = express()
  app.use(express.json())
  app.post("/sign", requireCredential({ testMode, verifiers, preimage: PREIMAGE }), (req, res) => {
    const ctx = req as express.Request & { credentialKind?: string; credentialSubject?: string }
    res.json({ ok: true, kind: ctx.credentialKind, subject: ctx.credentialSubject })
  })
  return app
}

const NAME_HASH = "0x" + "11".repeat(32)
const account = privateKeyToAccount(`0x${"42".repeat(32)}` as Hex)

describe("requireCredential — an unreachable store is not a bad credential", () => {
  /** A verifier whose material check passes but whose backing store is down. */
  const withDeadStore = (): CredentialVerifier => ({
    kind: "bootstrap-key",
    claims: () => true,
    verifyAndConsume: vi.fn(async () => {
      throw new CredentialStoreUnavailable("policy lookup", new Error("pool timeout"))
    }),
  })

  it("answers 503 with a backoff when the credential's store is down", async () => {
    await withServer(buildApp([withDeadStore()]), async (base) => {
      const res = await fetch(`${base}/sign`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keyId: "device-key-1", nameHash: NAME_HASH }),
      })
      expect(res.status).toBe(503)
      expect((await res.json()).error).toBe("credential store unavailable")
      expect(Number(res.headers.get("Retry-After"))).toBeGreaterThan(0)
    })
  })

  it("keeps the 503 body distinguishable from the no-verifier-configured 503", async () => {
    await withServer(buildApp([]), async (base) => {
      const res = await fetch(`${base}/sign`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keyId: "k", nameHash: NAME_HASH }),
      })
      expect(res.status).toBe(503)
      expect((await res.json()).error).toBe("no credential verifier configured")
    })
  })

  it("still answers 401 for a credential that genuinely failed to verify, store or no store", async () => {
    await withServer(buildApp([new BootstrapKeyCredential()]), async (base) => {
      const res = await fetch(`${base}/sign`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          [BOOTSTRAP_SIGNATURE_HEADER]: "0xnotasignature",
        },
        body: JSON.stringify({ keyId: account.address.toLowerCase(), nameHash: NAME_HASH }),
      })
      expect(res.status).toBe(401)
      expect(res.headers.get("Retry-After")).toBeNull()
    })
  })
})
