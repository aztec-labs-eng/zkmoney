# What the split costs, and which changes are open

Timings measured on a 192-core host, node build, over a body of three chunks — 8,292 bytes, at the 4,096-byte chunk that run used — unless said otherwise. Browser numbers differ in absolute terms and not in proportion. What the table is about is the shape of a run: setup is fixed, and folding's share rises with the tree. Both hold at any chunk width; only the chunk count a given body splits into moves.

## Where the gates go

An invoice costs one leaf proof per 5,120 bytes of signed body, and two private functions on the escrow: one that verifies a batch of leaves and folds them, and one that decides what the folded body claims. Measured with `bb gates`, and with `bb gates -s chonk` for the contract functions, which are MEGA:

| | gates |
| --- | --- |
| interior leaf | 1,622,188 |
| final leaf | 1,685,594 |
| `PaylinkEmail::deposit`, no proof in it at all | 42,692 |
| `PaylinkEmail::deposit_with_invoice`, no leaves in it at all | 52,704 |
| `PaylinkEmail::fold_invoice_leaves`, one leaf slot | 22,804 |
| four slots | 55,015 |
| eleven slots | 130,111 |

Linear to within 36 gates across those three counts: **12,067 fixed a fold call and 10,730 a slot.**

So an eleven-chunk body is 16,221,880 + 1,685,594 of leaves against 182,815 of escrow — the escrow is 1% of the total, and the leaves are everything.

That is the whole reason there is no aggregation tree. Verifying one leaf proof inside another **Ultra** circuit costs 681,881 gates, which caps a verifier at two children and makes an N-chunk body 2N−1 proofs; the joins alone were 1,430,157 gates each, 14.3M on an eleven-chunk invoice and 46% of its total. The same `verify_proof_with_type` opcode compiled as MEGA is a twentieth of that, and an Aztec private function is MEGA — so the deposit transaction, which had to be proved anyway, absorbs the whole reduction.

## Why the escrow folds in batches

The fold is one `#[only_self]` function per width, 16, 8, 4, 2 and 1 slots, and `_fold_body` calls one per set bit of the leaf count, widest first, handing the running claim across as each call's return value; `invoice_escrow::finalize` closes the chain's two open ends once at the end. One transaction, one fee, one atomic claim, and no note between calls. A conditional private call at witness-determined depth is what that rests on, and it is not assumed: `packages/contracts/contracts/private_call_chain` is a TXE test that drives one to depths 1, 4 and 9.

What batching buys is not a bigger ceiling. It is a cost proportional to the invoice. A slot count fixed in one function's ABI has to be chosen for the longest invoice the escrow will ever accept, and then every invoice pays it — eleven slots is 130,111 gates and 863 ECC ops whether the body is one chunk or eleven. In batches a one-chunk body pays one batch, and a thirty-chunk body pays three.

### What actually bounds the leaf count

Not the circuit. `CONST_FOLDING_LOG_N` is 24, so 16,777,216 rows, and eleven slots is 0.8% of that.

Not a structured trace either. `AZTEC_TRACE_STRUCTURE`, `TraceStructure` and the per-block `fixed_size` capacities they carried were **removed from barretenberg before v5.2.0** and are absent from the pinned source, so the 242,024-row figure earlier drafts of this file reasoned from does not describe anything that ships. Circuits well above it prove routinely: `private_kernel_reset` is 323,345 Mega rows, and it runs in every reset transaction.

What binds is the **goblin ECC op queue, and it is shared by every circuit in the transaction**. `OP_QUEUE_SIZE` is 4,096 ops, of which `UltraEccOpsTable::merge_with_fixed_append_offset` leaves 3,758 usable. One recursive verification is 79 ops: a fold call's `ecc_op` block is 1,726 rows at eleven slots, two rows to the op, so 863 = 79 x 11 − 6. Each kernel costs the same 79 per app circuit it verifies, and `deposit_with_invoice` now costs 0 because it verifies nothing itself.

So the budget is spent by the transaction and not by the call, and **batching does not multiply it**: three batches is 2,589 ops plus roughly 630 of kernels, inside 3,758; four batches is 3,452 plus roughly 710, outside it. About thirty-three leaves, then — and what the batching contributes is making those reachable without charging a one-chunk invoice for thirty-three verifications.

**Measured since, and it binds first.** The ECCVM is fixed at 32,768 rows for the whole transaction, and on real client-proved deposits it costs 6,816 rows fixed plus 1,276 ± 12 per recursive verification (`circuits/invoiceTree/ECCVM.md`): one batch of eleven proves at 21,356 rows and a second batch does not, at 35,832. The op queue admits three batches and was never the limit. So the transaction holds about nineteen verifications (twenty is a coin toss, twenty-one never), and a slot under a predicate pays the same as a filled one, which is why the widths are chosen by the invoice rather than fixed: a five-leaf body pays five verifications and two calls. `MAX_INVOICE_LEAVES` is eighteen for the margin, refused at plan time past it.

