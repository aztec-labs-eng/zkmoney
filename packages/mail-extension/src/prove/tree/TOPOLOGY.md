# What the split costs, and which changes are open

Measured on a 192-core host, node build, three chunks (8,292 bytes) unless said otherwise. Browser numbers differ in absolute terms and not in proportion.

## Where the gates go

An invoice costs one leaf proof per chunk of signed body, and one private function on the escrow that verifies all of them. There are three leaf circuits and a chunk goes to whichever one its bytes admit: a base64 chunk is 13,184 bytes because the only per-byte work over it is the hash and an alphabet test, where a swept chunk is 4,096. Measured with `bb gates`, and with `bb gates -s chonk` for the contract function, which is MEGA:

| | bytes owned | gates |
| --- | --- | --- |
| interior leaf | 4,096 | 1,465,532 |
| final leaf | 4,096 | 1,579,567 |
| base64 leaf | 13,184 | 1,493,307 |
| `PaylinkEmail::deposit_with_invoice`, one leaf slot | | 71,781 |
| four slots | | 119,743 |
| eleven slots | | 231,759 |
| twenty-two slots | | 407,783 |

Exactly linear: 55,787 fixed and 16,002 a slot, at every count measured.

So an eleven-chunk body is 14,655,320 + 1,579,567 of leaves and 231,759 of escrow — the escrow is 1.4% of the total, and the leaves are everything. Of its fixed 55,800, `PaylinkEmail::deposit` with no proof in it at all is 42,692.

That is the whole reason there is no aggregation tree. Verifying one leaf proof inside another **Ultra** circuit costs 681,881 gates, which caps a verifier at two children and makes an N-chunk body 2N−1 proofs; the joins alone were 1,430,157 gates each, 14.3M on an eleven-chunk invoice and 46% of its total. The same `verify_proof_with_type` opcode compiled as MEGA is a twentieth of that, and an Aztec private function is MEGA — so the deposit transaction, which had to be proved anyway, absorbs the whole reduction.

## What a slot is worth, and to which invoice

`MAX_INVOICE_LEAVES` bounds PROOFS, so the only thing that decides whether an invoice fits is bytes per slot. Measured through `planLeaves` over MIME bodies of the shape a real invoice mail has — a text part, a base64 attachment wrapped at 76 characters, a closing delimiter — at the signed-body sizes of the three corpus invoices:

| body | bytes | swept only | with base64 leaves |
| --- | --- | --- | --- |
| Telcom | 43,520 | 11 slots | **5** — 3 base64, 1 sweep, 1 final |
| German | 80,589 | 20 slots | **8** — 6 base64, 1 sweep, 1 final |
| Xero | 208,486 | 51 slots | 18 — still does not fit |

The corpus PDFs are local and never committed, so these are synthesised at the reported sizes rather than read off the real files; the text/payload split moves a slot either way and nothing else.

**The reachable body roughly triples**, from 45,056 bytes to 125,952 measured — 123 KiB of real invoice fits eleven slots and 124 KiB does not. The structural ceiling is ten base64 chunks and one final swept one, 135,936 bytes, which a body reaches only if it is base64 to within a chunk of its end.

**Xero is out of reach and cannot be brought into reach by widening this leaf.** 208,486 bytes over eleven slots is 18,953 bytes a slot, and a base64 leaf that wide is 2,141,000 gates — past the 1.8M wasm32 wall on the hash alone, at 72.8 gates a byte. What would move it is more slots, not wider ones: the argument-hashing lever below, or a cheaper per-byte hash.

## The wall, and what it forecloses

A leaf is 1,465,532 gates against a working ceiling near 1.8M — the wasm32 address space, not the machine — and the final leaf is 1,579,567. Both are close enough to it that the two changes anyone reaches for first are closed.

**Wider swept chunks.** `partial_sha256_var_interstitial` costs 72.8 gates a byte, so doubling `CHUNK_BYTES` adds ~298,000 gates to hash the extra bytes before a single one is scanned — more than the headroom. The base64 leaf is the way past this and not a way around it: it is wider because it drops the sweep, not because the hash got cheaper. `boundary.nr`'s own table has the compiled numbers: 4,096 bytes of chunk with 32 KiB of halo is already 2,026,571, over the wall on halo alone, and a 32 KiB chunk is 7,656,735, four times it.

