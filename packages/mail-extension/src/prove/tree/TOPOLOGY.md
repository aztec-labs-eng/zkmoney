# What the split costs, and which changes are open

Timings measured on a 192-core host, node build, over a body of three chunks — 8,292 bytes, at the 4,096-byte chunk that run used — unless said otherwise. Browser numbers differ in absolute terms and not in proportion. What the table is about is the shape of a run: setup is fixed, and folding's share rises with the tree. Both hold at any chunk width; only the chunk count a given body splits into moves.

## Where the gates go

An invoice costs one leaf proof per 4,096 bytes of signed body, and one private function on the escrow that verifies all of them. Measured with `bb gates`, and with `bb gates -s chonk` for the contract function, which is MEGA:

| | gates |
| --- | --- |
| interior leaf | 1,465,532 |
| final leaf | 1,579,567 |
| `PaylinkEmail::deposit_with_invoice`, one leaf slot | 71,781 |
| four slots | 119,743 |
| eleven slots | 231,759 |
| twenty-two slots | 407,783 |

Exactly linear: 55,787 fixed and 16,002 a slot, at every count measured.

So an eleven-chunk body is 14,655,320 + 1,579,567 of leaves and 231,759 of escrow — the escrow is 1.4% of the total, and the leaves are everything. Of its fixed 55,800, `PaylinkEmail::deposit` with no proof in it at all is 42,692.

That is the whole reason there is no aggregation tree. Verifying one leaf proof inside another **Ultra** circuit costs 681,881 gates, which caps a verifier at two children and makes an N-chunk body 2N−1 proofs; the joins alone were 1,430,157 gates each, 14.3M on an eleven-chunk invoice and 46% of its total. The same `verify_proof_with_type` opcode compiled as MEGA is a twentieth of that, and an Aztec private function is MEGA — so the deposit transaction, which had to be proved anyway, absorbs the whole reduction.

## The wall, and what it forecloses

An interior leaf is 1,622,178 gates, a final leaf 1,685,584 and a fold 1,430,157, against a ceiling near 1.8M — the wasm32 address space, not the machine. The final leaf is the binding circuit and sits at 94% of it.

**Wider chunks are spent, not open.** `CHUNK_BYTES` is the one lever that pays twice, because a leaf avoided is a leaf proof and the fold above it. It is set at 5,120, the widest the final leaf fits with room to spare: 5,632 — the width at which an eleven-leaf body becomes eight — measures 1,786,934, which is 13,066 under the wall and therefore refused. Widening further means finding gates elsewhere first, and there is a claim on those gates already: classify-parity is costed at 90,858 on the final leaf, which this width does not have room for. `invoice_claim::CHUNK_BYTES` carries the slopes and the trade.

**A bigger `MAX_INVOICE_LEAVES`.** The 1.8M wasm32 wall is not what bounds the escrow — it is two orders of magnitude under it — but a MEGA circuit has a different ceiling. ClientIVC proves against a structured trace whose per-block capacities are fixed ahead of time, and `AZTEC_TRACE_STRUCTURE`, the one bb's own client-IVC entry point uses, sums to 242,024 rows. Eleven slots at 231,759 sit just inside that sum; twenty-two at 407,783 are outside it outright. Which block fills first is what actually decides, and `bb gates` does not break the count down by block, so eleven is a budget rather than a proven maximum.

So the folding fraction is not addressable by re-shaping the tree. It moves when a leaf or a fold gets cheaper, or when there are fewer of them — which is what the chunk width buys.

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

Only a cheaper leaf. Every gate saved is headroom, headroom is chunk size, and chunk size is the leaf count — so the saving compounds. At 72.8 gates a byte for hashing alone, a leaf that scanned nothing could hold about 24 KiB, which is what makes the sweep's cost the thing that sets the chunk.
