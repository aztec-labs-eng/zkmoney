# ed25519 (vendored)

Ed25519 signature verification over variable-length messages, from
[willemolding/noir-ed25519](https://github.com/willemolding/noir-ed25519) at commit `f9e0b44`
(tag `v0.1.0-alpha.1` plus two commits). RFC 8032 compatible.

It exists because DUE signs its webhooks with Ed25519 rather than RSA, and
`packages/contracts/circuits/duePayoutAttest` has to verify one to prove that a funding address
feeds a particular IBAN. Nothing else in this repo uses Ed25519.

`aztec-nargo test` from this directory: 6 tests, all passing on nargo 1.0.0-beta.25, covering every
RFC 8032 Section 7.1 vector plus a tampered-message rejection.

## What was changed, and why

| Where | Change | Cause |
| --- | --- | --- |
| `src/benchmarks/` | not vendored, and `mod benchmarks;` dropped from `src/lib.nr` | it is upstream's gates-report harness; the numbers this repo cares about are measured on the consuming circuit |

Nothing else. Unlike `zkemail`, upstream compiles clean against this repo's pins: it already wants
`noir-lang/noir-bignum v0.10.0`, the same version `zkemail` and `jwt` use.

## Why vendored rather than a git dependency

Nargo pins a git dependency by `tag` only — there is no `rev` key — and the only tags upstream has
are alphas on a young single-author repository. A tag can be moved. Vendoring is what makes the
bytes that verify a payout signature reviewable and fixed.

## What this does not do

Upstream is explicit that it is **unaudited**. The implementation reads correctly — it rejects
small-order public keys, and it uses the cofactored group equation `[8][s]B == [8]R + [8][k]A` from
RFC 8032 5.1.7, so torsion components cannot carry a forgery — but that is a reading, not an audit.
Ed25519 also has no canonical malleability rule here: a signature with a non-canonically encoded `s`
is not rejected, because `s` arrives as a field element rather than as bytes. That is harmless for
the payout statement, whose replay bound is the escrow's nullifier on the funding address rather
than signature uniqueness, and it would matter for any statement that treated a signature as an
identifier.

The dependency `zkpassport/sha512 v0.2.0` emits Brillig under-constrained advisories on a cold
compile. They come from its own witness-generation hints, not from this library.

## Cost

Measured on this toolchain with `aztec-bb gates`, one `ed25519_verify` by maximum message length:

| Max message length | ACIR opcodes | Gates |
| ---: | ---: | ---: |
| 128 bytes | 74,390 | 223,663 |
| 256 bytes | 88,199 | 253,042 |
| 512 bytes | 115,849 | 312,094 |
| 1024 bytes | 171,133 | 430,683 |

Roughly 194k fixed plus 230 a byte; SHA-512 over the preimage is what grows. For comparison, the
RSA-2048 DKIM verification this repo already ships costs 184,961 gates.

## Removal condition

Owned by whoever lands the DUE payout rail. It goes away if DUE is dropped as a payout provider, or
if upstream is audited and starts publishing stable non-alpha tags, at which point this becomes a
git dependency like `rsa` and `sha256` are for `zkemail`.
