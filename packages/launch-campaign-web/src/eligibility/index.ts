// Front-end eligibility orchestration. The tree's leaf hashes are downloaded once per session from
// this build's own static artifact, then every address check and Merkle path happens locally, so an
// address is never sent to our servers. The API still owns the root it accepts proofs against, and
// the two deploy separately: a root it reports that this build has no leaves for is reported as
// skew, because any proof built here would be rejected. Dev knobs (src/mocks)
// can still force lookup/sign outcomes for UI state testing; the default knob values take the real
// path.

import {
  ELIGIBLE_ADDRESS_CATEGORY_ID,
  type EligibleAddressCategoryId,
} from "../../lib/eligibility/constants"
import { cacheLayers, readCachedLayers, type PackedLayers } from "../../lib/eligibility/layer-cache"
import { EligibilityChecker } from "../../lib/eligibility/local-check"
import type { ProofResult } from "../../lib/eligibility/prover"
import { ELIGIBILITY_ROOT_HEX } from "../../lib/eligibility/anchor"
import { treeArtifactPath, unpackFields } from "../../lib/eligibility/wire"
import { DEV_TOOLS_ENABLED, devKnobs, type RoleId, type SignOutcome } from "../mocks"

// The campaign verifies one role; the token-sale category exists server-side but has no surface.
export const ROLE_CATEGORY: Record<RoleId, EligibleAddressCategoryId> = {
  "past-zk-user": ELIGIBLE_ADDRESS_CATEGORY_ID.ZKMONEY_USER,
}

let checkerPromise: Promise<EligibilityChecker> | null = null

/** Hash the tree's Merkle layers in a worker so the build never janks the UI thread. */
function buildLayersInWorker(leaves: Uint8Array): Promise<PackedLayers> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("../../lib/eligibility/tree-worker.ts", import.meta.url), {
      type: "module",
    })
    worker.onmessage = (event: MessageEvent) => {
      worker.terminate()
      const { ok, layers, error } = event.data
      if (ok) resolve(layers as PackedLayers)
      else reject(new Error(error ?? "tree build failed"))
    }
    worker.onerror = () => {
      worker.terminate()
      reject(new Error("tree worker failed"))
    }
    worker.postMessage(leaves)
  })
}

/**
 * The tree's hashed layers: the device's cache when it holds this root, else a worker build that
 * fills it. Undefined when the build itself failed, leaving the checker to hash inline.
 */
async function loadLayers(root: string, leaves: Uint8Array): Promise<bigint[][] | undefined> {
  const cached = await readCachedLayers(root)
  if (cached) return cached.map(unpackFields)
  const built = await buildLayersInWorker(leaves).catch(() => null)
  if (!built) return undefined
  void cacheLayers(root, built)
  return built.map(unpackFields)
}

/** The server's current trust-anchor root, bypassing every cache. */
async function fetchCurrentRoot(): Promise<string> {
  const res = await fetch("/api/eligibility/root", {
    cache: "no-store",
    headers: { accept: "application/json" },
  })
  if (!res.ok) throw new Error(`eligibility root fetch failed: ${res.status}`)
  const { root } = (await res.json()) as { root: string }
  return root
}

/** The API is on a tree this build has no leaves for, so nothing it proves would be accepted. */
function rootSkew(serverRoot: string): Error {
  return new Error(
    `eligibility root skew: the API accepts proofs against ${serverRoot}, this build serves ` +
      `${ELIGIBILITY_ROOT_HEX}. The front end and the API are deployed from different trees.`,
  )
}

/**
 * The downloaded tree wrapped for local checks; cached for the session, refetched on failure. The
 * artifact is named by this build's own root, so the path always exists; the API's live root is
 * checked first, and cheaply, to avoid pulling megabytes of leaves no proof could use.
 */
export function getChecker(): Promise<EligibilityChecker> {
  if (!checkerPromise) {
    checkerPromise = (async () => {
      const serverRoot = await fetchCurrentRoot()
      if (BigInt(serverRoot) !== BigInt(ELIGIBILITY_ROOT_HEX)) throw rootSkew(serverRoot)
      const res = await fetch(treeArtifactPath(ELIGIBILITY_ROOT_HEX), {
        headers: { accept: "application/octet-stream" },
      })
      if (!res.ok) throw new Error(`eligibility tree download failed: ${res.status}`)
      const leaves = new Uint8Array(await res.arrayBuffer())
      const root = ELIGIBILITY_ROOT_HEX
      return new EligibilityChecker({ root, leaves }, await loadLayers(root, leaves))
    })()
    checkerPromise.catch(() => {
      checkerPromise = null
    })
  }
  return checkerPromise
}

/**
 * getChecker, revalidated against the server's live root: a page kept open across a root rotation
 * would otherwise spend a minute proving against a tree the API no longer accepts. Called right
 * after the wallet signs. A failed root fetch keeps the cached checker, the claim endpoint being
 * the backstop; a root that answers and disagrees is fatal, since only a new front-end deploy
 * carries leaves for it.
 */
export async function ensureFreshChecker(): Promise<EligibilityChecker> {
  const checker = await getChecker()
  const root = await fetchCurrentRoot().catch(() => null)
  if (root === null || BigInt(checker.root) === BigInt(root)) return checker
  checkerPromise = null
  throw rootSkew(root)
}

