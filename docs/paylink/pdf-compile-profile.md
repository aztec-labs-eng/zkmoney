# PDF circuit compile optimization

Measured 2026-09-13 while rebuilding the invoice circuit archives. Two compiler optimizations address separate bottlenecks: constraint-ancestry caching for `objects_font`, and a cheaper temporary predecessor set in loop-invariant code motion (LICM) for `objects_visit`. Both retain every compiler check. The comparisons below use matched source snapshots; later xref, stream-binding and dictionary corrections change the proof statements and require new verification keys independently of these compiler optimizations.

In the initial font experiment, the canonical `objects_font` archive recompile completed in **200.62 seconds (3 minutes 21 seconds) with all compiler checks enabled** using the local ancestry-cache patch, compared with an observed lower bound of **97 minutes** for the unmodified compiler. The first full-font diagnostic run took 260.03 seconds. Bytecode and ABI are identical for that comparison, and both compilers report the same **eight existing Brillig-constraint warnings**. The canonical recompile is about 29× faster against that lower bound; the runs were under different concurrent workloads, not a controlled benchmark average.

The base compiler is `nargo 1.0.0-beta.25`, noirc `1.0.0-beta.25+75061fab15986eedee4e7d9104ff87dd9fa4ca10`. Three native stack samples of the original worker independently reached `check_for_missing_brillig_constraints::any_ancestor`, `TaintedDescendants::try_constrain` and `Context::constrain_tainted`. Resident memory stayed near 1 GB, with one worker doing the sustained analysis. The original build eventually completed; the 97-minute figure records the last observed running duration rather than a precise final timing. This bottleneck is separate from the file-sized rolling sponge previously removed from `objects_file`.

