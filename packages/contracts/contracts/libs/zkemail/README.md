# zkemail (vendored fork)

A fork of [zkemail.nr](https://github.com/zkemail/zkemail.nr) at tag `v2.0.0`, edited to build on
this repo's toolchain (nargo 1.0.0-beta.25) and dependency pins. Upstream targets an older Noir and
older bignum/rsa/base64/poseidon releases; nothing here changes what the library proves.

`nargo test` from this directory: 48 tests, all passing, including 2048-bit DKIM signature
verification over a real signed message fixture.

## What was changed, and why

| Where | Change | Cause |
| --- | --- | --- |
| `Nargo.toml` | pins moved to this repo's: bignum 0.10.0, rsa 0.11.1 (zkpassport), base64 0.5.0, nodash 0.45.0, sha256 0.2.1, poseidon 0.3.0 | upstream's base64 0.4.0 uses the removed `u1` type and poseidon 0.1.0 cannot resolve `Poseidon2` |
| `src/remove_soft_line_breaks.nr` | `nodash::array::pack_bytes` → `nodash::pack_bytes`; `std::hash::poseidon2::Poseidon2` → `poseidon::poseidon2::Poseidon2`; `bool + bool` → `bool \| bool` | `array` is now a private module, Poseidon2 left the stdlib, `bool` no longer implements `Add` |
| `src/headers/email_address.nr` | char-table lookups cast `u8` → `u32`; the result is built with `BoundedVec::from_parts` | arrays index only by `u32`; `BoundedVec::len` is private |
| `src/dkim.nr` | `RSAPubkey::modulus` and `::redc` made `pub` | read by the library's own tests and by domain binding in the consuming circuit |
| `src/lib.nr` | `Sequence::index` / `::length` and `KEY_LIMBS_1024` / `KEY_LIMBS_2048` made `pub` | the consuming circuit constructs sequences and sizes its own key arrays |
| `src/tests/mod.nr` | `BoundedVec { storage, len }` literals and `.len =` writes replaced with `BoundedVec::from_parts` | both fields are private now |
| `src/tests/test_inputs.nr` | `EmailLarge::PUBKEY` redc limbs regenerated as `floor(2^(2*2048 + 6) / modulus)` | bignum's `BARRETT_REDUCTION_OVERFLOW_BITS` moved from 4 to 6, and a stale parameter makes the modular multiply unsatisfiable rather than merely wrong |

## What the fork does NOT fix

Upstream ignores the `d=`, `l=`, `x=` and `v=` tags outright, and assumes relaxed canonicalisation
(the note at the top of `src/headers/body_hash.nr` says so). Domain binding is left to the consumer:
without it a passing signature is the sending platform's word, not the payee's. See
`packages/contracts/circuits/zkEmail/src/dkim.nr`, which owns those tags.

## Removal condition

Owned by whoever lands zkEmail. It goes away when upstream builds unmodified against this repo's
pins; the table above is the diff to re-apply or drop when the pin moves.
