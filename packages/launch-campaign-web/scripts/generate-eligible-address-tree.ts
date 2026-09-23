// Build the eligible-address Merkle tree from the two category address lists.
//
//   pnpm generate:eligibility-tree \
//     --zkmoney-addresses zkmoney_addresses.txt \
//     --aztec-token-sale-addresses aztec_token_sale_addresses.txt \
//     --output-merkle-tree eligible_addresses_merkle_tree.json
//
// Inputs are one-address-per-line text files (blank lines and # comments allowed). The output JSON
// (lib/eligibility/tree.ts `EligibleAddressTreeMeta`) is the trust anchor and nothing more: the root
// the backend accepts proofs against, plus the shape that produced it. The leaf hashes themselves are
// generated into the static build output on every build (scripts/lib/eligibility-artifact.ts), from
// the lists the ELIGIBILITY_*_ADDRESSES variables name — point those at the same files used here, or
// the build stops on the root mismatch.

import { readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { ELIGIBLE_ADDRESS_CATEGORY_ID, TREE_DEPTH } from "../lib/eligibility/constants"
import { buildEligibleAddressTree, parseAddressList } from "../lib/eligibility/tree"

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

  const { leaves, ...meta } = buildEligibleAddressTree([
    {
      category: ELIGIBLE_ADDRESS_CATEGORY_ID.ZKMONEY_USER,
      addresses: parseAddressList(readFileSync(zkmoneyFile, "utf-8"), zkmoneyFile),
    },
    {
      category: ELIGIBLE_ADDRESS_CATEGORY_ID.AZTEC_TOKEN_SALE_PARTICIPANT,
      addresses: parseAddressList(readFileSync(saleFile, "utf-8"), saleFile),
    },
  ])

  writeFileSync(outputFile, JSON.stringify(meta, null, 2) + "\n")
  console.log(`Built tree: ${meta.leafCount} leaves, depth ${TREE_DEPTH}.`)
  console.log(`Root: ${meta.root}`)
  console.log(`Client download: ${(leaves.byteLength / 1e6).toFixed(1)} MB of leaf hashes.`)
  console.log(`Wrote ${outputFile}`)
}

try {
  main()
} catch (e) {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
}
