/**
 * /domain/sign verified-handle name binding (DESIGN.md §3.5): a credential that vouches for a
 * handle may only claim that handle. The binding travels with the handle, not the credential
 * kind; App Attest resolves none and keeps free-form tags.
 */
import { describe, expect, it, vi } from "vitest"
import type { AddressInfo } from "node:net"
import express, { type Express } from "express"

import { createDomainRouter } from "../src/services/domain/router.js"
import { boundNameDigest, composeWireNameHash } from "../src/services/domain/wireNameHash.js"
import { IdentityHasher } from "../src/stores/identityHash.js"
import type { DomainService } from "../src/services/domain/domain_service.js"
import type { CredentialVerifier } from "../src/gating/credential.js"
import { disabledLimiters } from "./harness/limiters.js"

const ENS_DOMAIN = "oxidestaging.eth"
const SUBJECT = "x_test-subject"
const USER_ADDRESS = "0x" + "22".repeat(20)
const HASHER = new IdentityHasher("test-pepper")

/** The digest a session for `handle` would have been minted with. */
function boundNameFor(handle: string): Buffer {
  return boundNameDigest(HASHER, composeWireNameHash(handle, ENS_DOMAIN))
}

function fakeService() {
  return {
    signName: vi.fn(async () => ({ signature: "0xsig", nonce: "1", deadline: "2" })),
  }
}

/** Possession is out of scope here — credentialGate.test.ts owns it. Always verifies. */
function stubVerifier(kind: "x-session" | "app-attest", boundName?: Buffer): CredentialVerifier {
  return {
    kind,
    claims: () => true,
    verifyAndConsume: async () => ({ subject: SUBJECT, boundName }),
  }
}

async function withApp(
  verifier: CredentialVerifier,
  service: ReturnType<typeof fakeService>,
  // No default: an explicit `undefined` must reach the router as-is (a default would swallow it).
  hasher: IdentityHasher | undefined,
  fn: (base: string) => Promise<void>,
): Promise<void> {
  const app: Express = express()
  app.use(express.json())
  app.use(
    "/domain",
    createDomainRouter(
      service as unknown as DomainService,
      { testMode: false, verifiers: [verifier] },
      disabledLimiters(),
      hasher,
    ),
  )
  const server = app.listen(0)
  await new Promise((r) => server.once("listening", r))
  const port = (server.address() as AddressInfo).port
  try {
    await fn(`http://127.0.0.1:${port}`)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

function sign(base: string, nameHash: string) {
  return fetch(`${base}/domain/sign`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ keyId: SUBJECT, nameHash, userAddress: USER_ADDRESS }),
  })
}

describe("/domain/sign verified-handle name binding", () => {
  it("signs the session handle's own nameHash", async () => {
    const service = fakeService()
    await withApp(stubVerifier("x-session", boundNameFor("alice")), service, HASHER, async (base) => {
      const res = await sign(base, composeWireNameHash("alice", ENS_DOMAIN))
      expect(res.status).toBe(200)
      expect(service.signName).toHaveBeenCalledOnce()
    })
  })

  it("accepts an uppercase-hex nameHash for the same handle", async () => {
    const service = fakeService()
    await withApp(stubVerifier("x-session", boundNameFor("alice")), service, HASHER, async (base) => {
      const hash = composeWireNameHash("alice", ENS_DOMAIN)
      const res = await sign(base, `0x${hash.slice(2).toUpperCase()}`)
      expect(res.status).toBe(200)
    })
  })

  it("refuses any other name", async () => {
    const service = fakeService()
    await withApp(stubVerifier("x-session", boundNameFor("alice")), service, HASHER, async (base) => {
      const res = await sign(base, composeWireNameHash("bob", ENS_DOMAIN))
      expect(res.status).toBe(403)
      expect(((await res.json()) as { error: string }).error).toContain("verified X handle")
      expect(service.signName).not.toHaveBeenCalled()
    })
  })

  it("refuses rather than skips when the router has no hasher", async () => {
    const service = fakeService()
    await withApp(stubVerifier("x-session", boundNameFor("alice")), service, undefined, async (base) => {
      const res = await sign(base, composeWireNameHash("alice", ENS_DOMAIN))
      expect(res.status).toBe(403)
      expect(service.signName).not.toHaveBeenCalled()
    })
  })

  it("leaves App-Attest claims unbound — mobile tags stay free-form", async () => {
    const service = fakeService()
    await withApp(stubVerifier("app-attest"), service, HASHER, async (base) => {
      const res = await sign(base, composeWireNameHash("honk-goose", ENS_DOMAIN))
      expect(res.status).toBe(200)
      expect(service.signName).toHaveBeenCalledOnce()
    })
  })
})
