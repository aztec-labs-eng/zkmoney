/**
 * The credential gate's dispatch + subject invariants, with both credentials mounted at once. The
 * properties under test are the ones that let App Attest and X sessions coexist without either
 * weakening the other.
 */
import { describe, expect, it, vi } from "vitest"
import type { AddressInfo } from "node:net"
import { createHash, generateKeyPairSync, sign as signWithKey } from "node:crypto"
import express, { type Express } from "express"

import { requireCredential, type CredentialVerifier } from "../src/gating/credential.js"
import { AppAttestCredential } from "../src/gating/appAttestCredential.js"
import {
  SESSION_COUNTER_HEADER,
  SESSION_HEADER,
  SESSION_SIGNATURE_HEADER,
  XSessionCredential,
  subjectForXUser,
} from "../src/gating/xSessionCredential.js"

const PREIMAGE = (req: express.Request) => `TEST_PREIMAGE:${req.body.nameHash}`

function buildApp(verifiers: CredentialVerifier[], testMode = false): Express {
  const app = express()
  app.use(express.json())
  app.post(
    "/sign",
    requireCredential({ testMode, verifiers, preimage: PREIMAGE }),
    (req, res) => {
      const ctx = req as express.Request & {
        credentialKind?: string
        credentialSubject?: string
        credentialHandle?: string
      }
      res.json({
        ok: true,
        kind: ctx.credentialKind,
        subject: ctx.credentialSubject,
        handle: ctx.credentialHandle,
      })
    },
  )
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

const NAME_HASH = "0x" + "11".repeat(32)

function clientDataHash(nameHash = NAME_HASH): Buffer {
  return createHash("sha256").update(`TEST_PREIMAGE:${nameHash}`).digest()
}

/** An X session store stubbed to one in-memory session, with a real monotonic CAS. */
function fakeSessionStore(subject: string, publicKey: JsonWebKey) {
  let counter = 0
  return {
    store: {
      getSession: vi.fn(async (id: string) =>
        id === "sess-1"
          ? { subject, handle: "alice", publicKey, counter, expiresAt: Date.now() + 60_000 }
          : undefined,
      ),
      advanceCounter: vi.fn(async (id: string, next: number) => {
        if (id !== "sess-1" || next <= counter) return false
        counter = next
        return true
      }),
    },
    get counter() {
      return counter
    },
  }
}

function xSessionHeaders(privateKey: ReturnType<typeof generateKeyPairSync>["privateKey"], counter: number, hash = clientDataHash()) {
  const counterBytes = Buffer.alloc(4)
  counterBytes.writeUInt32BE(counter)
  const signature = signWithKey("sha256", Buffer.concat([hash, counterBytes]), {
    key: privateKey,
    dsaEncoding: "ieee-p1363",
  })
  return {
    [SESSION_HEADER]: "sess-1",
    [SESSION_SIGNATURE_HEADER]: signature.toString("base64url"),
    [SESSION_COUNTER_HEADER]: String(counter),
  }
}

describe("subjectForXUser", () => {
  it("is stable per X account and carries no raw id", () => {
    const subject = subjectForXUser("1234567890")
    expect(subject).toBe(subjectForXUser("1234567890"))
    expect(subject).not.toContain("1234567890")
    // Must satisfy the keyId schema every gated route validates (base64url charset).
    expect(subject).toMatch(/^x_[A-Za-z0-9_-]+$/)
    expect(subject.length).toBeLessThanOrEqual(64)
  })

  it("separates distinct accounts", () => {
    expect(subjectForXUser("1")).not.toBe(subjectForXUser("2"))
  })
})

describe("requireCredential", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
  const jwk = publicKey.export({ format: "jwk" }) as JsonWebKey
  const X_SUBJECT = subjectForXUser("42")

  const appAttest = (subject = "device-key-1") =>
    new AppAttestCredential(
      { verifyAssertion: vi.fn(async () => ({ signCount: 7 })) },
      { advanceCounter: vi.fn(async () => true) },
      () => subject,
    )

  it("dispatches to App Attest on its header and reports the device subject", async () => {
    await withServer(buildApp([appAttest()]), async (base) => {
      const res = await fetch(`${base}/sign`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-app-attest-assertion": "assertion" },
        body: JSON.stringify({ keyId: "device-key-1", nameHash: NAME_HASH }),
      })
      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({ kind: "app-attest", subject: "device-key-1" })
    })
  })

  it("dispatches to the X session on its header, with both credentials mounted", async () => {
    const sessions = fakeSessionStore(X_SUBJECT, jwk)
    const verifiers = [appAttest(), new XSessionCredential(sessions.store as never)]
    await withServer(buildApp(verifiers), async (base) => {
      const res = await fetch(`${base}/sign`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...xSessionHeaders(privateKey, 1) },
        body: JSON.stringify({ keyId: X_SUBJECT, nameHash: NAME_HASH }),
      })
      expect(res.status).toBe(200)
      // The verified handle rides the context so /domain/sign can bind the claimable name to it.
      expect(await res.json()).toMatchObject({
        kind: "x-session",
        subject: X_SUBJECT,
        handle: "alice",
      })
      expect(sessions.counter).toBe(1)
    })
  })

  it("rejects a caller spending a subject its credential does not own", async () => {
    const sessions = fakeSessionStore(X_SUBJECT, jwk)
    const verifiers = [new XSessionCredential(sessions.store as never)]
    await withServer(buildApp(verifiers), async (base) => {
      const res = await fetch(`${base}/sign`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...xSessionHeaders(privateKey, 1) },
        // A different subject's quota — the gate re-derives from the session and must refuse.
        body: JSON.stringify({ keyId: subjectForXUser("someone-else"), nameHash: NAME_HASH }),
      })
      expect(res.status).toBe(401)
      expect((await res.json()).error).toBe("credential subject mismatch")
    })
  })

  it("refuses a signature bound to a different operation", async () => {
    const sessions = fakeSessionStore(X_SUBJECT, jwk)
    const verifiers = [new XSessionCredential(sessions.store as never)]
    await withServer(buildApp(verifiers), async (base) => {
      // Signed over another nameHash's preimage: the per-endpoint binding must catch it.
      const headers = xSessionHeaders(privateKey, 1, clientDataHash("0x" + "99".repeat(32)))
      const res = await fetch(`${base}/sign`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify({ keyId: X_SUBJECT, nameHash: NAME_HASH }),
      })
      expect(res.status).toBe(401)
      expect(sessions.counter).toBe(0)
    })
  })

  it("refuses a replayed counter", async () => {
    const sessions = fakeSessionStore(X_SUBJECT, jwk)
    const verifiers = [new XSessionCredential(sessions.store as never)]
    await withServer(buildApp(verifiers), async (base) => {
      const send = () =>
        fetch(`${base}/sign`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...xSessionHeaders(privateKey, 1) },
          body: JSON.stringify({ keyId: X_SUBJECT, nameHash: NAME_HASH }),
        })
      expect((await send()).status).toBe(200)
      const replay = await send()
      expect(replay.status).toBe(401)
      expect(sessions.counter).toBe(1)
    })
  })

  it("401s when the request carries no credential material at all", async () => {
    await withServer(buildApp([appAttest()]), async (base) => {
      const res = await fetch(`${base}/sign`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keyId: "device-key-1", nameHash: NAME_HASH }),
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
