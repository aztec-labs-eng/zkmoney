import { describe, expect, it } from "vitest"
import { Fr } from "@aztec/foundation/curves/bn254"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { OFFCHAIN_MESSAGE_IDENTIFIER, type OffchainEffect } from "@aztec/stdlib/tx"

import { collectTokenEffects } from "../src/oxide/token_operations_collector.js"

// pnpm test scripts/tokenOperationsCollector.test.ts
//
// Sandbox-free unit coverage for the offchain-effect parser. The end-to-end
// lazy deposit consume — a deposit-funded first spend emits a DEPOSIT_EFFECT the
// collector turns into a TEE-attested deposit — is exercised against a real
// sandbox in test/token/token.test.ts (which also lands a withdraw + deposit in
// one tx, integration-covering the type-3/type-4 discriminator below).

const TOKEN = AztecAddress.fromFieldUnsafe(new Fr(0x7012n))

// Effect type discriminators, mirroring oxide_token_contract/src/effects.nr
// (and the collector's own constants). WithdrawalEffect and DepositEffect both
// serialize to 6 fields, so the leading `typ` byte is what keeps them apart.
const WITHDRAWAL_EFFECT_TYPE = 3
const DEPOSIT_EFFECT_TYPE = 4

function tokenEffect(fields: bigint[]): OffchainEffect {
  return { contractAddress: TOKEN, data: fields.map((n) => new Fr(n)) }
}

// DepositEffect layout: [typ, recipient, amount, shared_secret_salt, inbox_index, message_hash].
function depositEffect(
  recipient: bigint,
  amount: bigint,
  salt: bigint,
  inboxIndex: bigint,
  hash: bigint,
): OffchainEffect {
  return tokenEffect([DEPOSIT_EFFECT_TYPE, recipient, amount, salt, inboxIndex, hash])
}

describe("collectTokenEffects", () => {
  it("parses a DEPOSIT_EFFECT (type 4, len 6) into one deposit", async () => {
    const collected = await collectTokenEffects(TOKEN, [
      depositEffect(0xbeefn, 100n, 0x5ec7e7n, 7n, 0xa11ce5n),
    ])

    expect(collected.deposits).toHaveLength(1)
    const deposit = collected.deposits[0]!
    expect(deposit.recipient.equals(AztecAddress.fromFieldUnsafe(new Fr(0xbeefn)))).toBe(true)
    expect(deposit.amount).toBe(100n)
    expect(deposit.sharedSecretSalt.toBigInt()).toBe(0x5ec7e7n)
    expect(deposit.inboxIndex).toBe(7n)
    expect(deposit.messageHash.toBigInt()).toBe(0xa11ce5n)
    expect(collected.withdrawals).toHaveLength(0)
  })

  it("discriminates a type-3 withdrawal from a type-4 deposit at the same length 6", async () => {
    const collected = await collectTokenEffects(TOKEN, [
      // WithdrawalEffect: [typ, recipient, amount, processor_tip, prover_tip, randomness].
      tokenEffect([WITHDRAWAL_EFFECT_TYPE, 0xdead00n, 50n, 1n, 2n, 0x4242n]),
      depositEffect(0xbeefn, 100n, 0x5ec7e7n, 7n, 0xa11ce5n),
    ])

    expect(collected.withdrawals).toHaveLength(1)
    expect(collected.deposits).toHaveLength(1)
    expect(collected.withdrawals[0]!.amount).toBe(50n)
    expect(collected.deposits[0]!.amount).toBe(100n)
  })

  it("skips paylink TransferEvent offchain messages (OFFCHAIN_MESSAGE_IDENTIFIER discriminator)", async () => {
    const collected = await collectTokenEffects(TOKEN, [
      // A private event delivered to OFFCHAIN: the leading field is the message
      // identifier, not a token-effect type byte, so the collector must skip it
      // rather than try to read it as an effect type.
      tokenEffect([OFFCHAIN_MESSAGE_IDENTIFIER.toBigInt(), 0x111n, 0x222n, 0x333n]),
      depositEffect(0xbeefn, 100n, 0x5ec7e7n, 7n, 0xa11ce5n),
    ])

    expect(collected.deposits).toHaveLength(1)
    expect(collected.withdrawals).toHaveLength(0)
    expect(collected.nullifiedNotes).toHaveLength(0)
    expect(collected.createdNotes).toHaveLength(0)
  })

  it("silently filters a malformed type-4 effect (wrong length) via the (typ,len) allowlist", async () => {
    const collected = await collectTokenEffects(TOKEN, [
      // typ 4 but only 5 fields: the (typ,len) allowlist drops it before parsing (it never reaches
      // parseDepositEffect, which would throw), so only the well-formed deposit survives — a
      // serialization drift would surface downstream at TEE balance validation, not here.
      tokenEffect([DEPOSIT_EFFECT_TYPE, 0xbeefn, 100n, 0x5ec7e7n, 7n]),
      depositEffect(0xcafen, 200n, 0x5ec7e7n, 8n, 0xb0bca7n),
    ])

    expect(collected.deposits).toHaveLength(1)
    expect(collected.deposits[0]!.amount).toBe(200n)
  })
})
