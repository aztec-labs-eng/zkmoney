# How many leaf verifications one transaction holds

Measured 2026-09-10 on real client-proved transactions. Every number below is read off bb's own log lines; nothing is estimated from gate counts.

## The answer

**11 leaf verifications per transaction, which is one `INVOICE_BATCH` fold call.** A second fold call does not prove: the ECCVM overflows its fixed 32,768 rows at 35,832. The op queue, which `TOPOLOGY.md` reasoned from, admits three batches (3,690 of its 3,758 usable ops) and only refuses the fourth, so it was never the binding limit. The ECCVM is, at 1,276 rows per recursive verification, and it binds 2.4 times sooner than the op count suggested.

If the batch constant were raised so one fold call took every leaf, the ECCVM would hold **19 verifications (20 at the margin, 21 never)**. Splitting the same leaves across calls buys nothing, because the ECCVM is one table for the whole transaction and a second call adds its own kernel step on top.

For `docs/paylink/pdf-invoice-proof.md` this is the "under 12" world, and slightly worse: Harbour Freight's 12 leaves need two batches and do not fit as built; they fit a single 19-slot batch, and the Lexware invoice (27) and the Xero invoice (58) fit neither.

## What was proved

`PaylinkEmail::deposit_with_invoice` calling `fold_invoice_leaves` (`packages/contracts/contracts/paylink/paylink_email/src/main.nr`, `INVOICE_BATCH = 11`), leaves and keys in capsules as `invoice_escrow::hint` reads them, on the sandbox with PXE proving on, from a Schnorr test account through the SponsoredFPC, funded from a `TestToken`. Bodies of 1, 12, 23 and 34 leaves, so 1, 2, 3 and 4 batches, 11, 22, 33 and 44 verifications. Every slot of a batch is verified whether or not it is counted, so the 1-leaf body costs the same 11 verifications as an 11-leaf one.

Source snapshot: commit `b84ac82a2` of this branch, extracted with `git archive` into `/tmp/eccvm/repo` and compiled there, because the working tree was being edited by another lane during the run. The compiled contract carries `fold_invoice_leaves(carry, have_carry, batch_index, leaf_count, leaf_vkey_hash, final_leaf_vkey_hash, base64_vkey_hash)` and a derived Chonk VK for every private function. Toolchain: bb 5.2.0-nightly.20260807, nargo 1.0.0-beta.25, `@aztec/*` 5.2.0.

Two things the run did not have, neither of which touches the private proof that was measured:

- `PaylinkProofTierRegistry` has `MAX_ROLES = 4`, so `ROLE_INVOICE_B64 = 4` has no slot and cannot be admitted. The public phase of every `deposit_with_invoice` therefore reverts at `assert_tier_admits`. The node still verified and included the transaction (`executionResult: "reverted"`, `status: "proven"`), which is the check that the client proof is real.
- The token is `TestToken`, not `OxideToken`. The fixed cost of a transaction may differ with the real token; the per-batch slope does not, because the fold calls are the only thing that changes between rows of the table.

## Commands

Leaf proofs (`packages/mail-extension` node port over the compiled circuits; `leaves.ts` is a scratch script that signs a synthetic invoice of N leaves with a fresh RSA key, runs `proveLeaves`, and dumps `invoiceDepositArgs` + `invoiceCapsules`; `MAX_INVOICE_LEAVES` was raised to 44 in the scratch copy only, for the 34-leaf body):

```
cd /tmp/eccvm/repo/packages/contracts/contracts/paylink/paylink_email && VERSION=5.2.0 aztec compile --silence-warnings
cd /tmp/eccvm/repo/packages/contracts/circuits/invoiceTree/{leaf,leaf_final,leaf_b64} && aztec-nargo compile --silence-warnings
tsx scratch/leaves.ts 1 ; tsx scratch/leaves.ts 12 ; tsx scratch/leaves.ts 23 ; tsx scratch/leaves.ts 34
```

