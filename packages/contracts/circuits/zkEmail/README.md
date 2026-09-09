# zkEmail

Proves, of a DKIM-signed invoice email: that the named sender signed it, that the signing domain is
organizationally aligned with the From domain, and that a specific amount is the payable total in
the signed body.

`src/main.nr` is complete: every input, the full call graph, the module boundaries. `body.nr` and
`classify.nr` are stubs whose signatures are final; two lanes fill in one module each, against
signatures that already compile together.

The signature lane is done, and it is not in this crate. It is the `invoice_dkim` lib at
`circuits/libs/dkim`, because `invoiceTree/root` proves the same claim over a recursion tree and
needs the same verifier, and nargo does not let one binary depend on another. Its tests and its
generated vector fixtures live there with it.

## The reference is the specification

`packages/backend/invoice-scanner/src/mailcore/dkim.ts` is a working DKIM verifier that verifies
real invoices from figma.com, product.miro.com, github.com, gandi.net and godaddy.com.
`.../mailcore/classify.ts` is a working payable-total classifier scoring correctly on the same mail.
The circuit must agree with both on every input. Where they disagree, one is wrong, and finding out
which is part of the work — do not adjust the circuit until they agree by construction.

## Build and test

```shell
cd /mnt/user-data/joe/obsidion-wallet
./scripts/build_contracts.sh -c zkEmail                    # the only supported build
nargo test --program-dir packages/contracts/circuits/libs/dkim      # 31 signature tests
nargo test --program-dir packages/contracts/contracts/libs/zkemail   # 48 vendored tests
npx tsx packages/contracts/circuits/zkEmail/test/vectors/generate.ts # regenerate the corpus
npx tsx packages/contracts/circuits/zkEmail/test/vectors/noirFixtures.ts # repack it as Noir
```

Never a globally installed nargo of another version; `aztec-nargo` and the `nargo` on PATH are both
1.0.0-beta.25 here.

## Vectors

`test/vectors/generate.ts` builds synthetic DKIM-signed messages with a locally generated RSA key
and stamps each with the verdict the reference gives it. No real mail is committed anywhere. A
vector whose recorded verdict disagrees with the case's declared one fails generation, so the corpus
cannot drift away from the reference quietly.

`sign.ts` is a DKIM signer written independently of the verifier it tests: the vectors are only
worth something because one implementation of RFC 6376 produced the bytes and another accepted them.

Two of the ten cases are traps for bugs that have already cost this project a working verifier, and
both were confirmed to discriminate:

| Vector | A verifier that gets it wrong |
| --- | --- |
| `repeated-header-once-in-h` | consumes header fields top-down; reports `signature mismatch` |
| `two-signatures` | empties `b=` on the first DKIM-Signature rather than the one being verified; reports `signature mismatch` |

The rest: `relaxed-relaxed`, `relaxed-simple`, `absent-header-in-h` (a name in `h=` with no instance
contributes nothing, not an empty field), `folded-header`, `subdomain-alignment`, `l-tag` (rejected),
`expired-x` (rejected), and `invoice-nine-figures` — nine currency figures where only 760.80 is the
payable total, which the reference picks with a margin of 11.1 over 9 candidates.

`testKey.INSECURE.pem` is committed on purpose: a 2048-bit RSA key that signs synthetic mail and is
published to nothing, so the vectors are byte-stable across runs. Delete it and the generator makes
a new one. Never point it at a real domain.

## Lanes

| Lane | Owns | Agrees with |
| --- | --- | --- |
| `../libs/dkim` | signature, `d=`/`l=`/`x=` parsing, From-domain alignment, key hash, nullifier | `mailcore/dkim.ts` on all ten vectors |
| `src/body.nr` | partial SHA-256 over prefix state plus tail, `bh=` equality, prefix obligation | `canonicaliseBody` / `bodyHash` in `mailcore/dkim.ts` |
| `src/classify.nr` | every-offset probe sweep, candidate parse at the probed offsets only, six features, dot product, argmax, margin, reference | `mailcore/classify.ts` on `invoice-nine-figures` |

`BODY_MAX_LEN` is 8192 so the skeleton compiles fast. The median real invoice body is ~85 KiB; the
body lane raises it. At 80-100 gates a byte that is millions of gates — this proof runs server-side,
so do not optimise for mobile.

## Known gap in the reference

`REFERENCE_RE` in `classify.ts` does not match the common `Invoice No: TC-2026-04417` form: after
the `no` separator it requires an alphanumeric, and the colon that follows is not one. `Invoice
#TC-...` and `Invoice: TC-...` do match, and the vectors use those. Worth fixing in the reference
before the classifier lane ports it, so the port does not inherit the gap.
