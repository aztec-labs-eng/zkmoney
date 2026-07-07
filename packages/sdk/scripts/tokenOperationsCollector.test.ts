import { describe, expect, it } from "vitest"
import { Fr } from "@aztec/foundation/curves/bn254"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { OFFCHAIN_MESSAGE_IDENTIFIER, type OffchainEffect } from "@aztec/stdlib/tx"

import { collectTokenEffects } from "../src/oxide/token_operations_collector.js"

// pnpm test scripts/tokenOperationsCollector.test.ts
//
// Sandbox-free unit coverage for the offchain-effect parser. The end-to-end
// lazy-claim consume — a deposit-funded first spend emits a CLAIM_EFFECT the
// collector turns into a TEE-attested deposit — is exercised against a real
// sandbox in test/token/token.test.ts (which also lands a withdraw + claim in
// one tx, integration-covering the type-3/type-4 discriminator below).

const TOKEN = AztecAddress.fromField(new Fr(0x7012n))

// Effect type discriminators, mirroring asserted_token_contract/src/effects.nr
// (and the collector's own constants). WithdrawalEffect and ClaimEffect both
// serialize to 6 fields, so the leading `typ` byte is what keeps them apart.
const WITHDRAWAL_EFFECT_TYPE = 3
const CLAIM_EFFECT_TYPE = 4

function tokenEffect(fields: bigint[]): OffchainEffect {
  return { contractAddress: TOKEN, data: fields.map((n) => new Fr(n)) }
}

// ClaimEffect layout: [typ, recipient, amount, message_secret, inbox_index, message_hash].
function claimEffect(recipient: bigint, amount: bigint, secret: bigint, inboxIndex: bigint, hash: bigint): OffchainEffect {
  return tokenEffect([CLAIM_EFFECT_TYPE, recipient, amount, secret, inboxIndex, hash])
}

describe("collectTokenEffects", () => {
  it("parses a CLAIM_EFFECT (type 4, len 6) into one claim", () => {
    const collected = collectTokenEffects(TOKEN, [claimEffect(0xbeefn, 100n, 0x5ec7e7n, 7n, 0xa11ce5n)])

    expect(collected.claims).toHaveLength(1)
    const claim = collected.claims[0]!
    expect(claim.recipient.equals(AztecAddress.fromField(new Fr(0xbeefn)))).toBe(true)
    expect(claim.amount).toBe(100n)
    expect(claim.messageSecret.toBigInt()).toBe(0x5ec7e7n)
    expect(claim.inboxIndex).toBe(7n)
    expect(claim.messageHash.toBigInt()).toBe(0xa11ce5n)
    expect(collected.withdrawals).toHaveLength(0)
  })

  it("discriminates a type-3 withdrawal from a type-4 claim at the same length 6", () => {
    const collected = collectTokenEffects(TOKEN, [
      // WithdrawalEffect: [typ, recipient, amount, processor_tip, prover_tip, randomness].
      tokenEffect([WITHDRAWAL_EFFECT_TYPE, 0xdead00n, 50n, 1n, 2n, 0x4242n]),
      claimEffect(0xbeefn, 100n, 0x5ec7e7n, 7n, 0xa11ce5n),
    ])

    expect(collected.withdrawals).toHaveLength(1)
    expect(collected.claims).toHaveLength(1)
    expect(collected.withdrawals[0]!.amount).toBe(50n)
    expect(collected.claims[0]!.amount).toBe(100n)
  })

  it("skips paylink TransferEvent offchain messages (OFFCHAIN_MESSAGE_IDENTIFIER discriminator)", () => {
    const collected = collectTokenEffects(TOKEN, [
      // A private event delivered to OFFCHAIN: the leading field is the message
      // identifier, not a token-effect type byte, so the collector must skip it
      // rather than try to read it as an effect type.
      tokenEffect([OFFCHAIN_MESSAGE_IDENTIFIER.toBigInt(), 0x111n, 0x222n, 0x333n]),
      claimEffect(0xbeefn, 100n, 0x5ec7e7n, 7n, 0xa11ce5n),
    ])

    expect(collected.claims).toHaveLength(1)
    expect(collected.withdrawals).toHaveLength(0)
    expect(collected.nullifiedNotes).toHaveLength(0)
    expect(collected.createdNotes).toHaveLength(0)
  })

  it("silently filters a malformed type-4 effect (wrong length) via the (typ,len) allowlist", () => {
    const collected = collectTokenEffects(TOKEN, [
      // typ 4 but only 5 fields: the (typ,len) allowlist drops it before parsing (it never reaches
      // parseClaimEffect, which would throw), so only the well-formed claim survives — a serialization
      // drift would surface downstream at TEE balance validation, not here.
      tokenEffect([CLAIM_EFFECT_TYPE, 0xbeefn, 100n, 0x5ec7e7n, 7n]),
      claimEffect(0xcafen, 200n, 0x5ec7e7n, 8n, 0xb0bca7n),
    ])

    expect(collected.claims).toHaveLength(1)
    expect(collected.claims[0]!.amount).toBe(200n)
  })
})
