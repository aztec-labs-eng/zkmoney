/**
 * The credential gate's dispatch + subject invariants against the bootstrap-key credential — the
 * sole credential this tier accepts.
 */
import { describe, expect, it, vi } from "vitest"
import { createHash } from "node:crypto"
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

function clientDataHash(nameHash = NAME_HASH): Buffer {
  return createHash("sha256").update(`TEST_PREIMAGE:${nameHash}`).digest()
}

async function bootstrapHeaders(hash: Buffer): Promise<Record<string, string>> {
  const signature = await account.sign({ hash: `0x${hash.toString("hex")}` as Hex })
  return { [BOOTSTRAP_SIGNATURE_HEADER]: signature }
}

describe("requireCredential — bootstrap-key", () => {
  it("dispatches on its header and reports the recovered address as subject", async () => {
    await withServer(buildApp([new BootstrapKeyCredential()]), async (base) => {
      const res = await fetch(`${base}/sign`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(await bootstrapHeaders(clientDataHash())),
        },
        body: JSON.stringify({ keyId: account.address.toLowerCase(), nameHash: NAME_HASH }),
      })
      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({
        kind: "bootstrap-key",
        subject: account.address.toLowerCase(),
      })
    })
  })

  it("rejects a caller declaring a keyId its signature does not recover to", async () => {
    await withServer(buildApp([new BootstrapKeyCredential()]), async (base) => {
      const res = await fetch(`${base}/sign`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(await bootstrapHeaders(clientDataHash())),
        },
        body: JSON.stringify({ keyId: "0x" + "99".repeat(20), nameHash: NAME_HASH }),
      })
      expect(res.status).toBe(401)
      expect((await res.json()).error).toBe("credential subject mismatch")
    })
  })

  it("refuses a signature bound to a different operation", async () => {
    await withServer(buildApp([new BootstrapKeyCredential()]), async (base) => {
      // Signed over another nameHash's preimage: the per-endpoint binding must catch it — the
      // recovered address won't be the signer's, so it fails the declared-subject check.
      const headers = await bootstrapHeaders(clientDataHash("0x" + "99".repeat(32)))
      const res = await fetch(`${base}/sign`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify({ keyId: account.address.toLowerCase(), nameHash: NAME_HASH }),
      })
      expect(res.status).toBe(401)
    })
  })

  it("401s when the request carries no credential material at all", async () => {
    await withServer(buildApp([new BootstrapKeyCredential()]), async (base) => {
      const res = await fetch(`${base}/sign`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keyId: account.address.toLowerCase(), nameHash: NAME_HASH }),
      })
      expect(res.status).toBe(401)
      expect((await res.json()).error).toBe("missing credentials")
    })
  })

  it("503s rather than passing through when no credential is configured", async () => {
    await withServer(buildApp([]), async (base) => {
      const res = await fetch(`${base}/sign`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keyId: "k", nameHash: NAME_HASH }),
      })
      expect(res.status).toBe(503)
    })
  })

  it("is a pass-through under testMode, which is what sandbox and the e2e rely on", async () => {
    await withServer(buildApp([], true), async (base) => {
      const res = await fetch(`${base}/sign`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keyId: "k", nameHash: NAME_HASH }),
      })
      expect(res.status).toBe(200)
    })
  })
})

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