The [pinned compiler implementation](https://github.com/noir-lang/noir/blob/75061fab15986eedee4e7d9104ff87dd9fa4ca10/compiler/noirc_evaluator/src/ssa/checks/check_for_missing_brillig_constraints.rs) walks expression ancestry repeatedly to connect helper outputs to constraints and their inputs. The [local patch](../../packages/mail-extension/scripts/noir/constraint-ancestry-cache.patch) lazily caches each constraint value's examined ancestors and uses set membership for scalar outputs and set intersection for array descendants. It retains the graph only for the current constraint and re-evaluates predicates against changing constrained-output sets. It preserves the original search's treatment of the first node beyond the depth limit and its exclusion of equivalences directly from the starting node. No check or analysis limit is disabled or reduced.

All **36 checker tests pass**, including the existing checks for missing constraints, array-index handling and assertion order, plus four new regressions. The new graph comparison covers all 4,096 directed-parent/undirected-equivalence graphs on three nodes, all starts, depth limits 0–2 and predicate subsets. Separate tests cover the examined frontier, equivalence cycles and mutable predicate sets. Warning comparison retains multiplicity and compares warning kind, originating source location and call sequence; source-root paths and shifted caller line numbers are excluded. The optimized analysis pass took **90.89 seconds** in the full-font experiment.

## Visit LICM optimization

The first one-node xref-bound visit compile took **907.73 seconds**, including **876 seconds in initial LICM**, even with ancestry caching. A native stack sample reached `ControlFlowGraph::find_blocks_in_loop` through `Loops::hoist_loop_invariants`, with time in `BTreeMap` insertion. LICM reconstructs the predecessor set for each block and uses it only for membership and boolean purity/control-dependence queries.

The combined patch uses `FxHashSet` for this temporary predecessor set. It retains the original backward traversal, visited-node check and stop at the preinserted header. Ordered `Loop.blocks` sets, instruction processing order and loop-unrolling behavior remain unchanged. This lowers the cost of repeated set construction; it does not remove the repeated graph traversals or claim linear overall complexity.

The same visit source compiled in **414.56 seconds (2.19× faster)**, with initial LICM taking **385 seconds**. Peak resident memory fell from 962,312 to 938,540 KiB. Bytecode, ABI and **521,889 gates** are identical. The **four visit Brillig-constraint diagnostics** contain the same complete messages and call stacks, with their emission order differing. These are separate from the eight font warnings, and neither set is resolved by successful compilation.

All **145 LICM tests pass**: 144 existing tests plus an exhaustive comparison of the old and new predecessor walks over 4,096 graph/header/start combinations. Together with the 36 ancestry-checker tests, the builder runs 181 compiler tests. The combined patch is pinned at SHA-256 `f5ecd573cd59b11becd8f46dba3db9661def23f6bc1acff19b832ac1aada29d1`, with upstream revision `75061fab15986eedee4e7d9104ff87dd9fa4ca10` and Rust 1.98.1. A clean build and subsequent verified cache reuse both passed.

This visit comparison predates the dictionary radix correction. That correction prevents repeated dictionary keys from carrying into an invented adjacent key in the occurrence sum; it changes bytecode and verification keys. The corrected visit measures **521,891 gates**. Its new keys must not be described as unchanged by the compiler equivalence experiment.

## Measurements

Diagnostic experiments used temporary crates outside the repository, current local library sources, forced compiles and separate target directories. The final archive recompile used the canonical crate and target. Up to three diagnostics ran concurrently alongside the original rebuild, so these are diagnostic wall times rather than controlled benchmark averages. No invoice data was used. A successful compiler exit can still include existing Brillig-constraint warnings; these timings do not establish soundness.

| Experiment | Compiler checks | Time / result |
| --- | --- | --- |
| Original full `objects_font` | All enabled | Completed after an observed running duration of at least 97 minutes |
| Canonical font archive recompile with ancestry-cache compiler patch | All enabled | 200.62 s; identical bytecode and ABI |
| First full-font diagnostic with ancestry-cache compiler patch | All enabled | 260.03 s; identical bytecode, ABI and eight warnings; 90.89 s in missing-Brillig-constraints check |
| One-node xref-bound visit with ancestry-cache patch only | All enabled | 907.73 s; 876 s in initial LICM; 962,312 KiB peak RSS |
| Same visit with ancestry-cache and LICM set optimizations | All enabled | 414.56 s; 385 s in LICM; 938,540 KiB peak RSS; identical bytecode, ABI, 521,889 gates and four diagnostics |
| Same full font main and dependencies | Only missing-Brillig-constraints check skipped, diagnostic only | 99.27 s; bytecode, ABI and full compiler identity identical to the starting committed font artifact |
| Dictionary scan, 256 bytes / 64 tokens | All enabled | 9.50 s |
| CMap scan, 1,536 bytes / 384 tokens | All enabled | 38.62 s |
| Glyph-row hint and justification | All enabled | 4.96 s |
| Dictionary-derived flag gates CMap scan | All enabled | 83.71 s; 6.32 s in missing-Brillig-constraints check |
| Same flag supplied as a private input and asserted equal to the dictionary result | All enabled | 83.31 s; 7.06 s in that check |
| CMap scan followed by glyph-row hint and justification | All enabled | 84.74 s; 19.44 s in that check |
| Full font, token validity asserted after each byte | All enabled | Stopped at 300 s while checking Brillig constraints |
| Full font, dictionary/CMap validity asserted after each token | All enabled | Stopped at 300 s while checking Brillig constraints |
| Full font, both changes plus per-row validity assertions | All enabled | Stopped at 300 s while checking Brillig constraints |
| Full font with inflation verification removed, component isolation only | All enabled | Stopped at 300 s while checking Brillig constraints |
| Full font with stream framing verification removed, component isolation only | All enabled | Stopped at 300 s while checking Brillig constraints |

The flag experiment does not support blaming the dictionary-derived CMap flag alone. The checkpoint experiments did not bring the full compile below five minutes; their timeouts do not establish their eventual runtime or equivalence. Their source changes remain private experiments. Removing complete checks for component isolation is also diagnostic only and cannot produce a release artifact.

## Reproducing the build and profiling

From `packages/mail-extension`, use `pnpm build:circuits:fast`. The [compiler builder](../../packages/mail-extension/scripts/noir/README.md) pins the upstream source, patch digest and Rust version, checks the regression suite, verifies cached source/binary identity, and passes the resulting compiler explicitly to the normal archive build. The installed `nargo` remains unchanged. `pnpm build:circuits` continues to use it unless `NARGO_BIN` is set.

For per-pass timings on the font alone, run from the repository root. The global target-directory option keeps profiling output separate from the production target:

```sh
PDF_NARGO_BIN="$(node packages/mail-extension/scripts/noir/build-compiler.mjs)"
PDF_PROFILE_DIR="$(mktemp -d)"
cd packages/contracts/circuits/pdfText/objects/font
NOIR_LOG=noirc_evaluator::ssa=trace /usr/bin/time -v \
  "$PDF_NARGO_BIN" --target-dir "$PDF_PROFILE_DIR/target" compile --force \
  > "$PDF_PROFILE_DIR/compiler.log" 2>&1
printf '%s\n' "$PDF_PROFILE_DIR/compiler.log"
```

Use `objects/visit` instead of `objects/font` to profile the visit circuit. `NOIR_LOG` emits SSA pass entry and completion events, including the constraint analyses, without disabling a check; `/usr/bin/time -v` records wall time, CPU time and peak memory on Linux. A stalled pass prints no completion timing until it returns, so the last entry event and a native stack sample identify where it is spending time. The beta.25 CLI does not provide `--benchmark-codegen`. Nargo still locks the crate manifest, so different target directories isolate artifacts but do not make simultaneous compiles of the same crate run concurrently. Do not pack diagnostic output or replace the active production target with it.

The cache builder was also checked against a changed source diff and an altered binary-digest receipt: both refused reuse, then succeeded after restoration. Explicit host and output-directory arguments were tested against conflicting Cargo environment settings and still produced the executable named in the receipt. The optimization is a local patch pending upstream adoption, not a published Noir release. The compiler's standard artifact version string omits its dirty flag, so the cache receipt records the patch and binary digests explicitly. The circuit source and proof statement remain unchanged; this optimization does not complete PDF settlement or model-to-circuit integration.

The earlier reconciliation at repository HEAD `5b972906c` was a historical checkpoint: it verified 15 archives against the sources then on disk, checked executable identities against their local targets and HEAD, and independently derived nine escrow keys. All six objects-step keys remained unchanged during that metadata reconciliation, and the seven previously nonzero escrow pins stayed unchanged. The 113 focused extension tests and `pnpm build` passed at that checkpoint, in addition to the 36 compiler checker tests. Those archive/key counts and unchanged-key conclusions do not describe the later bound-body, xref, per-stream or radix-corrected circuits. Source/key/archive consistency checks alone do not generate a complete PDF settlement proof.

After those circuit corrections and key regeneration, an independent read-only check passed all 49 archive/escrow-key tests over the current 19 archives and 13 escrow lanes. It checked embedded sources against this checkout, archive/target executable agreement and the key commitments independently derived from the archives. The six objects child keys were also independently recomputed and matched the root's `ADMITTED` array. These are integrity checks of the current artifacts and bindings; full browser and settlement proofs remain separate validation.
