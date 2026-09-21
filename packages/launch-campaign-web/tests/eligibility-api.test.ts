import { describe, expect, it } from "vitest"
import { privateKeyToAccount } from "viem/accounts"
import { toHex, type Hex } from "viem"
import { createTestBackend, signInWithSiwe, type TestBackend } from "./helpers"
import { ELIGIBLE_ADDRESS_CATEGORY_ID, SIGN_MESSAGE } from "../lib/eligibility/constants"
import { EligibilityChecker } from "../lib/eligibility/local-check"
import { buildEligibilityInputs } from "../lib/eligibility/prover/inputs"
import { eligibilityNullifier } from "../lib/eligibility/prover/nullifier"
import { proveEligibility } from "../lib/eligibility/prover/prove"
import { treeLeafBytes, type EligibleAddressTreeJson } from "../lib/eligibility/tree"
import { FIELD_BYTES } from "../lib/eligibility/wire"
import treeJson from "../lib/eligibility/data/eligible-addresses-tree.json"
import { ELIGIBILITY_ROOT, insertClaim } from "../src/api/eligibility"

// In both sample category lists, so one signature can claim category 1 and category 2.
const account = privateKeyToAccount(`0x${"11".repeat(32)}`)
const tree = treeJson as EligibleAddressTreeJson
const checker = new EligibilityChecker({ root: tree.root, leaves: treeLeafBytes(tree) })

async function proveClaim(signature: Hex, category: 1 | 2) {
  const { inputs, merkleRoot } = await buildEligibilityInputs({ signature, category, checker })
  const { proof } = await proveEligibility(inputs)
  return { proof, merkleRoot, nullifier: eligibilityNullifier(signature), category }
}

async function signedInBackend(): Promise<{ backend: TestBackend; cookie: string }> {
  const backend = await createTestBackend()
  const jar = await signInWithSiwe(backend)
  return { backend, cookie: jar.header() }
}

function postClaim(backend: TestBackend, cookie: string, body: unknown) {
  return backend.handler(
    new Request(`${backend.baseURL}/api/eligibility/claim`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify(body),
    }),
  )
}

describe("GET /api/eligibility/tree", () => {
  it("serves the leaf hashes the claim endpoint's root is built from, without auth", async () => {
    const backend = await createTestBackend()
    const res = await backend.handler(new Request(`${backend.baseURL}/api/eligibility/tree`))
    expect(res.status).toBe(200)
    expect(res.headers.get("content-type")).toBe("application/octet-stream")
    const leaves = new Uint8Array(await res.arrayBuffer())

    // Packed field elements and nothing else: no address is on the wire.
    expect(leaves.byteLength).toBe(tree.leafCount * FIELD_BYTES)
    // The served bytes must rebuild the one root the claim endpoint accepts, and answer for an
    // address the client never sent.
    const served = new EligibilityChecker({ root: ELIGIBILITY_ROOT, leaves })
    expect(served.root).toBe(checker.root)
    expect(toHex(BigInt(tree.root), { size: 32 })).toBe(ELIGIBILITY_ROOT)
    expect(served.categoriesFor(account.address)).toEqual([1, 2])
  })
})

describe("GET /api/eligibility/root", () => {
  it("serves the live trust-anchor root, uncached", async () => {
    const backend = await createTestBackend()
    const res = await backend.handler(new Request(`${backend.baseURL}/api/eligibility/root`))
    expect(res.status).toBe(200)
    expect(res.headers.get("cache-control")).toBe("no-store")
    expect(await res.json()).toEqual({ root: checker.root })
  })
})

describe("GET /api/eligibility/claimed", () => {
  const claimedUrl = (backend: TestBackend, query: string) =>
    new Request(`${backend.baseURL}/api/eligibility/claimed?${query}`)

  it("answers the burned state of a pair without running the verifier", async () => {
    const { backend, cookie } = await signedInBackend()
    const nullifier = toHex(42n, { size: 32 })
    const ask = async (query: string) => {
      const res = await backend.handler(
        new Request(`${backend.baseURL}/api/eligibility/claimed?${query}`, {
          headers: { cookie },
        }),
      )
      expect(res.status).toBe(200)
      return (await res.json()) as { claimed: boolean }
    }

    expect(await ask(`category=1&nullifier=${nullifier}`)).toEqual({ claimed: false })

    const { id: userId } = backend.db.database.prepare('SELECT id FROM "user"').get() as {
      id: string
    }
    await insertClaim(backend.db, {
      userId,
      category: 1,
      nullifier,
      merkleRoot: checker.root,
      proof: "0x00",
    })

    expect(await ask(`category=1&nullifier=${nullifier}`)).toEqual({ claimed: true })
    // Non-canonical hex resolves to the same field value.
    expect(await ask(`category=1&nullifier=0x2a`)).toEqual({ claimed: true })
    // The pair is category-scoped.
    expect(await ask(`category=2&nullifier=${nullifier}`)).toEqual({ claimed: false })
  })

  it("rejects without a session and on malformed params", async () => {
    const backend = await createTestBackend()
    expect((await backend.handler(claimedUrl(backend, "category=1&nullifier=0x01"))).status).toBe(
      401,
    )
    const { backend: signedIn, cookie } = await signedInBackend()
    const bad = await signedIn.handler(
      new Request(`${signedIn.baseURL}/api/eligibility/claimed?category=9&nullifier=0x01`, {
        headers: { cookie },
      }),
    )
    expect(bad.status).toBe(400)
  })
})