At 5,120 bytes a chunk, thirty-three leaves is 168,960 bytes of signed body. The other half of the reach is the leaf kind rather than the slot count: a base64 leaf owns 13,184 bytes for 1,493,307 gates, because a region provably in the base64 alphabet contains no candidate at all. The batching lifts how many slots a body may use; the cheaper leaf lifts how many bytes a slot covers.

## The proofs ride in capsules, not in arguments

A slot costs 10,730 gates rather than the 16,002 it cost when the leaves were arguments, and the difference is arg hashing. A private function hashes every argument into its own `args_hash`, and a slot's arguments are 459 fields — a 410-field proof and a 49-field claim. Passing those down a chain of calls would have hashed them twice over, once in each circuit, and would have forced every batch's arguments into its caller's, which is quadratic in the batch count.

So `fold_invoice_leaves` takes neither the leaves nor the two verification keys as arguments. It reads them from capsules the transaction request carries. Nothing is weakened by that, and for a sharper reason than "a proof is prover-chosen": `verify_leaf` passes the CLAIM as the proof's public inputs, so the statement every verification accepts is still hashed — only the witness satisfying it moves out. A hinted claim must still be the public inputs of a real leaf proof, and a hinted key must still commit to the hash the registry admitted.

Capsules rather than PXE's `resolveCustomRequest` hook, which would also have worked and measures identically, because PXE re-executes the private functions when it proves: a hook answering per call could answer differently between simulating and proving, and the proof would then be of a different set than the wallet checked. A capsule is fixed for the request.

This cuts cost and not the ceiling — the `ecc_op` block is unchanged by it. `deposit_with_invoice` fell from 231,759 gates to 52,704 for the same reason, having stopped carrying about 5,000 fields of leaves it never read.

What it costs, and it is worth naming: the account's passkey signature over `args_hash` no longer covers which proof set was proved against. That is a determinism property, not a soundness one — a substituted proof is a different witness for a bit-identical statement. `claim` must not get the same treatment, because it is `#[authorize_once]` and its `args_hash` IS the authwit inner hash.

## The wall, and what it forecloses

An interior leaf is 1,622,178 gates, a final leaf 1,685,584 and a fold 1,430,157, against a ceiling near 1.8M — the wasm32 address space, not the machine. The final leaf is the binding circuit and sits at 94% of it.

**Wider chunks are spent, not open.** `CHUNK_BYTES` is the one lever that pays twice, because a leaf avoided is a leaf proof and the fold above it. It is set at 5,120, the widest the final leaf fits with room to spare: 5,632 — the width at which an eleven-leaf body becomes eight — measures 1,786,934, which is 13,066 under the wall and therefore refused. Widening further means finding gates elsewhere first, and there is a claim on those gates already: classify-parity is costed at 90,858 on the final leaf, which this width does not have room for. `invoice_claim::CHUNK_BYTES` carries the slopes and the trade.

**A bigger `MAX_INVOICE_LEAVES`.** The 1.8M wasm32 wall is not what bounds the escrow — it is two orders of magnitude under it — but a MEGA circuit has a different ceiling. ClientIVC proves against a structured trace whose per-block capacities are fixed ahead of time, and `AZTEC_TRACE_STRUCTURE`, the one bb's own client-IVC entry point uses, sums to 242,024 rows. Eleven slots at 231,759 sit just inside that sum; twenty-two at 407,783 are outside it outright. Which block fills first is what actually decides, and `bb gates` does not break the count down by block, so eleven is a budget rather than a proven maximum.

So the folding fraction is not addressable by re-shaping the tree. It moves when a leaf or a fold gets cheaper, or when there are fewer of them — which is what the chunk width buys.

The lever, before the trace is: **stop paying for the proofs twice.** A private function hashes every argument into its own `args_hash`, and a slot's arguments are 465 fields — a 410-field proof and a 55-field claim. At the measured ~30 gates a Poseidon2 permutation that is about 4,700 of the 16,002, and the proof is three quarters of it. A proof is a prover-chosen witness whether it arrives as an argument or as an unconstrained oracle hint, and nothing downstream reads it out of the args hash — so fetching it as a hint would take the slope to roughly 11,900 and eleven slots to about 186,000, without weakening anything.

