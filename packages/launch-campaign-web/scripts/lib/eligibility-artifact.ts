// Generates the served eligibility artifact into the static build output: the tree's packed sorted
// leaf hashes, in a file named by their root (lib/eligibility/wire.ts `treeArtifactPath`). It lives
// in `public/`, so `vite dev`, a preview and production all serve the same path, and it stays out of
// git — 11 MB of hashes for the real list, rebuilt from the list on every build.
//
// The committed metadata is the trust anchor: the root the API accepts proofs against. Building here
// from a different list than that root was cut from fails the build rather than shipping bytes the
// API would reject every proof against. Rotating the root stays deliberate: re-run
// `pnpm generate:eligibility-tree` and commit the small file.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { toHex } from "viem"
import {
  ELIGIBLE_ADDRESS_CATEGORY_ID,
  type EligibleAddressCategoryId,
} from "../../lib/eligibility/constants"
import {
  buildEligibleAddressTree,
  parseAddressList,
  type EligibleAddressTree,
  type EligibleAddressTreeMeta,
} from "../../lib/eligibility/tree"
import { treeArtifactPath } from "../../lib/eligibility/wire"
import committed from "../../lib/eligibility/data/eligible-addresses-tree.json"

const packageDir = join(dirname(fileURLToPath(import.meta.url)), "../..")
const dataDir = join(packageDir, "lib/eligibility/data")

/** Env var naming each category's address list; unset means the committed sample. */
const LIST_ENV = {
  [ELIGIBLE_ADDRESS_CATEGORY_ID.ZKMONEY_USER]: "ELIGIBILITY_ZKMONEY_ADDRESSES",
  [ELIGIBLE_ADDRESS_CATEGORY_ID.AZTEC_TOKEN_SALE_PARTICIPANT]: "ELIGIBILITY_TOKEN_SALE_ADDRESSES",
} as const

const SAMPLE_LIST = {
  [ELIGIBLE_ADDRESS_CATEGORY_ID.ZKMONEY_USER]: "zkmoney-addresses.sample.txt",
  [ELIGIBLE_ADDRESS_CATEGORY_ID.AZTEC_TOKEN_SALE_PARTICIPANT]:
    "aztec-token-sale-addresses.sample.txt",
} as const

export const ELIGIBILITY_TREE_META = committed as EligibleAddressTreeMeta

/** The address list each category is built from: the env var's file, else the committed sample. */
export function configuredAddressLists(
  env: NodeJS.ProcessEnv = process.env,
): { category: EligibleAddressCategoryId; file: string }[] {
  return Object.values(ELIGIBLE_ADDRESS_CATEGORY_ID).map((category) => ({
    category,
    file: env[LIST_ENV[category]]?.trim() || join(dataDir, SAMPLE_LIST[category]),
  }))
}

/** The tree the configured lists describe. */
export function buildConfiguredTree(env: NodeJS.ProcessEnv = process.env): EligibleAddressTree {
  return buildEligibleAddressTree(
    configuredAddressLists(env).map(({ category, file }) => ({
      category,
      addresses: parseAddressList(readFileSync(file, "utf-8"), file),
    })),
  )
}

/**
 * Write the artifact for the committed root under `publicDir`. Throws when the configured lists
 * hash to a different root, naming both, since that build would serve leaves no proof can be
 * checked against.
 */
export function writeEligibilityArtifact(
  publicDir: string,
  env: NodeJS.ProcessEnv = process.env,
): { file: string; leafCount: number; bytes: number } {
  const tree = buildConfiguredTree(env)
  if (tree.root !== ELIGIBILITY_TREE_META.root) {
    const lists = configuredAddressLists(env)
      .map(({ file }) => file)
      .join(", ")
    throw new Error(
      `eligibility root mismatch: ${lists} hash to ${tree.root} (${tree.leafCount} leaves), but the ` +
        `committed tree is ${ELIGIBILITY_TREE_META.root} (${ELIGIBILITY_TREE_META.leafCount} leaves). ` +
        `Point the list env vars at the right files, or regenerate and commit the tree metadata.`,
    )
  }
  const file = join(publicDir, treeArtifactPath(rootHex(tree.root)))
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, tree.leaves)
  return { file, leafCount: tree.leafCount, bytes: tree.leaves.byteLength }
}

/** The 32-byte hex form the client asks for: identical to GET /api/eligibility/root's answer. */
export function rootHex(root: string): string {
  return toHex(BigInt(root), { size: 32 })
}