describe("POST /api/eligibility/claim", () => {
  it("rejects without a session", async () => {
    const backend = await createTestBackend()
    const res = await postClaim(backend, "", {
      proof: "0x00",
      merkleRoot: checker.root,
      nullifier: "0x01",
      category: 1,
    })
    expect(res.status).toBe(401)
  })

  it("verifies, awards once per (category, nullifier), and lists claims", async () => {
    const { backend, cookie } = await signedInBackend()
    const signature = (await account.signMessage({ message: SIGN_MESSAGE })) as Hex

    const userFlags = () =>
      backend.db.database
        .prepare('SELECT past_zkmoney_user, aztec_token_sale_participant FROM "user"')
        .get() as { past_zkmoney_user: number; aztec_token_sale_participant: number }
    expect(userFlags()).toEqual({ past_zkmoney_user: 0, aztec_token_sale_participant: 0 })
    const rewardTypes = () =>
      (
        backend.db.database
          .prepare('SELECT type_id FROM "reward_action" ORDER BY type_id')
          .all() as { type_id: string }[]
      ).map((r) => r.type_id)

    const claim1 = await proveClaim(signature, ELIGIBLE_ADDRESS_CATEGORY_ID.ZKMONEY_USER)
    const first = await postClaim(backend, cookie, claim1)
    expect(first.status).toBe(200)
    expect(await first.json()).toEqual({ awarded: true })

    // An awarded category-1 claim marks the user a past zk.money user, and only that, plus the
    // matching reward action.
    expect(userFlags()).toEqual({ past_zkmoney_user: 1, aztec_token_sale_participant: 0 })
    expect(rewardTypes()).toEqual(["past-zkmoney-user"])

    // Same proof again: still verifies, awards nothing (nullifier burned for category 1).
    const replay = await postClaim(backend, cookie, claim1)
    expect(replay.status).toBe(200)
    expect(await replay.json()).toEqual({ awarded: false })
    expect(userFlags()).toEqual({ past_zkmoney_user: 1, aztec_token_sale_participant: 0 })
    expect(rewardTypes()).toEqual(["past-zkmoney-user"])

    // The same wallet claims its other category with a second proof; the nullifier is the same
    // but (category 2, nullifier) is fresh.
    const claim2 = await proveClaim(
      signature,
      ELIGIBLE_ADDRESS_CATEGORY_ID.AZTEC_TOKEN_SALE_PARTICIPANT,
    )
    const second = await postClaim(backend, cookie, claim2)
    expect(second.status).toBe(200)
    expect(await second.json()).toEqual({ awarded: true })
    expect(userFlags()).toEqual({ past_zkmoney_user: 1, aztec_token_sale_participant: 1 })
    expect(rewardTypes()).toEqual(["aztec-token-sale-participant", "past-zkmoney-user"])

    const claims = await backend.handler(
      new Request(`${backend.baseURL}/api/eligibility/claims`, { headers: { cookie } }),
    )
    expect(claims.status).toBe(200)
    expect(((await claims.json()) as { categories: number[] }).categories.sort()).toEqual([1, 2])

    // DB rows link claims to the user; the address never appears anywhere.
    const rows = backend.db.database
      .prepare('SELECT category, nullifier, proof FROM "eligibility_claim"')
      .all() as { category: number; nullifier: string; proof: string }[]
    expect(rows).toHaveLength(2)
    for (const row of rows) {
      expect(row.nullifier).toBe(eligibilityNullifier(signature))
      expect(JSON.stringify(row).toLowerCase()).not.toContain(
        account.address.slice(2).toLowerCase(),
      )
    }
  }, 300_000)

  it("rejects a stale or unknown merkle root without verifying", async () => {
    const { backend, cookie } = await signedInBackend()
    const res = await postClaim(backend, cookie, {
      proof: "0x00",
      merkleRoot: toHex(123n, { size: 32 }),
      nullifier: "0x01",
      category: 1,
    })
    expect(res.status).toBe(400)
  })

  it("rejects a tampered proof", async () => {
    const { backend, cookie } = await signedInBackend()
    const signature = (await account.signMessage({ message: SIGN_MESSAGE })) as Hex
    const claim = await proveClaim(signature, ELIGIBLE_ADDRESS_CATEGORY_ID.ZKMONEY_USER)
    // Flip the last byte of the proof.
    const tampered = claim.proof.slice(0, -2) + (claim.proof.endsWith("00") ? "01" : "00")
    const res = await postClaim(backend, cookie, { ...claim, proof: tampered })
    expect(res.status).toBe(400)
  }, 300_000)

  it("rejects a claim for a category the proof does not cover", async () => {
    const { backend, cookie } = await signedInBackend()
    const signature = (await account.signMessage({ message: SIGN_MESSAGE })) as Hex
    const claim = await proveClaim(signature, ELIGIBLE_ADDRESS_CATEGORY_ID.ZKMONEY_USER)
    const res = await postClaim(backend, cookie, { ...claim, category: 2 })
    expect(res.status).toBe(400)
  }, 300_000)
})
