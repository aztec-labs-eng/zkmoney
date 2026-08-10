/**
 * /bundler/bundle as the wire sees it: a REAL X-session credential gate whose preimage binds the
 * route-computed userOpHash, over the real op allowlist and real vendor op encoding. The only fake
 * is the injected BundlerService (the upstream Pimlico/self seam). Pins ULT-573: the route echoes
 * only the computed hash, refuses an upstream answer for a different operation, and never submits
 * an op the credential did not bind.
 */
import { createHash } from "node:crypto"
import express, { type Express } from "express"
import { describe, expect, it, vi } from "vitest"
import type { Address, Hex } from "viem"
import {
  buildUserOp,
  dummyR1Signature,
  encodeExecuteBatch,
  encodeUpdateUserL2Address,
} from "@oxide/l1-contracts"

import type { BundlerService, UserOpReceipt } from "../src/services/bundler/bundler_service.js"
import { BUNDLER_BUNDLE_PREIMAGE, createBundlerRouter } from "../src/services/bundler/router.js"
import { serializeUserOp } from "../src/services/userOp.js"
import type { OpAllowlistConfig } from "../src/services/opAllowlist.js"
import { XSessionCredential, subjectForXUser } from "../src/gating/xSessionCredential.js"
import { fakeSessionStore, generateSessionKeys, xSessionHeaders } from "./harness/xSession.js"
import { disabledLimiters } from "./harness/limiters.js"
import { withServer } from "./harness/withServer.js"

const REGISTRY = `0x${"12".repeat(20)}` as Address
const FACTORY = `0x${"44".repeat(20)}` as Address
const SENDER = `0x${"33".repeat(20)}` as Address
const LOCAL_HASH = `0x${"ab".repeat(32)}` as Hex
const REMOTE_HASH = `0x${"cd".repeat(32)}` as Hex
const X_SUBJECT = subjectForXUser("42")

const keys = generateSessionKeys()

const ALLOWLIST: OpAllowlistConfig = {
  registry: REGISTRY,
  factory: FACTORY,
}

/** The single-call update shape opAllowlist sanctions — the op the mobile self-heal submits. */
function updateL2AddressOp() {
  const callData = encodeExecuteBatch([
    {
      target: REGISTRY,
      value: 0n,
      data: encodeUpdateUserL2Address(`0x${"77".repeat(32)}` as Hex, 1_095_927_382n),
    },
  ])
  return buildUserOp({ sender: SENDER, nonce: 0n, callData, signature: dummyR1Signature(0n) })
}

function fakeService(returnedHash: Hex): BundlerService {
  return {
    getInfo: vi.fn(() => ({ service: "bundler", mode: "test" })),
    userOpHash: vi.fn(async () => LOCAL_HASH),
    bundle: vi.fn(async () => ({ userOpHash: returnedHash })),
    getReceipt: vi.fn(async (): Promise<UserOpReceipt | null> => null),
  }
}

function buildApp(service: BundlerService): Express {
  const sessions = fakeSessionStore(X_SUBJECT, keys.jwk)
  const app = express()
  app.use(express.json())
  app.use(
    "/bundler",
    createBundlerRouter(
      service,
      ALLOWLIST,
      { testMode: false, verifiers: [new XSessionCredential(sessions.store as never)] },
      disabledLimiters(),
    ),
  )
  return app
}

/** POSTs the op with a credential bound to `boundHash` — the route only honors its own computed hash. */
function postBundle(
  base: string,
  op: ReturnType<typeof updateL2AddressOp>,
  boundHash: Hex,
): Promise<Response> {
  const clientDataHash = createHash("sha256").update(BUNDLER_BUNDLE_PREIMAGE(boundHash)).digest()
  return fetch(`${base}/bundler/bundle`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...xSessionHeaders(keys.privateKey, 1, clientDataHash),
    },
    body: JSON.stringify({ keyId: X_SUBJECT, userOp: serializeUserOp(op) }),
  })
}

describe("createBundlerRouter", () => {
  it("returns the locally computed userOpHash when the bundler agrees", async () => {
    const service = fakeService(LOCAL_HASH)
    await withServer(buildApp(service), async (base) => {
      const res = await postBundle(base, updateL2AddressOp(), LOCAL_HASH)
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ userOpHash: LOCAL_HASH })
    })
  })

  it("rejects a bundler-returned userOpHash for a different operation", async () => {
    const service = fakeService(REMOTE_HASH)
    await withServer(buildApp(service), async (base) => {
      const res = await postBundle(base, updateL2AddressOp(), LOCAL_HASH)
      expect(res.status).toBe(502)
      expect(await res.json()).toEqual({
        error: "bundler returned userOpHash for a different operation",
      })
      expect(service.bundle).toHaveBeenCalledOnce()
    })
  })

  it("401s a credential bound to a hash other than the route-computed one, before any submit", async () => {
    const service = fakeService(LOCAL_HASH)
    await withServer(buildApp(service), async (base) => {
      const res = await postBundle(base, updateL2AddressOp(), REMOTE_HASH)
      expect(res.status).toBe(401)
      expect(service.bundle).not.toHaveBeenCalled()
    })
  })
})
