/**
 * One-shot: rebuild a profile's `claimFpc` entry from what the chain actually runs.
 *
 * Reads the deployed instance (class id) and its `PublicImmutable<Config>` slots straight from the
 * node, so the recorded fingerprint describes the live configuration rather than a rebuilt guess.
 * The old instance is re-derived the same way and its hash checked against the profile it is
 * recorded in — if that reproduces, the slot mapping and the hash function are the deploy's own.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { buildClaimFpcPolicy, KIND_BY_ANY, serializeClaimFpcPolicy } from "@obsidion/sdk"
import { CLAIM_FPC_MAX_BATCH_DA_GAS, CLAIM_FPC_MAX_BATCH_L2_GAS } from "@obsidion/core/constants"
import { hashClaimFpcConfig } from "../src/claimFpcConfig.js"

const NODE = "https://testnet-v5-archive.rpc2.aztec-labs.com"

// Storage: password_hash (1) + its WithHash (2), then Config's 14 fields at 3..16.
const CONFIG_SLOTS = 14
const CONFIG_FIELDS = [
  "domain_owner_pub_key_x_hi",
  "domain_owner_pub_key_x_lo",
  "domain_owner_pub_key_y_hi",
  "domain_owner_pub_key_y_lo",
  "registry_domain_separator_hi",
  "registry_domain_separator_lo",
  "factory_address",
  "implementation_address",
  "max_daily_tx",
  "refill_period",
  "max_fee_per_da_gas",
  "max_fee_per_l2_gas",
  "policy_root",
  "claim_secret",
] as const

async function rpc(method: string, params: unknown[]): Promise<any> {
  const res = await fetch(NODE, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", method, params, id: 1 }),
  })
  const { result, error } = (await res.json()) as { result?: unknown; error?: unknown }
  if (error) throw new Error(`${method}: ${JSON.stringify(error)}`)
  return result
}

async function readConfig(address: string) {
  const values = await Promise.all(
    Array.from({ length: CONFIG_SLOTS }, (_, i) =>
      rpc("node_getPublicStorageAt", ["latest", address, `0x${(i + 3).toString(16)}`]),
    ),
  )
  const config = Object.fromEntries(
    CONFIG_FIELDS.map((name, i) => {
      const raw = (values[i] as string | null) ?? "0x0"
      const asBigInt = BigInt(raw)
      // The fingerprint canonicalizes number / bigint / Fr differently, so the reconstruction has
      // to carry each field in the type `ClaimFpcConfig` declares for it.
      if (name === "max_daily_tx") return [name, Number(asBigInt)]
      if (
        name === "refill_period" ||
        name === "max_fee_per_da_gas" ||
        name === "max_fee_per_l2_gas"
      ) {
        return [name, asBigInt]
      }
      return [name, new Fr(asBigInt)]
    }),
  )
  return config as Record<string, unknown>
}

const [oldAddress, newAddress, expectedOldHash] = process.argv.slice(2)
if (!oldAddress || !newAddress || !expectedOldHash) {
  throw new Error(
    "usage: refreshClaimFpcProfileEntry.ts <oldAddress> <newAddress> <expectedOldConfigHash>",
  )
}

for (const [label, address] of [
  ["old", oldAddress],
  ["new", newAddress],
] as const) {
  const instance = await rpc("node_getContract", [address])
  if (!instance) throw new Error(`${label}: no contract at ${address}`)
  const config = await readConfig(address)
  const hash = hashClaimFpcConfig(config as never)
  console.log(`\n=== ${label} ${address}`)
  console.log(`classId    ${instance.currentContractClassId}`)
  console.log(`configHash ${hash}`)
  console.log(`policyRoot ${(config.policy_root as Fr).toString()}`)
  for (const f of ["max_daily_tx", "refill_period", "max_fee_per_da_gas", "max_fee_per_l2_gas"]) {
    console.log(`  ${f}: ${config[f]}`)
  }
  if (label === "old") {
    console.log(
      hash === expectedOldHash
        ? "  ✓ reproduces the configHash recorded in the profile — mapping verified"
        : `  ✗ MISMATCH: profile records ${expectedOldHash}`,
    )
    if (hash !== expectedOldHash) process.exit(1)
    continue
  }

  // The shipped policy is one open entry; its root must be the one the live config commits.
  const maxFee =
    BigInt(CLAIM_FPC_MAX_BATCH_DA_GAS) * (config.max_fee_per_da_gas as bigint) +
    BigInt(CLAIM_FPC_MAX_BATCH_L2_GAS) * (config.max_fee_per_l2_gas as bigint)
  const policy = await buildClaimFpcPolicy([
    { kind: KIND_BY_ANY, target: Fr.ZERO, selector: Fr.ZERO, max_fee: maxFee },
  ])
  const onchainRoot = (config.policy_root as Fr).toString()
  if (policy.root.toString() !== onchainRoot) {
    throw new Error(`open-policy root ${policy.root.toString()} != on-chain ${onchainRoot}`)
  }
  console.log("  ✓ open policy reproduces the on-chain policy_root")
  console.log(JSON.stringify({ policyManifest: serializeClaimFpcPolicy(policy) }, null, 2))
}
