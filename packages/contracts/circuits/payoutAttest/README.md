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
address beside the account it funds, and beside what the transfer delivers: the `destination`
object's `amount` and `currency`, which under a fixed output are the invoiced figure in the invoice's
currency whatever funded the transfer. The escrow then requires the invoice proof's `iban_hash` to
equal this proof's, and pins its recipient to the address; holding the figure to the invoice's is
the join's today (`mail-extension/src/pay/join.ts`) and the escrow's once it verifies this proof.

`invoice-scanner/src/pay/payoutAttestation.ts` is the same statement in TypeScript, and
`PayoutPublicInputs` there is this circuit's public-input layout. The two are held together by
`invoice-scanner/test/payoutAttestCircuit.test.ts`, which re-derives every fixture below from the
service's own functions.

## Public inputs, in proof order

```
bridge_key_hash  iban_hash  deposit_address_len  deposit_address[0..3]  deposit_address_hash  commitment
destination_minor  destination_currency
```

Ten fields. `destination_minor` is the destination's amount in minor units at two places, and
`destination_currency` its ISO-4217 code packed big-endian, both as the invoice leaves publish a
figure (`invoice_leaf::sweep`'s `CUR_GBP`, `CUR_USD`, `CUR_EUR`); a code outside those three, or an
amount with a non-zero third place, is a refusal. `bridge_key_hash` is Poseidon2 over the RSA modulus and Barrett parameter the
signature verified under — the same construction the invoice circuit uses for `signer_key_hash`, so
the tier registry names an RSA key one way. It is **not** `bridgeKeyHash()` in the service, which
folds the PEM text; the registry admits ROLE_PAYOUT by the value the proof carries.

## How a value is located

The circuit has no JSON parser. A top-level value is found by its key, byte-exact on `"name":`,
and the key has to occur exactly once in the signed preimage: `"client_reference_id":`,
`"to_address":` and `"destination":` each. One level of nesting is read the same way. The unique
`"destination":` key introduces a flat object, `{` after at most eight bytes of whitespace to the
first `}` after it, with no `{` between (a nested object is refused, since "first key inside the
braces" would then name a member of the wrong object); `"amount":` and `"currency":` are the first
such keys inside that span. Both keys also occur at the top of a transfer event, where they name
the funding side, and the span is what keeps those from being read. The object is bounded at
`OBJECT_MAX_LEN` bytes and refused past it rather than cut.

## What the escrow has to do with it

Recompute `commitment` as `H("eip/payout", its own intent_id, the invoice proof's iban_hash)` and
require the proof to carry that value. A payout proof minted for another intent to the same supplier
is a perfectly valid proof; accepting one lets a single transfer stand in for two invoices. Then
require `iban_hash` to equal the invoice proof's, pin the recipient to the address, and require
`destination_minor` and `destination_currency` to equal the amount and currency its own scorer
published. See `docs/paylink/pdf-invoice-proof.md`, "The payout's amount", for what that costs.

## What it does not prove

The **instruction**, not the settlement: a transfer exists, addressed to that account, and this is
the address that funds it. Bridge then doing what it signed is not provable on chain, because the
euro leg happens in a banking system with no witness there. The residual trust is a signed
statement, which is evidence rather than a log line.

One check the service performs at delivery is deliberately absent: the age of the signature, which
protects the HTTP endpoint from replay and has nothing to hold up once the commitment binds a
single-use intent.

## Bounds

| Global              | Value | Why                                                                   |
| ------------------- | ----- | --------------------------------------------------------------------- |
| `SIGNED_MAX_LEN`    | 2048  | The one number that sets the cost; a longer delivery cannot be proven |
| `INTENT_ID_MAX_LEN` | 64    | `INTENT_ID_MAX_LEN` in `pay/claim.ts`                                 |
| `ADDRESS_MAX_LEN`   | 66    | `ADDRESS_MAX_LEN` in `pay/payoutAttestation.ts`                       |
| `REFERENCE_LEN`     | 66    | The width `toFieldHex` writes                                         |
| `AMOUNT_MAX_LEN`    | 20    | Seventeen whole digits and two places, past any transfer the rails carry |
| `CURRENCY_LEN`      | 3     | An ISO-4217 code                                                      |
| `OBJECT_MAX_LEN`    | 512   | Widest `destination` object read; a real one runs about 200 bytes     |
| `SCAN_PAD`          | 32    | Zeros past the signed bound, so a scan's window needs no guard        |

Widening a bound moves every commitment under it, on both sides of the seam.

## Cost

Measured with `bb gates` at nargo 1.0.0-beta.25 / bb 5.2.0-nightly.20260807:

| `SIGNED_MAX_LEN` | gates                              |
| ---------------- | ---------------------------------- |
| 1024             | 184,972 (before the destination)   |
| 2048             | 368,945                            |
| 4096             | 583,504 (before the destination)   |

At 2048 the destination read costs 51,129 gates over the 317,816 of the two-scan circuit: a third
whole-buffer scan for `"destination":`, the object copied once into a fixed span and its two
members found there at constant offsets, and the decimal parse. The scans' Field accumulators are
part of that number; the same change took the earlier circuit's own scans down as well, so the two
figures are not simply additive. About 145 gates per byte of bound, for SHA-256 and the three
scans. Against the invoice proof's 11,131,635 the payout proof is 3.3% of the pair, so the bound
carries headroom rather than being cut to today's event shape. A cheaper scan is available if the
number ever matters: match a shorter distinctive substring for uniqueness, then verify the full
key once at the offset it found.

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
