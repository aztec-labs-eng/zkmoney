# Tree topology: what the shape costs, and which changes are open

Timings measured on a 192-core host, node build, over a body of three chunks — 8,292 bytes, at the 4,096-byte chunk that run used — unless said otherwise. Browser numbers differ in absolute terms and not in proportion. What the table is about is the shape of a run: setup is fixed, and folding's share rises with the tree. Both hold at any chunk width; only the chunk count a given body splits into moves.

## Where a run goes

| | 1 chunk (100 B) | 3 chunks (8,292 B) |
| --- | --- | --- |
| wall | 58.9s | 147.9s |
| setup: four verification keys | 25.3s | 24.1s |
| witness generation | 11.6s | 37.1s |
| proving | 14.1s | 57.3s |
| verification | 29.4s → | 29.4s |
| — of proving, leaves | 14.1s | 38.5s |
| — of proving, folds | 0s | 18.8s |

Setup is fixed: four keys, whatever the body. Of the remaining 124s at three chunks, folding is 37%, and it rises toward 44% as the tree grows, because a tree of N chunks has N leaves and N−1 folds.

Proving is only 46% of the wall. Witness generation is 25% and verification 20%, at roughly 7.4s and 5.9s a proof.

## The wall, and what it forecloses

An interior leaf is 1,622,178 gates, a final leaf 1,685,584 and a fold 1,430,157, against a ceiling near 1.8M — the wasm32 address space, not the machine. The final leaf is the binding circuit and sits at 94% of it.

**Wider chunks are spent, not open.** `CHUNK_BYTES` is the one lever that pays twice, because a leaf avoided is a leaf proof and the fold above it. It is set at 5,120, the widest the final leaf fits with room to spare: 5,632 — the width at which an eleven-leaf body becomes eight — measures 1,786,934, which is 13,066 under the wall and therefore refused. Widening further means finding gates elsewhere first, and there is a claim on those gates already: classify-parity is costed at 90,858 on the final leaf, which this width does not have room for. `invoice_claim::CHUNK_BYTES` carries the slopes and the trade.

**Wider folds.** A fold's cost is two recursive verifications and little else, so ~715,000 each. Three children is ~2.1M, over the wall. Binary is not a choice the planner made; it is the only arity that fits.

So the folding fraction is not addressable by re-shaping the tree. It moves when a leaf or a fold gets cheaper, or when there are fewer of them — which is what the chunk width buys.

## The three changes that are open

### 1. Ship the verification keys — removes the 24s of setup

The four keys are deterministic functions of the four artifacts, and the artifacts are committed. Computing them at run time costs 5.1s, 2.5s, 9.8s and 11.6s for node, root, leaf and final leaf.

Compute them at pack time and commit them beside the circuits, so `circuitSource` answers for keys the way it already answers for artifacts, and `port.vk` becomes a lookup. The drift guard is the one `circuitArchive.test.ts` already applies to artifacts: where both a compiled and a committed copy exist, their hashes must agree.

### 2. Verify at the root, not at every proof — removes ~20%

Every proof is verified today, and per-proof verification is a development assertion rather than a soundness requirement. A recursive UltraHonk verification inside a circuit does not decide anything at proving time: it reduces the child to a pairing check and defers it into the parent's accumulator. A fold therefore proves happily over a child that does not verify — and the resulting proof verifies false. The falseness propagates, so checking the root checks everything beneath it.

Keep per-proof verification behind a flag, default on under test and off in the extension. What it buys under test is the failure named: a fold given the interior leaf's proof against the final leaf's key produced a proof, and that proof verified false — per-proof verification is what turns that into a legible failure rather than a root that is false for no visible reason.

### 3. Pipeline witness generation against proving — up to 25%

`proveTree` runs tasks strictly sequentially, and a fold reads only positions behind it, so a task's witness can be built while the previous task proves. That overlaps the 25% against the 46% at no gate cost.

Proofs themselves must stay sequential. bb.js already takes every hardware thread for one proof, so two at once split the same cores for no gain, and peak memory measured in the browser is 5–6 GiB for one — two would not fit. The pipeline depth is therefore one witness ahead, not a pool.

Expected together, on the measured run: 148s toward roughly 70s, without a gate changing.

## What actually moves the folding fraction

Only a cheaper leaf. Every gate saved is headroom, and headroom is chunk size, and chunk size is the leaf and fold count — quadratically, since both fall together. That is why the pdfText gate work and this document are the same project: at 72.8 gates a byte for hashing alone, a leaf that scanned nothing could hold about 24 KiB, so the sweep's cost is what sets the chunk, and the chunk sets the tree.