Sandbox and proving (the runner deploys `TestToken` and the registry, seeds `TIER_INVOICE` with the leaf and final-leaf key commitments, publishes the escrow class, registers a fresh escrow per transaction with real keys and `additionalScopes: [escrow]`, and sends each deposit through `BaseWallet.prototype.sendTx`, which is the request build + `pxe.proveTx` + `node.sendTx` path without the SDK wallet's public pre-simulation):

```
ANVIL_PORT=28545 P2P_PORT=42400 aztec start --local-network --port 28080 --admin-port 28880
BB_VERBOSE=1 LOG_LEVEL=info BB_THREADS=32 tsx run.ts invoice-23.json invoice-34.json invoice-12.json invoice-1.json
```

How the bb lines are reached: bb prints `Num rows in the ECCVM` with `vinfo`, gated by `verbose_logging`, which `barretenberg/common/log.cpp` sets from `BB_VERBOSE=1` (the CLI's `-v`/`--verbose_logging` sets the same flag). The PXE proves through bb.js's process-wide async `Barretenberg` singleton, and bb.js pipes the `bb msgpack run` child's stderr only when that singleton was created with a `logger`. The PXE does not create it: `@aztec/foundation`'s poseidon does, first and without one, so the prover's own logger never attaches. The runner calls `Barretenberg.initSingleton({ threads, logger })` before creating the PXE, and the logger prefixes each line with `[bb]`.

What the line means (`eccvm_flavor.hpp`, v5.2.0): `num_rows = max(point_table_rows, msm_rows, transcript_rows) + TRACE_OFFSET`, then `BB_ASSERT_LTE(dyadic_num_rows, ECCVM_FIXED_SIZE)` with `ECCVM_FIXED_SIZE = 2^CONST_ECCVM_LOG_N = 2^15 = 32,768` (`constants.hpp`). The op queue is `2^CONST_OP_QUEUE_LOG_SIZE = 4,096` ops, of which the hiding kernel's 331 are appended at a fixed offset, so `merge_with_fixed_append_offset` refuses more than 3,758 ops before it.

## bb's lines, verbatim

Each transaction's `Chonk: accumulating` list is the circuits folded, in order. `Goblin: num ultra ops` is the whole transaction's op queue including the hiding kernel; `Num rows in the ECCVM` is the whole transaction's ECCVM.

`deposit_with_invoice`, 1 leaf, 1 batch, 11 verifications (proved; node receipt `status=proven executionResult=reverted`, the public revert above):

```
[bb] Chonk: accumulating SchnorrInitializerlessAccount:entrypoint
[bb] Chonk: accumulating SponsoredFPC:sponsor_unconditionally
[bb] Chonk: accumulating PaylinkEmail:deposit_with_invoice
[bb] Chonk: accumulating private_kernel_init_3
[bb] Chonk: accumulating PaylinkEmail:fold_invoice_leaves
[bb] Chonk: accumulating HandshakeRegistry:non_interactive_handshake
[bb] Chonk: accumulating TestToken:transfer
[bb] Chonk: accumulating private_kernel_inner_3
[bb] Chonk: accumulating SchnorrInitializerlessAccount:verify_private_authwit
[bb] Chonk: accumulating HandshakeRegistry:non_interactive_handshake
[bb] Chonk: accumulating private_kernel_inner_2
[bb] Chonk: accumulating private_kernel_reset_tail_to_public
[bb] Chonk: accumulating hiding_kernel
[bb] Goblin: num ultra ops = 2058
[bb] Num rows in the ECCVM: 21356
[bb] Translator circuit size: 8192
[16:25:01.117] INFO: pxe:bb:native Generated ClientIVC proof {"eventName":"client-ivc-proof-generation","duration":9290.271334999998,"proofSize":4054,
```

`deposit_with_invoice`, 12 leaves, 2 batches, 22 verifications (same circuits plus a second `fold_invoice_leaves`; kernels `init_3, inner_3, inner_3, reset_tail_to_public, hiding_kernel`):

```
[bb] Goblin: num ultra ops = 2999
[bb] Num rows in the ECCVM: 35832
BBApiException: Assertion failed: (dyadic_num_rows <= ECCVM_FIXED_SIZE)
  Left   : 65536
  Right  : 32768
  Reason : The ECCVM circuit size has exceeded the fixed upper bound! Fixed size: 32768 actual size: 65536
```

`deposit_with_invoice`, 23 leaves, 3 batches, 33 verifications (three `fold_invoice_leaves`; kernels `init_3, inner_3, inner_3, inner, reset_tail_to_public, hiding_kernel`):

```
[bb] Goblin: num ultra ops = 4021
[bb] Num rows in the ECCVM: 50898
BBApiException: Assertion failed: (dyadic_num_rows <= ECCVM_FIXED_SIZE)
  Left   : 65536
  Right  : 32768
  Reason : The ECCVM circuit size has exceeded the fixed upper bound! Fixed size: 32768 actual size: 65536
```

`deposit_with_invoice`, 34 leaves, 4 batches, 44 verifications (four `fold_invoice_leaves`; kernels `init_3, inner_3, inner_3, inner_2, reset_tail_to_public, hiding_kernel`). This one fails before the ECCVM is built, at the merge; `prior_subtables_size` is every op before the hiding kernel:

```
BBApiException: Assertion failed: (prior_subtables_size <= offset)
  Left   : 4631
  Right  : 3758
  Reason : Merged table size exceeds fixed append offset. This means that there are too many ops before the last subtable. The last subtable doesn't fit at the end of the op queue.
```

The baselines, no recursive verification anywhere:

```
deposit (no invoice)                 [bb] Goblin: num ultra ops = 1117   [bb] Num rows in the ECCVM: 6752
TestToken transfer, 1 call           [bb] Goblin: num ultra ops = 880    [bb] Num rows in the ECCVM: 4982
TestToken transfer, 2 calls batched  [bb] Goblin: num ultra ops = 802    [bb] Num rows in the ECCVM: 4557
mint_to_private                      [bb] Goblin: num ultra ops = 802    [bb] Num rows in the ECCVM: 4491
publish class + instance             [bb] Goblin: num ultra ops = 643    [bb] Num rows in the ECCVM: 3344
set_tier_vkeys / set_token_scale     [bb] Goblin: num ultra ops = 565    [bb] Num rows in the ECCVM: 2853
```

The 1-batch and 2-batch transactions were proved in two separate passes each (fresh PXE, fresh token, registry and escrow) and gave identical op and row counts both times. `Translator circuit size` was 8,192 on every transaction that reached it; at two rows per op it cannot bind before the op queue does.

## Leaf count against rows and ops

| leaves | batches | verifications | app circuits | kernels | ultra ops | ECCVM rows | of 32,768 | result |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0 (`deposit`) | 0 | 0 | 7 | 5 | 1,117 | 6,752 | 21% | proved, mined |
| 1 | 1 | 11 | 8 | 5 | 2,058 | 21,356 | 65% | proved, mined (public revert on role 4) |
| 12 | 2 | 22 | 9 | 5 | 2,999 | 35,832 | 109% | ECCVM overflow |
| 23 | 3 | 33 | 10 | 6 | 4,021 | 50,898 | 155% | ECCVM overflow (op queue would have passed: 3,690 of 3,758 before the hiding kernel) |
| 34 | 4 | 44 | 11 | 6 | 4,631 before the hiding kernel | not built | | op queue overflow at the merge |

## The fit

Per batch, from the three consecutive differences (0 to 1, 1 to 2, 2 to 3 batches): +941, +941 and +1,022 ops, and +14,604, +14,476 and +15,066 rows. The third difference carries one more kernel circuit (`private_kernel_inner`, the 81 extra ops), which the other two do not, so the per-batch cost is 14,540 ± 64 rows for 941 ops.

Those 941 ops are the fold call's own 863 (`79 × 11 − 6`, the `ecc_op` block `TOPOLOGY.md` measured) plus 78 for the kernel that verifies one more app circuit. Kernel-side ops cost 5.4 to 7.2 rows each across the baselines (one more app circuit between `set_tier_vkeys` and the class publish: +78 ops, +491 rows; between the two transfers: +78, +425; between the class publish and the mint: +159, +1,147), and the 2-to-3 batch step agrees at 526 rows for 81 ops. Taking 6.4 ± 0.9 rows per kernel op:

- **rows per recursive leaf verification: (14,540 − 78 × 6.4) / 11 = 1,276 ± 12**, which is 16.3 rows per op of the verification's 78.5. That ratio is the point: an ECCVM row sized for 8 rows per op (32,768 / 4,096) holds half a recursive verification's ops, because a recursive Honk verifier's ops are almost all scalar multiplications inside batch multiplications, and each of those costs its 8 MSM rows plus 8 precomputed-table rows, where an addition costs one.
- **fixed cost of the transaction around the folds: 6,816 rows** (21,356 − 14,540; the `deposit` baseline is 6,752), plus about 500 rows for each fold call's kernel step.

Ceiling, as built: `6,816 + b × 14,540 ≤ 32,768` gives `b = 1`, one batch, 11 verifications, with 11,412 rows spare. In one fold call of `V` slots: `6,816 + 500 + 1,276 V ≤ 32,768` gives `V ≤ 19.9`. At 19 the margin is 1,200 rows; at 20 the total lands about 70 rows over with a ±300-row band, so 20 is a coin toss that a lighter kernel set could win; 21 is out by 1,350. **19 verifications, +1 at best.**

## What this does and does not say

- It counts leaf verifications, not leaves. Slots past the last leaf are still verified, so the per-invoice number is `11 × ceil(leaves / 11)` today and would be `leaves` at a batch of 19.
- The leaves were proved for `noir-recursive-no-zk` (410-field proofs), which is what the escrow verifies today. A ZK target adds commitments to verify, so it would cost more rows per verification, not fewer.
- The fixed cost is a transaction with the SponsoredFPC and `TestToken`; the wallet's real path (an FPC plus `OxideToken`) may sit a few hundred rows either side of 6,816. That moves the 19 by at most one, and the 11 not at all.
- Batching does not multiply the budget, exactly as `TOPOLOGY.md` said of the op queue; it now also cannot reach the op queue's three batches, because the ECCVM refuses the second.

## A slot under `if` still pays

Measured 2026-09-11 with `bb gates -s chonk` (bb 5.2.0-nightly.20260807, nargo 1.0.0-beta.25), which prints the Mega circuit's `ecc_op` block: two rows per op, the ops the transaction's ECCVM will hold. Two four-slot circuits over the same 115-field key and 410-field proofs, `verify_proof_with_type` on every slot in one and under `if i < n` in the other:

| circuit | ecc_op rows | ops | arithmetic |
| --- | --- | --- | --- |
| every slot | 620 | 310 | 15,467 |
| `if i < n` | 620 | 310 | 19,699 |

310 is `79 × 4 − 6`, the per-verification cost the fit above uses. The predicate does reach bb: nargo emits `BLACKBOX::RECURSIVE_AGGREGATION ... predicate: w1768`, and bb uses it only to make a skipped slot satisfiable. A zero proof under a false predicate proves, where the unconditional circuit refuses one at witness construction (`bn254_commitment point at infinity must be canonical`). The verifier circuit and its ops are built either way, so a skipped slot needs no padding proof and still costs its 1,276 rows.

The compiled contract at `INVOICE_BATCH = 18` and `MAX_PAGE_LEAVES = 12`, one function at a time:

| function | ecc_op rows | verifications |
| --- | --- | --- |
| `deposit` | 0 | 0 |
| `deposit_with_invoice` | 0 | 0 |
| `fold_invoice_leaves` | 2,832 | 18 |
| `deposit_with_pdf_invoice` | 2,200 | 14: inflate, objects and twelve page slots, whatever `page_leaf_count` says |

So `deposit_with_pdf_invoice` is a 32-verification transaction at any page count: about `6,816 + 500 + 32 × 1,276 = 48,100` rows against 32,768. It does not prove as built, and no value of `MAX_PAGE_LEAVES` changes that while the body fold keeps its 18 slots: the two share the 19, and the body's 18 leave one. What spends the budget is the compiled slot count of every function in the transaction, not the invoice. A PDF invoice fits only when the slots a transaction pays are chosen for the invoice: narrower fold calls chained, each about 500 rows of kernel, or an entry point per shape, and a browser join for anything past about 17 verifications in all.

```
nargo compile --silence-warnings                      # each four-slot circuit
bb gates -s chonk -b target/<name>.json
bb gates -s chonk -b <one function's {"bytecode"} from paylink_email-PaylinkEmail.json>
```

## The fold shaped per invoice, and the page roots

Measured 2026-09-11 with `bb gates -s chonk` on the compiled contract, after the fold was split into one `#[only_self]` function per width and `deposit_with_pdf_invoice` was made to verify page roots rather than page leaves. A body of `n` leaves is folded by one call per set bit of `n`, widest first (`_fold_body`), so every slot is a leaf and a short body pays for what it has:

| function | gates | ecc_op rows | verifications |
| --- | --- | --- | --- |
| `fold_invoice_leaves_16` | 186,225 | 2,516 | 16 |
| `fold_invoice_leaves_8` | 98,861 | 1,252 | 8 |
| `fold_invoice_leaves_4` | 55,179 | 620 | 4 |
| `fold_invoice_leaves_2` | 33,337 | 304 | 2 |
| `fold_invoice_leaves_1` | 22,416 | 146 | 1 |
| `deposit_with_invoice` | 364,835 | 0 | 0 |
| `deposit_with_pdf_invoice` at `MAX_PAGE_ROOTS = 4` | 446,518 | 936 | 6: inflate, objects, four root slots |

Each width is `79 × W − 6` ops, as before; what changed is that `W` is chosen by the invoice. Against the fit above (6,816 fixed, about 500 a fold call, 1,276 a verification) the transaction pays `6,816 + 500 × popcount(n) + 1,276 × n` for a text body, and `1,276 × 6` more with a PDF. The two-page corpus invoice (5 body leaves, 9 page leaves folded to 3 roots) is `6,816 + 1,000 + 11 × 1,276 = 21,852` rows; the one-page 23-leaf invoice (8 body leaves, 3 roots) is `6,816 + 500 + 14 × 1,276 = 25,180`; before this both were 32 verifications and did not prove. An 18-leaf body still fills the budget on its own, so the 50-leaf corpus invoice, whose envelope is 18 base64 leaves, needs the body folded in the browser too, which is the body node deleted at `3d37384b1`.

Page leaves are folded in the browser by `page_node` (1,439,615 Ultra gates, two children, the same 105-field claim in and out; `page_figures` is 1,757,312 at its 930-byte window with the trimmed pen and the currency mask, measured with `bb gates -t noir-recursive-no-zk`; at 961 bytes the mask put it 111 gates over the 1,800,718 wall), so a page of any length is a few roots to the escrow: at `MAX_PAGE_ROOTS = 4` the six corpus PDFs fold in 2 to 4 levels into 3 or 4 roots each, at 7 to 50 node proofs. A root slot is paid whether or not it is filled, like every slot; four is a root a page for the invoices that fit the transaction at all.

## One invoice paid, end to end on the sandbox

Measured 2026-09-11 through `test/browser/escrowPay.spec.ts`. The pay page proved the demo invoice (one leaf) in Chromium at 4 threads in 2 m 6 s and Bridge's signed delivery in 32 s, and the invoice service sent ONE transaction carrying both proofs: `PaylinkInvoice::fund` pulls what the terms bind, `claim` verifies the leaves, the payout proof and every equality — including the two signing keys the terms commit to — spends the invoice at `InvoiceNullifiers`, and withdraws to the deposit address Bridge named. The account is a Schnorr initializerless one, the fee payer SponsorFPC, the token OxideToken with its TEE capsules.

```
[bb] Chonk: accumulating SchnorrInitializerlessAccount:entrypoint
[bb] Chonk: accumulating SponsorFPC:fee_entrypoint_private
[bb] Chonk: accumulating PaylinkInvoice:fund
[bb] Chonk: accumulating private_kernel_init_3
[bb] Chonk: accumulating OxideToken:transfer
[bb] Chonk: accumulating SchnorrInitializerlessAccount:verify_private_authwit
[bb] Chonk: accumulating PaylinkInvoice:claim
[bb] Chonk: accumulating private_kernel_inner_3
[bb] Chonk: accumulating PaylinkInvoice:fold_invoice_leaves_1
[bb] Chonk: accumulating InvoiceNullifiers:consume
[bb] Chonk: accumulating OxideToken:withdraw
[bb] Chonk: accumulating private_kernel_inner_3
[bb] Chonk: accumulating OxideToken:publish_da
[bb] Chonk: accumulating private_kernel_inner
[bb] Chonk: accumulating private_kernel_reset_tail
[bb] Chonk: accumulating hiding_kernel
[bb] Goblin: num ultra ops = 1578
[bb] Num rows in the ECCVM: 11501
[bb] Translator circuit size: 8192
```

11,501 rows of 32,768 at TWO recursive verifications: one leaf inside `fold_invoice_leaves_1`, and the payout proof inside `claim`. The fixed cost is what the rest of the transaction spends, so the headroom is `(32,768 - 11,501) / 1,276`, about sixteen more verifications — a body of seventeen leaves, or fewer leaves beside the attachment lanes. The kernel set ends in `private_kernel_reset_tail`, so the transaction has no public phase.

Per function with `bb gates -s chonk`, against 2^19 = 524,288: `claim` 345,784, `claim_pdf` 427,615, `fold_invoice_leaves_1` 22,401, `fund` 7,636, `refund` 8,413. The text claim is smaller than the deposit-time design it replaces (371,260) because the payout proof is one verification where the escrow used to carry none, and nothing else moved.

Measured again on 2026-09-11 after the two signing keys became terms: `claim` fell 2,789 gates and `claim_pdf` 2,763, which is the two Schnorr admission checks leaving the circuit, while `fund` and `refund` each rose about 59 for the two extra fields in the terms hash. The escrow verifies no operator signature at all now — the address commits to the DKIM key and to Bridge's webhook key, and the claim asserts each proof against the terms.

What L1 saw: the escrow burned the funded amount, the portal took the flat processor tip, and the deposit address held exactly `112240000000000000000` base units — the source amount Bridge asked for, to the unit.