/**
 * Download the tree and build the checker from the sheet that uses it, off the first paint via an
 * idle callback, so an address pasted a moment later is answered without a network round trip.
 * Only that sheet calls this: the leaf hashes are megabytes at the real list's size, and a visitor
 * who never verifies never fetches them. Failures are swallowed; the first lookup retries via
 * getChecker().
 */
export function prefetchEligibilityTree(): void {
  const whenIdle = (fn: () => void) =>
    "requestIdleCallback" in window ? requestIdleCallback(fn) : setTimeout(fn, 0)
  whenIdle(() => {
    getChecker().catch(() => {})
  })
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** Every role the address is eligible for, checked locally against the downloaded tree. */
export async function lookupEligibleRoles(address: string, flavorRole: RoleId): Promise<RoleId[]> {
  if (DEV_TOOLS_ENABLED && devKnobs.lookup !== "auto") {
    await delay(devKnobs.latencyMs)
    return devKnobs.lookup === "not-found" ? [] : [flavorRole]
  }
  const checker = await getChecker()
  return checker
    .categoriesFor(address)
    .filter((category) => category === ELIGIBLE_ADDRESS_CATEGORY_ID.ZKMONEY_USER)
    .map(() => "past-zk-user" as const)
}

/** Forced signature outcome from the dev knobs, or null for the real flow. */
export function devSignOutcome(): Exclude<SignOutcome, "success"> | null {
  return DEV_TOOLS_ENABLED && devKnobs.sign !== "success" ? devKnobs.sign : null
}

export function devLatency(): Promise<void> {
  return delay(devKnobs.latencyMs * 2)
}

/**
 * Whether a (category, nullifier) pair is already burned, asked right after signing so an
 * already-claimed wallet skips the expensive proving step. Fails open: the claim endpoint
 * re-checks server-side either way.
 */
export async function isNullifierClaimed(
  category: EligibleAddressCategoryId,
  nullifier: string,
): Promise<boolean> {
  try {
    const res = await fetch(
      `/api/eligibility/claimed?category=${category}&nullifier=${nullifier}`,
      { headers: { accept: "application/json" } },
    )
    if (!res.ok) return false
    const { claimed } = (await res.json()) as { claimed: boolean }
    return claimed
  } catch {
    return false
  }
}

// The claim ledger is keyed by a signature-derived nullifier the server never links to an
// address, so an input-time "already claimed" verdict can only come from what this device itself
// learned at signature time. Kept on-device, consistent with "your address stays on your device".
const CLAIMED_ADDRESSES_KEY = "lcw.claimed-addresses"

export function rememberClaimedAddress(address: string): void {
  try {
    const seen = new Set<string>(JSON.parse(localStorage.getItem(CLAIMED_ADDRESSES_KEY) ?? "[]"))
    seen.add(address.toLowerCase())
    localStorage.setItem(CLAIMED_ADDRESSES_KEY, JSON.stringify([...seen]))
  } catch {
    // Best-effort: without it the claimed verdict still surfaces after signing.
  }
}

export function isAddressKnownClaimed(address: string): boolean {
  if (DEV_TOOLS_ENABLED && devKnobs.lookup === "claimed") return true
  try {
    const seen = JSON.parse(localStorage.getItem(CLAIMED_ADDRESSES_KEY) ?? "[]") as string[]
    return seen.includes(address.toLowerCase())
  } catch {
    return false
  }
}

export class SignedOutError extends Error {}

export class ClaimRateLimitedError extends Error {
  constructor(readonly retryAfterSec: number | null) {
    super("claim rejected: 429")
  }
}

/** Submit a generated proof; awarded=false means this (category, nullifier) was already claimed. */
export async function submitClaim(result: ProofResult): Promise<{ awarded: boolean }> {
  const res = await fetch("/api/eligibility/claim", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      proof: result.proof,
      merkleRoot: result.merkleRoot,
      nullifier: result.nullifier,
      category: result.category,
    }),
  })
  if (res.status === 401) throw new SignedOutError(`claim rejected: ${res.status}`)
  if (res.status === 429) {
    const retryAfterSec = Number(res.headers.get("retry-after"))
    throw new ClaimRateLimitedError(retryAfterSec > 0 ? retryAfterSec : null)
  }
  if (!res.ok) throw new Error(`claim rejected: ${res.status}`)
  const data = (await res.json()) as { awarded: boolean }
  return { awarded: data.awarded }
}

/** Roles the signed-in user already claimed (server-side, survives devices). Throws on failure so
 * the caller can tell "no claims" (replace local state) from "couldn't ask" (keep local state). */
export async function fetchClaimedRoles(): Promise<RoleId[]> {
  const res = await fetch("/api/eligibility/claims", { headers: { accept: "application/json" } })
  if (!res.ok) throw new Error(`claims fetch failed: ${res.status}`)
  const { categories } = (await res.json()) as { categories: number[] }
  return categories
    .filter((c) => c === ELIGIBLE_ADDRESS_CATEGORY_ID.ZKMONEY_USER)
    .map(() => "past-zk-user" as const)
}
