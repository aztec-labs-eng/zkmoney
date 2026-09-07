# Local UI audit inputs

This directory freezes required capture cells, records provenance around the existing `ui:capture` command, and builds report inputs from explicit run roots. It does not publish artifacts. The committed `bounded-spec.json` covers ULT-786 tooling and plan implementation checks on the approved ULT-784 base. It is not the final integrated acceptance catalog.

Use a clean worktree with private dependencies, compiled workspace packages and contract artifacts. Install with the approved lockfile and build the workspace dependencies as described in `../ui-capture/README.md`. Inspect realpaths before builds that remove generated output. Do not run a final integrated matrix until the manager releases the reviewed ULT-785 base.

## Freeze, capture, inspect and aggregate

Run these commands from `packages/web-wallet`. Every output must be a new file or run directory outside a repository under `/tmp`.

```sh
node scripts/ui-audit/cli.mjs freeze \
  --spec scripts/ui-audit/bounded-spec.json \
  --worktree /tmp/obsidion-ult-786 \
  --output /tmp/ult786-bounded-v1/manifest.json

node scripts/ui-audit/cli.mjs run \
  --manifest /tmp/ult786-bounded-v1/manifest.json \
  --cell withdraw-ready-quote/390x667-dark \
  --worktree /tmp/obsidion-ult-786 --port 5786 \
  --browser-cache /path/to/ms-playwright-cache \
  --output /tmp/ult786-bounded-v1/ready-quote

node scripts/ui-audit/cli.mjs aggregate \
  --manifest /tmp/ult786-bounded-v1/manifest.json \
  --run-root /tmp/ult786-bounded-v1/ready-quote \
  --output /tmp/ult786-bounded-v1/report-inputs-pending.json \
  --template /tmp/ult786-bounded-v1/inspections.json
```

Aggregate report output uses compact JSON with the original schema and all before/after runtime inventories. The 435-cell catalog exceeds Node's string-size limit when pretty-printed; compact emission fits this catalog. Other commands and the shared `jsonBytes()` hash format are unchanged. For a large report, run the aggregate command with `node --max-old-space-size=8192 scripts/ui-audit/cli.mjs aggregate ...`. The output still requires a new path outside repositories; parsing or formatting it for display does not change acceptance.

An export-only tooling fix can aggregate an existing frozen capture manifest. Keep the capture source from that manifest and every original receipt unchanged, and record the later export-tool commit separately. This does not authorize new captures at a different source against the old manifest.

The example runs one cell. Aggregation exits 1 because the other cells and visual inspection are missing. This is expected. The JSON lists each missing cell and gives a pending inspection template for media that passed runtime and geometry validation. Inspect the actual screenshots and recordings before changing a template entry to `pass`. Record the reviewer, inspection time and concrete notes. A failed or uninspected item must remain `fail` or `pending`. Rerun aggregation with `--inspections FILE` and a new output filename.

Before freezing the final catalog, compare the two built issue-source worktrees. Use the manager's checkout of the same approved source and vendor pin. Keep a separate latest-trunk integration checkout outside this comparison and catalog.

```sh
node scripts/ui-audit/cli.mjs preflight \
  --spec scripts/ui-audit/bounded-spec.json \
  --worktree /tmp/obsidion-ult-786 \
  --compare-worktree /tmp/manager-matching-audit-worktree \
  --output /tmp/ult786-runtime-preflight-v1.json
```

Use the agreed final specification when available. For `final-integrated` scope, pass `freeze --approval /tmp/source-approval.json` with the manager's `{ "commit": "<exact SHA>", "owner": "<name>", "reference": "<release or review record>" }`. This external record avoids putting a self-referential commit hash in the committed catalog. Freeze rejects approval fields embedded in the specification, binds the external record’s raw hash, and rejects a different source. Preflight checks clean source identity, stable generated inputs and every declared compiled file. It records both raw inventories and reports mismatched paths. It does not build, alter either worktree or approve a source. Resolve behavioral mismatches before freezing; do not remove differing inputs to force a match.

Repeat `--run-root` for every cell, including cells captured by another operator in another worktree. There is no ownership inference from directory names or ports. Both worktrees must match the frozen commit, tree, plans and fixture inputs. A run retains its own worktree path, branch, timestamps, command, generated input hashes, report hash and media hashes. Only explicitly supplied roots participate; there is no recursive discovery of old captures.

