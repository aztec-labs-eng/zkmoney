/**
 * Seed test tags for development.
 *
 * Registers "maria" and "theo" as tags pointing at the current mobile account's
 * L2 address so that "send to maria"/"send to theo" resolves to yourself and
 * the note is discoverable on your own PXE.
 *
 * Usage:
 *   tsx scripts/seed-test-tags.ts
 *
 * Override the recipient L2 address / server URL via env:
 *   L2_ADDRESS=0x... SERVER_URL=http://localhost:5030 tsx scripts/seed-test-tags.ts
 */

import { Schnorr } from "@aztec/foundation/crypto/schnorr"
import { sha512ToGrumpkinScalar } from "@aztec/foundation/crypto/sha512"
import { Fr } from "@aztec/foundation/curves/bn254"
import { Grumpkin } from "@aztec/foundation/crypto/grumpkin"
import { computeRegisterMessage } from "../src/utils/schnorrAuth.js"
import { SERVICE_PORTS } from "@obsidion/core/constants"

// ── Config ──────────────────────────────────────────────────────────────────

const SERVER_URL = process.env.SERVER_URL ?? `http://localhost:${SERVICE_PORTS.ensGateway}`
const ROLLUP_ID = process.env.ROLLUP_ID ?? "0xf6d0d42ace06829becb78c74f49879528fc632c1"
// Default: the current mobile account from the app logs. Override via env for
// different installs.
const L2_ADDRESS =
  process.env.L2_ADDRESS ?? "0x07eda96abdf97fd7cb27a5634fc2b0b6b251ccdd4ee7a786a7d1476bb6072745"

async function fetchRollupId(): Promise<string> {
  if (process.env.ROLLUP_ID) return process.env.ROLLUP_ID
  const res = await fetch(AZTEC_NODE_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      method: "node_getNodeInfo",
      params: [],
      id: 1,
    }),
  })
  if (!res.ok) {
    throw new Error(
      `Failed to query ${AZTEC_NODE_URL} for rollupAddress: ${res.status}. Is the sandbox running? Override with ROLLUP_ID=0x...`,
    )
  }
  const body = (await res.json()) as {
    result?: { l1ContractAddresses?: { rollupAddress?: string } }
  }
  const rollupId = body.result?.l1ContractAddresses?.rollupAddress
  if (!rollupId) {
    throw new Error(
      `Aztec node at ${AZTEC_NODE_URL} did not return a rollupAddress. Override with ROLLUP_ID=0x...`,
    )
  }
  return rollupId
}

// Arbitrary deterministic secrets for the two test contacts. These are only
// used to produce a valid Schnorr sig + pubkey for the server to verify — the
// keys themselves don't need to correspond to any real Aztec account.
// Dummy deterministic xmtp addresses for the test contacts. In real usage the
// mobile client derives the xmtp address from the Aztec secret; for seeding we
// just need a value that's unique per tag so the registry accepts it.
const TEST_CONTACTS = [
  {
    tag: "maria",
    secretHex: "0x4d41524941",
    xmtpAddress: "0x4d41524941414141414141414141414141414141",
  },
  {
    tag: "theo",
    secretHex: "0x5448454f",
    xmtpAddress: "0x5448454f4141414141414141414141414141414141".slice(0, 42),
  },
] as const

// ── Main ────────────────────────────────────────────────────────────────────

async function seedOne(tag: string, secretHex: string, rollupId: string, xmtpAddress: string) {
  const secretKey = Fr.fromString(secretHex)

  // Derive a Grumpkin signing key (any deterministic derivation works — the
  // server only verifies sig/pubkey pair, not the derivation path).
  const signingKey = sha512ToGrumpkinScalar([secretKey, new Fr(1n)])
  const pubKey = await Grumpkin.mul(Grumpkin.generator, signingKey)
  const pubKeyHex = "0x" + pubKey.toBuffer().toString("hex")

  const msg = computeRegisterMessage(tag, L2_ADDRESS, pubKeyHex, xmtpAddress)
  const schnorr = new Schnorr()
  const sig = await schnorr.constructSignature(msg, signingKey)
  const sigHex = "0x" + sig.toBuffer().toString("hex")

  const body = {
    tag,
    l2Address: L2_ADDRESS,
    taggingPublicKey: pubKeyHex,
    rollupId,
    signature: sigHex,
    xmtpAddress,
  }

  console.log(`\nRegistering @${tag}.zk.money...`)
  console.log(`  l2Address: ${L2_ADDRESS}`)
  console.log(`  taggingPubKey: ${pubKeyHex.slice(0, 18)}...`)

  const res = await fetch(`${SERVER_URL}/register-tag`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })

  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }))
    if (res.status === 409) {
      console.log(`  ⚠️  already registered: ${err.error}`)
      return
    }
    throw new Error(`  ❌ ${res.status}: ${err.error || res.statusText}`)
  }

  const result = await res.json()
  console.log(`  ✓ registered: ${JSON.stringify(result)}`)
}

async function main() {
  const rollupId = await fetchRollupId()

  console.log("Seeding test tags")
  console.log(`  Server:    ${SERVER_URL}`)
  console.log(
    `  RollupId:  ${rollupId}${process.env.ROLLUP_ID ? " (env override)" : " (from Aztec node)"}`,
  )
  console.log(`  L2Address: ${L2_ADDRESS}`)

  for (const contact of TEST_CONTACTS) {
    try {
      await seedOne(contact.tag, contact.secretHex, rollupId, contact.xmtpAddress)
    } catch (err) {
      console.error(err instanceof Error ? err.message : err)
    }
  }

  console.log("\nDone.")
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
