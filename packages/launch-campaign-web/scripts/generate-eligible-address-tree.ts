// Build the eligible-address Merkle tree from the two category address lists.
//
//   pnpm generate:eligibility-tree \
//     --zkmoney-addresses zkmoney_addresses.txt \
//     --aztec-token-sale-addresses aztec_token_sale_addresses.txt \
//     --output-merkle-tree eligible_addresses_merkle_tree.json
//
// Inputs are one-address-per-line text files (blank lines and # comments allowed). The output JSON
// (lib/eligibility/tree.ts `EligibleAddressTreeJson`) holds the root and the sorted leaf hashes,
// base64-packed; GET /api/eligibility/tree serves those hashes as raw bytes and the latest
// generated root is the only one the backend considers valid for proving.

import { readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { ELIGIBLE_ADDRESS_CATEGORY_ID, TREE_DEPTH } from "../lib/eligibility/constants"
import { buildEligibleAddressTree, parseAddressList } from "../lib/eligibility/tree"
import { FIELD_BYTES } from "../lib/eligibility/wire"

const FLAGS = [
  "--zkmoney-addresses",
  "--aztec-token-sale-addresses",
  "--output-merkle-tree",
] as const

function parseArgs(argv: string[]): Record<(typeof FLAGS)[number], string> {
  const values: Partial<Record<(typeof FLAGS)[number], string>> = {}
  for (let i = 0; i < argv.length; i++) {
    const flag = FLAGS.find((f) => f === argv[i])
    if (!flag) throw new Error(`unknown argument: ${argv[i]}`)
    const value = argv[i + 1]
    if (value === undefined || value.startsWith("--")) throw new Error(`${flag} needs a value`)
    values[flag] = value
    i++
  }
  for (const flag of FLAGS) {
    if (!values[flag]) throw new Error(`missing required ${flag} <file>`)
  }
  return values as Record<(typeof FLAGS)[number], string>
}

// Resolve paths against the directory pnpm was invoked from, not the package dir the script runs in.
const baseDir = process.env.INIT_CWD ?? process.cwd()

function main() {
  const args = parseArgs(process.argv.slice(2))
  const zkmoneyFile = resolve(baseDir, args["--zkmoney-addresses"])
  const saleFile = resolve(baseDir, args["--aztec-token-sale-addresses"])
  const outputFile = resolve(baseDir, args["--output-merkle-tree"])

  const tree = buildEligibleAddressTree([
    {
      category: ELIGIBLE_ADDRESS_CATEGORY_ID.ZKMONEY_USER,
      addresses: parseAddressList(readFileSync(zkmoneyFile, "utf-8"), zkmoneyFile),
    },
    {
      category: ELIGIBLE_ADDRESS_CATEGORY_ID.AZTEC_TOKEN_SALE_PARTICIPANT,
      addresses: parseAddressList(readFileSync(saleFile, "utf-8"), saleFile),
    },
  ])

  writeFileSync(outputFile, JSON.stringify(tree, null, 2) + "\n")
  const served = (tree.leafCount * FIELD_BYTES) / 1e6
  console.log(`Built tree: ${tree.leafCount} leaves, depth ${TREE_DEPTH}.`)
  console.log(`Root: ${tree.root}`)
  console.log(`Client download: ${served.toFixed(1)} MB of leaf hashes.`)
  console.log(`Wrote ${outputFile}`)
}

try {
  main()
} catch (e) {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
}
