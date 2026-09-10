# zkEmail

Proves, of a DKIM-signed invoice email: that the named sender signed it, that the signing domain is
organizationally aligned with the From domain, and that a specific amount is the payable total in
the signed body.

Every module is implemented and the whole thing proves. On the demo invoice
(`mail-extension/test/e2e/message.ts`, the `printed-and-attached` shape) it executes in 73 s at
6.0 GiB, proves in 63 s at 17.6 GiB on 32 threads, and verifies in 0.05 s. See "Running it" below.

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

## Running it

`Prover.toml` is GENERATED. `test/vectors/proverToml.ts` derives it from a real DKIM-signed message
by calling `invoice-prover`'s own `buildWitness` and `inputMap` — the two functions the service
feeds to noir_js — and serialising what they return. Nothing in it is maintained by hand, which is
what stops it rotting behind the witness structs again: a field added to `DkimWitness`,
`BodyWitness` or `ClassifyWitness` reaches the file through those functions or not at all. It
carries no `[return]` block, because a circuit's public outputs are its own to compute and noirc_abi
reads a supplied one as an input it demands.

```shell
cd packages/contracts/circuits/zkEmail
pnpm dlx tsx test/vectors/proverToml.ts                    # the demo invoice, printed-and-attached
pnpm dlx tsx test/vectors/proverToml.ts --eml ~/invoice.eml # a message from a real mailbox
nargo execute witness
bb prove -b target/zkEmail.json -w target/witness.gz -o target/proof -t noir-recursive-no-zk --write_vk
bb verify -p target/proof/proof -k target/proof/vk -i target/proof/public_inputs -t noir-recursive-no-zk
```

The generator refuses a message this circuit cannot read, and names which rule: `attached` (the
demo's empty text part) refuses for "no currency figure", `printed` (no multipart) for "the signed
headers declare no MIME boundary". Both refusals are the circuit's own, reached before a
multi-million-gate proof pays to find them.

The witness solver needs ~6 GiB and the bytecode does not fit acvm's wasm32 heap, so `nargo` and a
native `bb` are the only way to run this circuit — noir_js refuses it with "Failed to deserialize
circuit", which `prover/bb.ts` reports as a 503.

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
payable total, which the reference picks with a margin of 2010 over 9 candidates.

`invoice-nine-figures` is a `multipart/mixed` carrying the invoice as a `text/html` part, and it is
the only case here that is. `part` scopes the scan to a text part cut on the boundary the signed
Content-Type declares, so a body declaring none has no window to scan and no witness: the other
cases pin header rules and stop at the reference verifier, which does not care what MIME the body
is. The recorded `classify` block is over that window, not over the whole body, because an offset
into the delimiters and the part headers is an offset into bytes the circuit never reads.

`testKey.INSECURE.pem` is committed on purpose: a 2048-bit RSA key that signs synthetic mail and is
published to nothing, so the vectors are byte-stable across runs. Delete it and the generator makes
a new one. Never point it at a real domain.

## Lanes

| Lane | Owns | Agrees with |
| --- | --- | --- |
| `../libs/dkim` | signature, `d=`/`l=`/`x=` parsing, From-domain alignment, key hash, nullifier | `mailcore/dkim.ts` on all ten vectors |
| `src/body.nr` | partial SHA-256 over prefix state plus tail, `bh=` equality, prefix obligation | `canonicaliseBody` / `bodyHash` in `mailcore/dkim.ts` |
| `src/classify.nr` | every-offset probe sweep, candidate parse at the probed offsets only, six features, dot product, argmax, margin, reference | `mailcore/classify.ts` on `invoice-nine-figures` |

`BODY_MAX_LEN` is 8192, against a median real invoice body of ~85 KiB. Raising it is what a real
mailbox needs and it is not free: at 80-100 gates a byte that is millions more gates on top of
11.1M, and a clean compile of this crate already takes 45 minutes at 23 GB. This proof runs
server-side; do not optimise it for mobile.

## Known gap: `reference` is behind the reference implementation

`find_reference` in `classify.nr` matches a keyword, `\s*`, one of `no.`/`no`/`number`/`#`/`:`,
`\s*`, then the token. `REFERENCE_RE` in `mail-core/src/classify.ts` now matches more than that: it
admits `ref` and `reference` as separators, and allows `[\s:#.]*` between the separator and the
token rather than whitespace alone. The second is the one that bites, because `Invoice No:
INV-2026-0413` is the commonest form on a real invoice and its colon falls in that gap.

The circuit therefore publishes `reference = 0` for a body the scanner reads a reference out of.
Measured, on the demo invoice: the scanner reads `INV-2026-0413`, the proof's fourth public input is
zero. The escrow publishes zero too, but for an unrelated reason — `invoice_claim::refscan::finalize`
asserts its carried state is empty and returns zero, because that scanner is not written yet. So the
two circuits agree on this field today by coincidence, and would diverge the moment either is
finished. Closing it is a `[\s:#.]*` stage between the separator and the token stages here, and the
whole chained scanner there.