**The classifier's own vocabulary.** `features.nr` carries 16 labels and `@obsidion/mail-core` carries 61, so the escrow scores an invoice under a table that is not the one the payer was shown. Porting the reference table in was estimated at 90,858 gates and measured at **361,516** — the final leaf goes to 2,047,181, which is 246,463 over the wall:

| | interior leaf | final leaf |
| --- | --- | --- |
| 16 labels | 1,622,259 | 1,685,665 |
| 61 labels | 1,983,775 | 2,047,181 |

Both leaves move by the same 361,516, because the cost is entirely the shared `features::local`. Two things the estimate got wrong. The window does NOT narrow usefully: `LABEL_SPAN` falls from 140 to 136, because the longest reference label is 16 bytes against the current table's 20, but the scan compares at `LABEL_GAP + 1` = 121 positions either way and that is the term that matters — the narrowing is worth about 10,000 gates on the rolling pack. And a Field equality costs about 4.3 gates, not 1: the comparison count goes 121 x 16 to 121 x 61 per candidate over 16 candidates, +87,120 equalities, which at 4.3 is the whole gap.

Narrowing the chunk does not pay for it either, because label extraction is bounded by `MAX_CHUNK_CANDIDATES` rather than by `CHUNK_BYTES`: recovering 246,463 gates at 197.95 a byte means about 3,840 bytes of chunk, landing near 1,794,000 — six thousand under the wall, which is not a margin. **So the leaf keeps its 16 labels, the extension mirrors that table rather than the reference, and closing the gap means restructuring the per-position fan-out** — comparing once per distinct label length instead of once per label, or bucketing the table — not finding 361,516 gates somewhere else.

One thing the port would also cost outright: `"grand total"` is in the leaf's table and not in the reference's, so a body naming a grand total would fall back to the bare `"total"`.

## The changes that are open

### 1. Ship the verification keys — removes the setup

The two keys are deterministic functions of two committed artifacts. Computing them at run time costs 9.8s and 11.6s.

Compute them at pack time and commit them beside the circuits, so `circuitSource` answers for keys the way it already answers for artifacts, and `port.vk` becomes a lookup. The drift guard is the one `circuitArchive.test.ts` already applies to artifacts: where both a compiled and a committed copy exist, their hashes must agree.

### 2. Verify at the escrow, not at every proof — removes ~20%

Every leaf proof is verified today, and per-proof verification is a development assertion rather than a soundness requirement. A recursive verification inside a circuit does not decide anything at proving time: it reduces the proof to a pairing check and defers it into the verifier's accumulator. So the escrow builds a transaction happily over a leaf that does not verify — and the transaction's own proof then verifies false.

Keep per-proof verification behind a flag, default on under test and off in the extension. What it buys under test is the failure named, by chunk, instead of one false transaction at the end of eleven proofs.

### 3. Pipeline witness generation against proving — up to 25%

`proveLeaves` runs strictly sequentially, and each leaf reads only the claim before it, so a leaf's witness can be built while the previous one proves. That overlaps witness generation against proving at no gate cost.

Proofs themselves must stay sequential. bb.js already takes every hardware thread for one proof, so two at once split the same cores for no gain, and peak process memory measured in the browser is 7.5–8.4 GiB for one — two would not fit. The pipeline depth is therefore one witness ahead, not a pool.

## What actually moves the total

Only a cheaper leaf. Every gate saved is headroom, headroom is chunk size, and chunk size is the leaf count — so the saving compounds. The base64 leaf is that argument taken to its end for the bytes it applies to: at 112.37 gates a byte against a swept chunk's 197.95, and a fifth of the fixed cost, it holds 3.2 times the bytes in one slot.

What is left on it is the hash, which is 72.8 of its 112.37 and cannot be dropped — `bh=` covers every byte of the body. The other 39.6 is the alphabet test, and the cheapest form measured is three range tests and four equalities; folding `A-Z` onto `a-z` with `c | 32` to save a range test costs 1.0 gates a byte more than it saves, because a bitwise operation on a `u8` decomposes it.

### What the base64 leaf still owes

`sweep::scan_reference` is a placeholder in every leaf kind, so the two agree today by both doing nothing. They will not agree when it lands. `\b(invoice|inv|receipt|bill|statement)\s*(no\.|no|number|#|:)\s*(token)` matches inside the base64 alphabet — every byte of `+invoiceno1234` is admitted — so a base64 leaf will then either run the real scanner at the same per-byte cost a swept chunk pays, which at the design's estimated 90 gates a byte would cut its width from 13,184 to about 8,150, or the design will have to accept that a reference printed inside a base64 payload goes unfound. Nothing decides that yet; the amount and the payout account are unaffected either way.