The runner invokes `scripts/ui-capture/capture.mjs` in the supplied worktree. It records a clean source snapshot and hashes generated runtime inputs before and after that process. `audit-start.json` reserves the output root. `audit-run.json` records completion or failure. A failed run cannot be accepted, and its files cannot be silently overwritten. Choose a new root for a retry and submit only the intended successful run. Keep excluded attempts in the report's historical context when they explain a defect or fix.

## Catalog and acceptance rules

A specification lists plans, fixture/input paths, generated runtime input roots, assertions, external gates and required environments. `matrices` expands plan IDs across named environments; `cells` can add explicit representative boundary, inset or desktop cases. The frozen manifest contains the complete explicit cell list, source commit/tree, specification hash, original plan definitions, plan hashes, input hashes and required screenshot names/states. A cell fixes viewport, browser color preference, safe-area overrides and recording requirement. Required screenshot coverage is independent of recording coverage. The bounded catalog records only the short-phone dark cell for each plan.

Freezing requires a clean worktree with built dependencies. Generated runtime files are hashed into the frozen manifest and compared in every run, so a stale build or a second worktree with different compiled code cannot satisfy the catalog. Noir JSON artifacts and their `.json.bak` backups include checkout paths in `file_map`. Their comparison hashes omit only each `file_map` entry's diagnostic `path`; source text, bytecode and all other data stay in the hash. Raw file hashes and sizes are retained for each worktree, including backups. The bounded catalog also binds `packages/design-system/dist` to verify matching design-system package builds. Vite renders design-system components and CSS from source; their capture identity is already pinned by the tracked tree. The dist inventory is an additional package-build check. Third-party installed modules are identified by the frozen lockfile; their full installed bytes are not hashed by this tool. Aggregation emits the portable runtime digest per run. Final integrated scope additionally requires a `sourceApproval` object with the exact `commit`, an `owner` and a `reference` to the manager's release/review record. The tool records this supplied approval; it does not independently approve a source or prove that an external reviewer is authorized. Freeze a new manifest after any source, fixture, plan or matrix change. Previous run and inspection receipts cannot satisfy a new manifest.

Aggregation rejects missing, duplicate or unexpected cells; failed steps; missing isolation arrays or attempted external/service requests; changed source, fixture environment, report or media hashes; missing states; horizontal document overflow; and sheets outside the recorded viewport. It verifies all required screenshots, not only `report.ok`. It also checks recorded video size and duration. A byte hash establishes artifact identity; it does not establish that an image is legible or a recording shows the expected behavior.

Each screenshot and required recording needs a separate inspection entry bound to its cell, report hash, receipt hash and media hash. Review timestamps must follow capture completion. Review records are explicit attestations: the tool cannot prove that someone actually viewed the media. Document width and sheet bounds are only geometry checks. Review content, clipping, readable text, controls, focus, navigation and state interpretation through actual visual inspection and focused behavioral evidence.

Aggregation emits `assertionCoverage` for all original assertions and Phase 0 regressions. It counts only the exact referenced screenshots across every required cell. `complete` means those screenshot inspections are present; it does not certify the assertion’s behavioral or external claims. `pending` lists missing inspections, `test-only` retains focused-test references without inferring execution, and `limits-only` is also listed separately for review. Nearby screenshots cannot satisfy another named state.

`localEvidenceComplete` means every required capture and inspection record passed these checks. `finalAcceptance` also requires `final-integrated` scope and every external gate to pass. A pre-final implementation check can never produce final acceptance. External gate passes require a named owner, exact `sourceCommit`, `checkedAt`, notes and hashed local evidence files at absolute paths outside repositories under `/tmp`. Device, design, deployed origin, effective camera policy, preview workflow, live transaction requirements and Randy-owned ULT-826 report publication remain pending until their actual evidence exists. A successful workflow that skipped deployment is not a deployed preview. An unauthenticated foundation-preview 401 response is not evidence of the authenticated final app's camera policy.

Historical owner evidence is linked under `historicalEvidence` and never counted as a newly run cell. Preserve the original capture commits and hashes even when the code was later rebased. The original ULT-784 manifest contains mixed fbecb/d27/f901 source identities. The ready-quote plan records its original manager input hash and f901 source, but its final audit cell must use the new committed plan on the final released source.

## Original assertions and final sampling

