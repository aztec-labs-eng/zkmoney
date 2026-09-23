// The committed trust anchor: the root the API accepts proofs against, in the one form the build
// names the artifact by and the client asks for it by. The front end and the API deploy
// separately, so the client derives its download path from THIS root, never from the API's answer:
// a build can only ask for the file it shipped, and a disagreement between the two roots is
// reported as skew instead of a 404 on a path nothing wrote.
//
// Two anchors are committed. `real` is cut from the real address lists and is what every deploy
// serves. `sample` is cut from the twenty-address sample lists (well-known dev keys), so tests and a
// local dev server prove eligibility in seconds instead of hashing 349k leaves; a production build
// refuses it (vite.config.ts).

import { toHex } from "viem"
import real from "./data/eligible-addresses-tree.json"
import sample from "./data/eligible-addresses-tree.sample.json"
import type { EligibleAddressTreeMeta } from "./tree"

export type EligibilityLists = "real" | "sample"

/** The one switch, read by the build, the API and the client alike. Unset means `real`. */
export const ELIGIBILITY_LISTS_ENV = "VITE_ELIGIBILITY_LISTS"

export const ELIGIBILITY_ANCHORS: Record<EligibilityLists, EligibleAddressTreeMeta> = {
  real: real as EligibleAddressTreeMeta,
  sample: sample as EligibleAddressTreeMeta,
}

export function resolveEligibilityLists(value: string | undefined): EligibilityLists {
  if (value === undefined || value === "" || value === "real") return "real"
  if (value === "sample") return "sample"
  throw new Error(
    `${ELIGIBILITY_LISTS_ENV} must be "real" or "sample" (got ${JSON.stringify(value)})`,
  )
}

/** 32-byte hex, the form GET /api/eligibility/root answers with. */
export function rootHex(root: string): string {
  return toHex(BigInt(root), { size: 32 })
}

// Vite inlines the client's value; node (the API, vitest, the build scripts) reads process.env,
// which the dev API entry fills from .env and vitest from test.env, so every side sees one value.
function configuredValue(): string | undefined {
  const viaVite =
    typeof import.meta.env !== "undefined" ? import.meta.env.VITE_ELIGIBILITY_LISTS : undefined
  if (viaVite !== undefined) return viaVite
  return typeof process !== "undefined" ? process.env[ELIGIBILITY_LISTS_ENV] : undefined
}

export const ELIGIBILITY_LISTS: EligibilityLists = resolveEligibilityLists(configuredValue())

export const ELIGIBILITY_TREE_META: EligibleAddressTreeMeta = ELIGIBILITY_ANCHORS[ELIGIBILITY_LISTS]

export const ELIGIBILITY_ROOT_HEX = rootHex(ELIGIBILITY_TREE_META.root)
