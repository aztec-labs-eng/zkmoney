# payoutAttest

Proving that paying address `0xa` pays IBAN `X`.

The escrow releases to an address, and nothing on chain knows that address is a payout provider's
deposit address for one particular bank account. Two signatures close it:

1. **The invoice**, DKIM-signed by the supplier's domain, says "pay IBAN X". `circuits/zkEmail`
   exposes `iban_hash` beside the amount it proves.
2. **The webhook**, RSA-signed by Bridge over `"{timestamp}.{body}"`, says "transfer T has deposit
   address `0xa` and carries reference R". R is set by us at create time to
   `H("eip/payout", intent_id, iban_hash)`, so Bridge signs our own binding back to us.

Bridge hashes that preimage and then signs the 32-byte digest as if it were the message, so SHA-256 runs twice and RSA covers the digest rather than the delivery. `webhook.nr` does the outer hash itself and hands the digest to the library's RSA verifier. A verifier that runs SHA-256 once refuses every real delivery.

This crate is the second half. It recomputes R, finds it in the bytes Bridge signed, and exposes the
address beside the account it funds. The escrow then requires the invoice proof's `iban_hash` to
equal this proof's, and pins its recipient to the address.

`invoice-scanner/src/pay/payoutAttestation.ts` is the same statement in TypeScript, and
`PayoutPublicInputs` there is this circuit's public-input layout. The two are held together by
`invoice-scanner/test/payoutAttestCircuit.test.ts`, which re-derives every fixture below from the
service's own functions.

## Public inputs, in proof order

```
bridge_key_hash  iban_hash  deposit_address_len  deposit_address[0..3]  deposit_address_hash  commitment
```

Eight fields. `bridge_key_hash` is Poseidon2 over the RSA modulus and Barrett parameter the
signature verified under — the same construction the invoice circuit uses for `signer_key_hash`, so
the tier registry names an RSA key one way. It is **not** `bridgeKeyHash()` in the service, which
folds the PEM text; the registry admits ROLE_PAYOUT by the value the proof carries.

## What the escrow has to do with it

Recompute `commitment` as `H("eip/payout", its own intent_id, the invoice proof's iban_hash)` and
require the proof to carry that value. A payout proof minted for another intent to the same supplier
is a perfectly valid proof; accepting one lets a single transfer stand in for two invoices. Then
require `iban_hash` to equal the invoice proof's, and pin the recipient to the address.

## What it does not prove

The **instruction**, not the settlement: a transfer exists, addressed to that account, and this is
the address that funds it. Bridge then doing what it signed is not provable on chain, because the
euro leg happens in a banking system with no witness there. The residual trust is a signed
statement, which is evidence rather than a log line.

Two checks the service performs at delivery are deliberately absent: the age of the signature, which
protects the HTTP endpoint from replay and has nothing to hold up once the commitment binds a
single-use intent, and the transfer amount, which is a decimal string in the body and is fixed by us
at create time.

## Bounds

| Global              | Value | Why                                                                   |
| ------------------- | ----- | --------------------------------------------------------------------- |
| `SIGNED_MAX_LEN`    | 2048  | The one number that sets the cost; a longer delivery cannot be proven |
| `INTENT_ID_MAX_LEN` | 64    | `INTENT_ID_MAX_LEN` in `pay/claim.ts`                                 |
| `ADDRESS_MAX_LEN`   | 66    | `ADDRESS_MAX_LEN` in `pay/payoutAttestation.ts`                       |
| `REFERENCE_LEN`     | 66    | The width `toFieldHex` writes                                         |

Widening a bound moves every commitment under it, on both sides of the seam.

## Cost

Measured with `bb gates` at nargo 1.0.0-beta.25 / bb 5.2.0-nightly.20260807:

| `SIGNED_MAX_LEN` | gates   |
| ---------------- | ------- |
| 1024             | 184,972 |
| 2048             | 317,816 |
| 4096             | 583,504 |

About 130 gates per byte of bound, for SHA-256 and the two token scans. Against the invoice proof's
11,131,635 the payout proof is 2.8% of the pair, so the bound carries headroom rather than being cut
to today's event shape. A cheaper scan is available if the number ever matters: match a shorter
distinctive substring for uniqueness, then verify the full key once at the offset it found.

Real sandbox deliveries measured 1367 to 1447 preimage bytes for `transfer.created`, which is the
event this proves, and 1913 to 2260 for `transfer.updated.status_transitioned`, which carries
`event_object_changes` and does not reliably fit. Proving a status transition needs the next bound
up.

## Regenerating the vectors

```sh
pnpm dlx tsx test/vectors/generate.ts   # writes src/vectors.nr, Prover.toml and test/vectors/out/
aztec-nargo test
```

The generator imports the service's `payoutAttestation.ts` and the prover's `limbs.ts` rather than
restating either, so a fixture cannot agree with a generator that has drifted from both.

`test/vectors/out/compactPublicInputs.json` holds the public inputs of a proof the circuit really
produced. Refresh it after a change to the public-input layout:

```sh
aztec-nargo execute
bb prove -b target/payoutAttest.json -w target/payoutAttest.gz --verifier_target noir-recursive \
  --output_format json --write_vk --verify -o <dir>
```

The signing keys under `test/vectors/` are committed and INSECURE. They sign test vectors and
nothing else.