**A bigger `MAX_INVOICE_LEAVES`.** The 1.8M wasm32 wall is not what bounds the escrow — it is two orders of magnitude under it — but a MEGA circuit has a different ceiling. ClientIVC proves against a structured trace whose per-block capacities are fixed ahead of time, and `AZTEC_TRACE_STRUCTURE`, the one bb's own client-IVC entry point uses, sums to 242,024 rows. Eleven slots at 231,759 sit just inside that sum; twenty-two at 407,783 are outside it outright. Which block fills first is what actually decides, and `bb gates` does not break the count down by block, so eleven is a budget rather than a proven maximum.

Eleven slots is 45,056 bytes of signed body when every chunk is swept, and 135,936 when all but the last is base64. A body longer than that has no witness, and that is the one thing the fold tree could do that this cannot: its depth grew with the body and its top circuit did not.

The lever, before the trace is: **stop paying for the proofs twice.** A private function hashes every argument into its own `args_hash`, and a slot's arguments are 465 fields — a 410-field proof and a 55-field claim. At the measured ~30 gates a Poseidon2 permutation that is about 4,700 of the 16,002, and the proof is three quarters of it. A proof is a prover-chosen witness whether it arrives as an argument or as an unconstrained oracle hint, and nothing downstream reads it out of the args hash — so fetching it as a hint would take the slope to roughly 11,900 and eleven slots to about 186,000, without weakening anything.

## The changes that are open

### 1. Ship the verification keys — removes the setup

The two keys are deterministic functions of two committed artifacts. Computing them at run time costs 9.8s and 11.6s.

Compute them at pack time and commit them beside the circuits, so `circuitSource` answers for keys the way it already answers for artifacts, and `port.vk` becomes a lookup. The drift guard is the one `circuitArchive.test.ts` already applies to artifacts: where both a compiled and a committed copy exist, their hashes must agree.

### 2. Verify at the escrow, not at every proof — removes ~20%

Every leaf proof is verified today, and per-proof verification is a development assertion rather than a soundness requirement. A recursive verification inside a circuit does not decide anything at proving time: it reduces the proof to a pairing check and defers it into the verifier's accumulator. So the escrow builds a transaction happily over a leaf that does not verify — and the transaction's own proof then verifies false.

Keep per-proof verification behind a flag, default on under test and off in the extension. What it buys under test is the failure named, by chunk, instead of one false transaction at the end of eleven proofs.

### 3. Pipeline witness generation against proving — up to 25%

`proveLeaves` runs strictly sequentially, and each leaf reads only the claim before it, so a leaf's witness can be built while the previous one proves. That overlaps witness generation against proving at no gate cost.

Proofs themselves must stay sequential. bb.js already takes every hardware thread for one proof, so two at once split the same cores for no gain, and peak memory measured in the browser is 5–6 GiB for one — two would not fit. The pipeline depth is therefore one witness ahead, not a pool.

## What actually moves the total

Only a cheaper leaf. Every gate saved is headroom, headroom is chunk size, and chunk size is the leaf count — so the saving compounds. The base64 leaf is that argument taken to its end for the bytes it applies to: at 112.37 gates a byte against a swept chunk's 197.95, and a fifth of the fixed cost, it holds 3.2 times the bytes in one slot.

What is left on it is the hash, which is 72.8 of its 112.37 and cannot be dropped — `bh=` covers every byte of the body. The other 39.6 is the alphabet test, and the cheapest form measured is three range tests and four equalities; folding `A-Z` onto `a-z` with `c | 32` to save a range test costs 1.0 gates a byte more than it saves, because a bitwise operation on a `u8` decomposes it.

### What the base64 leaf still owes

`sweep::scan_reference` is a placeholder in every leaf kind, so the two agree today by both doing nothing. They will not agree when it lands. `\b(invoice|inv|receipt|bill|statement)\s*(no\.|no|number|#|:)\s*(token)` matches inside the base64 alphabet — every byte of `+invoiceno1234` is admitted — so a base64 leaf will then either run the real scanner at the same per-byte cost a swept chunk pays, which at the design's estimated 90 gates a byte would cut its width from 13,184 to about 8,150, or the design will have to accept that a reference printed inside a base64 payload goes unfound. Nothing decides that yet; the amount and the payout account are unaffected either way.