`final-spec.json` remains the current full catalog, with dependency metadata and focused-test references refreshed for the integrated parent. It declares 435 cells, 2,376 screenshots and 66 recordings from current plan definitions; these are planned counts, not current acceptance. This design-fidelity run executes only `design-fidelity-v1/spec.json`. Refreshing the full catalog does not authorize another 435-cell audit. It includes all required phone plans at the three presets and both browser preferences, plus representative desktop, breakpoint, inset and Figma app-content cells. The 402×678 Figma comparison excludes the reference browser chrome. The catalog records why older generic plans are superseded. Release, exact-source review, matching runtime preflight and an external manager approval are required before final captures.

`assertions.json` reconciles all 274 original assertions and the 13 Phase 0 regressions. Capture references name actual files in the frozen plans. Focused test references are pinned separately and describe behavior with their actual mocks; their presence is not an execution result. The map preserves original inventory and inherited mapping hashes, state corrections and unresolved limitations. Freeze embeds and validates this input, rejecting unknown screenshot references, unpinned tests, duplicate assertion IDs or acceptance claims inside the planned catalog.

Some original assertions combine independently checked claims. For example, cached demo assets do not mark live assets loaded, so zero and invalid amount forms have captures while insufficient-balance guards retain focused-test evidence. The first transaction detail is a seeded pending 18 DAI send; the Received filter opens a stored 120 DAI receipt. A request retry reloads into the same forced dependency stall. None establishes live readiness or transaction completion. `localEvidenceComplete` describes the required capture and inspection records; the original behavior assertions and their external limits must also be read before any broader sign-off.

The two removed claim-toast test declarations and their original wording remain in `historicalRequirement` for paylink-10/11. Current references distinguish signing-end Notifications handoff, no-signing completion, failed-signing retry and late failure owned by Notifications. Same-named `claim-background.png` and `claim-result.png` files have different semantics across epochs. The new `claim-detail.png` state and exact claim-hash navigation are current evidence only. Test references and structural catalog validation do not prove execution, visual acceptance or live completion.

## New plan scope

The table below describes the original bounded plans. The complete current plan list and each plan’s evidence class and limits are in `final-spec.json`; `assertions.json` maps the later form, retry, empty-state, transaction, support, login and environment plans to the original assertions.

| Plan | Evidence and limits |
| --- | --- |
| `deposit-recovery` | Below-fee, above-cap and stuck deposits; detail-to-recovery handoff and final controls. No recovery or sweep submission. |
| `withdrawal-recovery` | Delayed and already-submitted withdrawal details; manual finalization form and trial hit testing. No finalization submission. |
| `contact-edit-delete`, `contact-delete-l2` | Real local demo-store edits, long alias, Keep and Delete. No registry or chain completion. |
| `carousel-consent-decline`, `carousel-consent-allow`, `carousel-consent-escape` | Existing post-signup mock and real local consent choices. Identity-free route guard after dismissal; no signup completion or telemetry delivery. |
| `rating-feedback` | Separate rating modal, Good/Bad, optional note, simulated failure/retry/success and dismissal. No feedback is transmitted. |
| `withdraw-ready-quote` | Waits for the existing ready estimate before amount/review captures; exact last ETH option reachability. Illustrative quote only; no swap execution or recipient credit. |

Browser deposit recovery uses the connected wallet as the paid address. The typed destination field belongs to the desktop bridge flow and is outside these phone plans. Existing operation tests can support recovery/finalization behavior; their titles or simulated capture results do not prove live transaction completion. Preserve the ULT-784 interpretations: visitor `working.png` already shows confirmation wait, ordinary withdrawal result is `Confirming on Aztec`, and ordinary `withdraw-swap` screenshots show loading estimates. Only the separate ready-quote plan waits for the settled illustrative estimate.

## Tool tests

```sh
node --test scripts/ui-audit/test/*.test.mjs
```

Tests use explicitly synthetic files under temporary directories. They do not launch the wallet, inspect real images or claim device, design or transaction acceptance.

## Design fidelity wave

The separate [design-fidelity-v1 catalog](design-fidelity-v1/README.md) refreshes affected phone flows after the web-Figma corrections. Its report-input command keeps the historical full audit and current affected coverage in separate epochs. The sealed 18c3 manifest, original report, receipts and acceptance predicates remain unchanged. Current parent plans may change; the committed historical state list keeps before references independent of those changes.
