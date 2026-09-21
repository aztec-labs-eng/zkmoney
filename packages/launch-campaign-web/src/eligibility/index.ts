// Front-end eligibility orchestration. The tree's leaf hashes are downloaded once per session from
// the backend (the leaves of the tree the server verifies against), then every address check and
// Merkle path happens locally, so an address is never sent to our servers. Dev knobs (src/mocks)
// can still force lookup/sign outcomes for UI state testing; the default knob values take the real
// path.

import {
  ELIGIBLE_ADDRESS_CATEGORY_ID,
  type EligibleAddressCategoryId,
} from "../../lib/eligibility/constants"
import { cacheLayers, readCachedLayers, type PackedLayers } from "../../lib/eligibility/layer-cache"
import { EligibilityChecker } from "../../lib/eligibility/local-check"
import type { ProofResult } from "../../lib/eligibility/prover"
import { unpackFields } from "../../lib/eligibility/wire"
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

/**
 * The downloaded tree wrapped for local checks; cached for the session, refetched on failure.
 * The uncacheable root is fetched first and keys the tree URL, so a reload after a root rotation
 * can never revive a stale cached tree.
 */
export function getChecker(): Promise<EligibilityChecker> {
  if (!checkerPromise) {
    checkerPromise = (async () => {
      const root = await fetchCurrentRoot()
      const res = await fetch(`/api/eligibility/tree?root=${encodeURIComponent(root)}`, {
        headers: { accept: "application/octet-stream" },
      })
      if (!res.ok) throw new Error(`eligibility tree download failed: ${res.status}`)
      const leaves = new Uint8Array(await res.arrayBuffer())
      return new EligibilityChecker({ root, leaves }, await loadLayers(root, leaves))
    })()
    checkerPromise.catch(() => {
      checkerPromise = null
    })
  }
  return checkerPromise
}

/**
 * getChecker, revalidated against the server's live root: a page kept open across a tree
 * deployment would otherwise prove against the old root all session and have every submission
 * rejected. Called right after the wallet signs (proving is about to spend a minute; make it
 * count). A failed root fetch keeps the cached checker: the claim endpoint is the backstop.
 */
export async function ensureFreshChecker(): Promise<EligibilityChecker> {
  const checker = await getChecker()
  const root = await fetchCurrentRoot().catch(() => null)
  if (root === null || BigInt(checker.root) === BigInt(root)) return checker
  checkerPromise = null
  return getChecker()
}

/**
 * Download the tree and build the checker as soon as the app starts (off the first paint via
 * idle callback), so opening a verify modal answers address checks instantly and visibly without
 * any network round trip. Failures are swallowed; the first lookup retries via getChecker().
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
