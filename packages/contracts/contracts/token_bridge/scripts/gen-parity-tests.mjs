// Generates `src/parity_tests.nr` from `packages/l1-bridge/test/oxide-parity.vectors.json`.
// Re-run whenever the fixture changes:
//   node scripts/gen-parity-tests.mjs
//
// The Noir test file calls `compute_stealth_tag`, `compute_stealth_recipient_hash`
// (via the `parity_recipient_hash` wrapper that drops the obsidion-only `nonce`),
// `get_claim_content_hash`, `get_withdraw_content_hash`, and the Phase A.2
// stub-target `get_register_signer_content_hash`. Phase A.1 RED expects all
// five hashes to mismatch except `stealth_tag` and `claim_content_hash` (which
// are already byte-aligned with oxide).

import { readFileSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const fixturePath = resolve(
  here,
  "../../../../l1-bridge/test/oxide-parity.vectors.json",
)
const outPath = resolve(here, "../src/parity_tests.nr")

const fixture = JSON.parse(readFileSync(fixturePath, "utf8"))

// Sanitize an identifier from a vector label.
const ident = (s) => s.replace(/[^a-zA-Z0-9]/g, "_")

const hexLit = (h) => h // already 0x-prefixed

const header = `// Phase A.1 RED -- Noir parity tests against oxide hash outputs.
//
// AUTO-GENERATED from packages/l1-bridge/test/oxide-parity.vectors.json by
// scripts/gen-parity-tests.mjs. Do not edit by hand -- re-run the generator.
//
// Each test calls one obsidion hash helper on the input vector and asserts the
// output equals the oxide-computed expected value baked into the JSON fixture.
//
// Wrappers below adapt obsidion's current API (nonce-bearing
// compute_stealth_recipient_hash) onto the oxide-shaped target API (no nonce).
// Phase A.2 GREEN deletes the wrappers and tests call the refactored helpers
// directly.

use aztec::protocol::{
    address::{AztecAddress, EthAddress},
    traits::FromField,
};

use crate::content_hash::{
    compute_stealth_recipient_hash, compute_stealth_tag, get_claim_content_hash,
    get_register_signer_content_hash, get_withdraw_content_hash,
};
`

let body = ""
for (const v of fixture.vectors) {
  const tag = ident(v.label)
  const inp = v.inputs
  const exp = v.expected

  body += `

// ---------------------------------------------------------------------------
// Vector -- ${v.label}
// ---------------------------------------------------------------------------

#[test]
fn parity_stealth_tag_${tag}() {
    let secret: Field = ${hexLit(inp.sharedSecret)};
    let recipient = AztecAddress::from_field(${hexLit(inp.recipient)});
    let got = compute_stealth_tag(secret, recipient);
    assert(got == ${hexLit(exp.stealthTag)});
}

#[test]
fn parity_recipient_hash_${tag}() {
    let secret: Field = ${hexLit(inp.sharedSecret)};
    let recipient = AztecAddress::from_field(${hexLit(inp.recipient)});
    let portal = EthAddress::from_field(${hexLit(inp.portal)});
    let l1_chain_id: Field = ${hexLit(inp.l1ChainId)};
    let got = compute_stealth_recipient_hash(secret, recipient, portal, l1_chain_id);
    assert(got == ${hexLit(exp.recipientHash)});
}

#[test]
fn parity_claim_${tag}() {
    let recipient_hash: Field = ${hexLit(exp.recipientHash)};
    let amount: u128 = ${hexLit(inp.amount)};
    let got = get_claim_content_hash(recipient_hash, amount);
    assert(got == ${hexLit(exp.claimContentHash)});
}

#[test]
fn parity_withdraw_${tag}() {
    let l1_recipient = EthAddress::from_field(${hexLit(inp.l1Recipient)});
    let amount: u128 = ${hexLit(inp.amount)};
    let got = get_withdraw_content_hash(l1_recipient, amount);
    assert(got == ${hexLit(exp.withdrawContentHash)});
}

#[test]
fn parity_register_signer_${tag}() {
    let tee = EthAddress::from_field(${hexLit(inp.tee)});
    let pub_key_x: Field = ${hexLit(inp.pubKeyX)};
    let pub_key_y: Field = ${hexLit(inp.pubKeyY)};
    let got = get_register_signer_content_hash(tee, pub_key_x, pub_key_y);
    assert(got == ${hexLit(exp.registerSignerContentHash)});
}`
}

writeFileSync(outPath, header + body + "\n")
console.log(`wrote ${fixture.vectorCount * 5} tests to ${outPath}`)
