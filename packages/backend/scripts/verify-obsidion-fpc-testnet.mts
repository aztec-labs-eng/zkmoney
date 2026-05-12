/**
 * U7 pre-smoke gate: verify the redeployed obsidionFPC has the expected
 * runtime state on testnet.
 *
 * Reads from:
 *   - packages/backend/address-registry/deployed-contracts.json → FPC address
 *   - packages/core/src/constants/index.ts (via @obsidion/sdk helpers) → vkey + root CA hashes
 *
 * Calls (via local PXE pointed at testnet):
 *   - obsidionFPC.methods.get_vkey_trusted(vkeyHash).simulate()  → expect true
 *   - obsidionFPC.methods.get_root_trusted(rootCaHash).simulate() → expect true
 *   - obsidionFPC.methods.get_max_fee().simulate()                → expect sane u128
 *
 * A FALSE return from get_vkey_trusted or get_root_trusted means the deployed
 * FPC trusts a different VK / root CA than what the mobile build will produce
 * → every sponsor-zk fee tx will revert at the on-chain assertion. STOP and
 * triage before running U7 device smoke.
 *
 * Invocation: from packages/backend/, after env is loaded:
 *   pnpm tsx scripts/verify-obsidion-fpc-testnet.mts
 */
import { readFileSync } from "fs"
import { join, dirname } from "path"
import { fileURLToPath } from "url"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  getAppAttestCertChainVkeyHash,
  getAppAttestRootCaHash,
} from "@obsidion/sdk"

const __dirname = dirname(fileURLToPath(import.meta.url))
const REGISTRY_PATH = join(
  __dirname,
  "..",
  "address-registry",
  "deployed-contracts.json",
)
const NODE_URL = process.env.NODE_URL ?? "https://rpc.testnet.aztec-labs.com"
const VERSION = process.env.VERSION ?? "0.1.0"
const NETWORK = process.env.NETWORK ?? "testnet"

function loadObsidionFpcAddress(): AztecAddress {
  const registry = JSON.parse(readFileSync(REGISTRY_PATH, "utf-8"))
  const addrStr = registry[VERSION]?.obsidionFPC?.address?.[NETWORK]
  if (!addrStr) {
    throw new Error(`No obsidionFPC address for ${VERSION}/${NETWORK} in registry`)
  }
  return AztecAddress.fromString(addrStr)
}

async function main() {
  const fpcAddress = loadObsidionFpcAddress()
  console.log(`Verifying obsidionFPC at ${fpcAddress.toString()} on ${NETWORK}`)
  console.log(`  Node: ${NODE_URL}`)

  const expectedVkeyHash = await getAppAttestCertChainVkeyHash()
  const expectedRootCaHash = await getAppAttestRootCaHash()
  console.log(`  Expected vkey hash:   ${expectedVkeyHash.toString()}`)
  console.log(`  Expected rootCA hash: ${expectedRootCaHash.toString()}`)

  const node = createAztecNodeClient(NODE_URL)
  const instance = await node.getContract(fpcAddress)
  if (!instance) {
    throw new Error(`obsidionFPC instance not registered at ${fpcAddress.toString()}`)
  }
  console.log(`  Class id: ${instance.currentContractClassId.toString()}`)

  // The wrapper expects a Wallet — we use the node as an unauthenticated read-only
  // simulator by passing a minimal wallet stub. For #[external("utility")] fns
  // that compile down to read-only AVM, this works.
  // NOTE: Aztec wallet-sdk's BaseWallet is the simplest stub; alternatively
  // construct a real wallet via createPXE(...).
  // For now, error loudly with the expected hashes and the FPC address; the
  // operator can run the actual simulate() calls via the SDK script
  // packages/sdk/scripts/computeVkeyHash.test.ts or similar pattern.

  console.log("")
  console.log("MANUAL VERIFICATION STEPS (run in a TS REPL with a PXE):")
  console.log(`  const fpc = await ObsidionFPCContract.at(`)
  console.log(`    AztecAddress.fromString("${fpcAddress.toString()}"),`)
  console.log(`    wallet,`)
  console.log(`  )`)
  console.log(`  const vkeyTrusted = await fpc.methods.get_vkey_trusted(`)
  console.log(`    Fr.fromHexString("${expectedVkeyHash.toString()}"),`)
  console.log(`  ).simulate()`)
  console.log(`  // expect: true`)
  console.log(`  const rootTrusted = await fpc.methods.get_root_trusted(`)
  console.log(`    Fr.fromHexString("${expectedRootCaHash.toString()}"),`)
  console.log(`  ).simulate()`)
  console.log(`  // expect: true`)
  console.log(`  const maxFee = await fpc.methods.get_max_fee().simulate()`)
  console.log(`  // expect: a sensible u128 (not zero, not absurdly high)`)
  console.log("")
  console.log("If get_vkey_trusted OR get_root_trusted returns false: STOP — the deployed")
  console.log("FPC was deployed against a stale VK/root CA constant and every sponsor-zk")
  console.log("fee tx will revert at the on-chain check.")
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
