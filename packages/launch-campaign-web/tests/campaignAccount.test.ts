import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { recoverAddress, type Hex } from "viem"
import {
  __setCeremonyForTests,
  currentCampaignIdentity,
  reserveName,
} from "../src/registration/campaignAccount"
import { DOMAIN_SIGN_PREIMAGE } from "../src/registration/accountServiceClient"
import {
  composeWireNameHash,
  deriveCampaignBootstrapKey,
  deriveCampaignMsk,
} from "../src/registration/campaignKeys"
import type { PasskeyCeremony } from "../src/registration/passkeyCeremony"

const PRF = new Uint8Array(32).fill(7)
const BOOTSTRAP = deriveCampaignBootstrapKey(deriveCampaignMsk(PRF)).address
const OXIDE_ACCOUNT_PINNED_IN_ACCOUNT_SERVICE_DOMAIN_SERVICE_TEST =
  "0x723d5b12Ed8E61334199BFa29d0CC2B0BCfcd921"
const OXIDE_ACCOUNT = OXIDE_ACCOUNT_PINNED_IN_ACCOUNT_SERVICE_DOMAIN_SERVICE_TEST
const CLAIM = { signature: `0x${"ab".repeat(65)}`, nonce: "1", deadline: "1790000000" }

const ceremony: PasskeyCeremony = {
  create: async () => ({ credentialId: "cred", pubkey: new Uint8Array(64), prfFirst: PRF }),
  assert: async () => ({
    credentialId: "cred",
    prfFirst: PRF,
    signatureDer: new Uint8Array(),
    authenticatorData: new Uint8Array(),
    clientDataJSON: new Uint8Array(),
  }),
}

type Seen = {
  accountQuery?: URLSearchParams
  reserveBody?: Record<string, string>
  reserveHeaders?: Headers
}

function stubFetch(accountResponse: { status: number; body: unknown }): Seen {
  const seen: Seen = {}
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost:3000")
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        })
      if (url.pathname === "/api/auth/get-session") return json({ user: { id: "u1" } })
      if (url.pathname === "/api/registration/account") {
        seen.accountQuery = url.searchParams
        return json(accountResponse.body, accountResponse.status)
      }
      if (url.pathname === "/api/registration/reserve") {
        seen.reserveBody = JSON.parse(String(init?.body))
        seen.reserveHeaders = new Headers(init?.headers)
        return json(CLAIM)
      }
      throw new Error(`unexpected fetch ${url.pathname}`)
    }),
  )
  return seen
}

function installLocalStorage(): void {
  const store = new Map<string, string>()
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
    },
  })
}

beforeEach(() => {
  installLocalStorage()
  __setCeremonyForTests(ceremony)
})
afterEach(() => {
  vi.unstubAllGlobals()
  delete (globalThis as { localStorage?: unknown }).localStorage
})

describe("the identity keeps its key material in memory only", () => {
  it("carries the first-slot candidate and the ceremony time, and persists neither", async () => {
    stubFetch({ status: 200, body: { account: OXIDE_ACCOUNT } })
    expect(currentCampaignIdentity()).toBeUndefined()
    const before = Date.now()
    await reserveName("alice", "oxidestaging.eth", "create")

    const identity = currentCampaignIdentity()
    expect(identity?.candidates).toEqual({ first: deriveCampaignMsk(PRF) })
    expect(identity?.derivedAt).toBeGreaterThanOrEqual(before)
    expect(identity?.derivedAt).toBeLessThanOrEqual(Date.now())

    const hint = JSON.parse(localStorage.getItem("lcw.passkey-hint") ?? "null")
    expect(hint).toEqual({ credentialId: "cred", pubkeyHex: "00".repeat(64) })
  })
})

describe("reserveName binds the claim to the wallet's subject", () => {
  it("reserves under the predicted OxideAccount for the wallet's keyId, never the bootstrap EOA", async () => {
    const seen = stubFetch({ status: 200, body: { account: OXIDE_ACCOUNT } })

    const outcome = await reserveName("alice", "oxidestaging.eth", "create")

    expect(outcome).toEqual({ kind: "reserved", claim: CLAIM })
    expect(seen.accountQuery?.get("bootstrap")).toBe(BOOTSTRAP)
    expect(seen.reserveBody?.keyId).toBe(BOOTSTRAP.toLowerCase())
    expect(seen.reserveBody?.userAddress).toBe(OXIDE_ACCOUNT)
    expect(seen.reserveBody?.userAddress.toLowerCase()).not.toBe(seen.reserveBody?.keyId)
  })

  it("signs the request preimage over the predicted subject with the bootstrap key", async () => {
    const seen = stubFetch({ status: 200, body: { account: OXIDE_ACCOUNT } })
    await reserveName("alice", "oxidestaging.eth", "create")

    const nameHash = composeWireNameHash("alice", "oxidestaging.eth")
    const preimage = DOMAIN_SIGN_PREIMAGE(nameHash, OXIDE_ACCOUNT)
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(preimage))
    const hash = `0x${Buffer.from(digest).toString("hex")}` as Hex
    const signature = seen.reserveHeaders?.get("x-obsidion-bootstrap-signature") as Hex
    expect(await recoverAddress({ hash, signature })).toBe(BOOTSTRAP)
    expect(seen.reserveBody?.nameHash).toBe(nameHash)
  })

  it("asks to retry, and reserves nothing, when the claim server cannot predict the account", async () => {
    const seen = stubFetch({ status: 503, body: { error: "claim server unavailable" } })
    expect(await reserveName("alice", "oxidestaging.eth", "create")).toEqual({
      kind: "retry",
      retryAfterSec: undefined,
    })
    expect(seen.reserveBody).toBeUndefined()
  })

  it("reserves nothing when the predicted account is not an address", async () => {
    const seen = stubFetch({ status: 200, body: { account: "0xnope" } })
    await expect(reserveName("alice", "oxidestaging.eth", "create")).rejects.toThrow(/account/)
    expect(seen.reserveBody).toBeUndefined()
  })
})
