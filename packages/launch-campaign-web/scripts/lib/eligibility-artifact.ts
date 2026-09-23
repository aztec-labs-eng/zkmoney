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
import {
  ELIGIBILITY_ANCHORS,
  ELIGIBILITY_LISTS_ENV,
  ELIGIBILITY_ROOT_HEX,
  ELIGIBILITY_TREE_META,
  resolveEligibilityLists,
  rootHex,
  type EligibilityLists,
} from "../../lib/eligibility/anchor"

const packageDir = join(dirname(fileURLToPath(import.meta.url)), "../..")
const dataDir = join(packageDir, "lib/eligibility/data")

/** Env var naming each category's address list; unset means the committed list of the selected set. */
const LIST_ENV = {
  [ELIGIBLE_ADDRESS_CATEGORY_ID.ZKMONEY_USER]: "ELIGIBILITY_ZKMONEY_ADDRESSES",
  [ELIGIBLE_ADDRESS_CATEGORY_ID.AZTEC_TOKEN_SALE_PARTICIPANT]: "ELIGIBILITY_TOKEN_SALE_ADDRESSES",
} as const

const COMMITTED_LIST: Record<EligibilityLists, Record<EligibleAddressCategoryId, string>> = {
  real: {
    [ELIGIBLE_ADDRESS_CATEGORY_ID.ZKMONEY_USER]: "zkmoney-addresses.txt",
    [ELIGIBLE_ADDRESS_CATEGORY_ID.AZTEC_TOKEN_SALE_PARTICIPANT]: "aztec-token-sale-addresses.txt",
  },
  sample: {
    [ELIGIBLE_ADDRESS_CATEGORY_ID.ZKMONEY_USER]: "zkmoney-addresses.sample.txt",
    [ELIGIBLE_ADDRESS_CATEGORY_ID.AZTEC_TOKEN_SALE_PARTICIPANT]:
      "aztec-token-sale-addresses.sample.txt",
  },
}

export { ELIGIBILITY_TREE_META, ELIGIBILITY_ROOT_HEX, rootHex }

/** Which committed set the env selects: `real` unless `VITE_ELIGIBILITY_LISTS=sample`. */
export function configuredEligibilityLists(env: NodeJS.ProcessEnv = process.env): EligibilityLists {
  return resolveEligibilityLists(env[ELIGIBILITY_LISTS_ENV])
}

/** The anchor the selected set was cut from. */
export function configuredAnchor(env: NodeJS.ProcessEnv = process.env): EligibleAddressTreeMeta {
  return ELIGIBILITY_ANCHORS[configuredEligibilityLists(env)]
}

/** The address list each category is built from: the env var's file, else the committed one. */
export function configuredAddressLists(
  env: NodeJS.ProcessEnv = process.env,
): { category: EligibleAddressCategoryId; file: string }[] {
  const committed = COMMITTED_LIST[configuredEligibilityLists(env)]
  return Object.values(ELIGIBLE_ADDRESS_CATEGORY_ID).map((category) => ({
    category,
    file: env[LIST_ENV[category]]?.trim() || join(dataDir, committed[category]),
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
 * Write the artifact for the selected anchor under `publicDir`. Throws when the configured lists
 * hash to a different root, naming both, since that build would serve leaves no proof can be
 * checked against.
 */
export function writeEligibilityArtifact(
  publicDir: string,
  env: NodeJS.ProcessEnv = process.env,
): { file: string; leafCount: number; bytes: number } {
  const selected = configuredEligibilityLists(env)
  const anchor = ELIGIBILITY_ANCHORS[selected]
  const tree = buildConfiguredTree(env)
  if (tree.root !== anchor.root) {
    const lists = configuredAddressLists(env)
      .map(({ file }) => file)
      .join(", ")
    const built = `${lists} hash to ${tree.root} (${tree.leafCount} leaves)`
    const committed = `the committed ${selected} tree is ${anchor.root} (${anchor.leafCount} leaves)`
    throw new Error(
      `eligibility root mismatch: ${built}, but ${committed}. Point the list env vars at the ` +
        `right files, or regenerate and commit the tree metadata.`,
    )
  }
  const file = join(publicDir, treeArtifactPath(rootHex(tree.root)))
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, tree.leaves)
  return { file, leafCount: tree.leafCount, bytes: tree.leaves.byteLength }
}
