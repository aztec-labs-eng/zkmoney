---
title: Proving a PDF invoice
---

# Proving a PDF invoice

The browser proves payment evidence from every byte of a signed PDF attachment. The existing invoice scorer and settlement equalities select or reject the payment fields. Updated 2026-09-15. Compiling a circuit, obtaining a planner result or pinning its verification key does not establish a successful settlement transaction.

## Where it stands

The `pdf-bound-v3` source path uses a bounded streaming MIME parser to bind one complete PDF inside the DKIM-signed email. Only PDF pages supply economic evidence. Nonempty cover text, HTML alternatives and permitted sibling parts are authenticated transport; their amounts, accounts and references never enter the PDF candidate set. The parser feeds the existing continuous base64 decoder, recursive body fold, authenticated compressed streams, complete page folds and `PaylinkInvoice::claim_pdf` caller. The browser-wallet handoff and SDK require this format. Earlier PDF caches require re-proving, including failed jobs made under an older revision; current-revision failures stay stopped. The older backend payment route directs PDF requests to the browser-wallet handoff.

The previously validated v2 synthetic flow passed real local settlement for both one- and two-page invoices. The Node runs verify all 18 and 22 constituent proofs respectively and execute finalization to obtain EUR 101.95 and the expected IBAN commitment. The two-page case splits monetary evidence across pages. Both requests then pass the actual `fund → claim_pdf → _settle → withdraw` transaction on the local Aztec/Anvil sandbox. Each debits exactly 1.1 synthetic token units at 18 decimals and emits one L2-to-L1 message. Neither withdrawal is finalized on L1, and no live Bridge transfer is requested.

Both settlement cases reject page kind `2`. Replacing the body's proof with the other invoice's valid proof, while retaining the original public inputs, reaches the real PXE prover and fails cryptographic verification. This tests proof-to-statement binding without relying on a malformed curve encoding or an unrelated preflight error. Private generated messages, signatures, proof inputs, receipts and sandbox accounts stay outside the checkout.

Recorded v2 supporting checks: 81 claim tests, 78 unique leaf tests, 55 objects parser/state/xref tests, 54 escrow tests, and 664 default extension tests pass. All four bound body circuits compile with all checks enabled; compiled final-bound witnesses execute for all three base64 padding lengths. All 19 archives pass current source/ABI checks, all six objects child keys and thirteen escrow keys match independent derivations, and the compiled root's admission test passes. The extension, contract, SDK and web-wallet builds pass. The complete browser measurement is recorded below. These results cover the stated profile and synthetic cases, not arbitrary PDF compatibility or real fiat delivery.

**The learned classifier remains advisory.** It may classify the complete deterministic candidate set for a readout or a refusal. It cannot supply authoritative labels or scores to these proofs. `invoiceTree/libs/leaf/src/features.nr` derives labels and emphasis from invoice bytes; `invoiceTree/libs/escrow/src/score.nr` applies the existing fixed integer scorer to committed candidate records. Finalization replays that set and checks the resulting margin. A learned replacement needs circuit-compatible features and scoring bound to this evidence; accepting predicted labels from the browser would break the trust boundary.

## The proof chain

```mermaid
flowchart TD
  D[DKIM signature and body hash] --> B[Complete signed body]
  B --> L[Bound leaves: exact MIME payload and continuous base64 decoding]
  L --> N[One recursive body root: decoded file commitment and length]
  N --> O[Objects root: full file, active xref, fonts and ordered streams]
  O --> I[One verified inflate proof per page]
  I --> P[One complete folded text proof per page]
  P --> C[Replay all committed candidates]
  C --> S[Existing fixed scorer and ambiguity checks]
  S --> E[Compare invoice fields, escrow terms and signed payout]
  E --> W[Consume nullifier and withdraw]
```

A generic MIME leaf owns at most 1,024 signed body bytes and gathers at most 128 of them as header bytes (the prover lists them in order; the leaf runs the header machine over that list once and holds the list to the walk, so cover text pays only the delimiter scan); a fast base64 leaf owns at most 5,120 bytes wholly inside the authenticated PDF payload. Its `BoundBodyClaim` preserves the 60-field range claim and the prior 21 attachment fields, then appends transport profile `3` and incoming/outgoing MIME state commitments, for 84 public fields. Joins require matching parser states. The first leaf starts from the outer boundary; the last requires the root multipart closed and exactly one complete PDF. The escrow parses the actual RSA-authenticated header preimage and requires its unique Content-Type boundary to match the body commitment. A delivered but unsigned Content-Type cannot establish this link. Only owned payload bytes advance the decoder; halos never count twice. A quartet may cross any body seam, and canonical padding and the final tail are checked. The root starts at `FILE_SEED`, flushes the remaining pack and closes both the signed body hash and decoded byte count.

The objects file step authenticates the whole decoded PDF, not a selected content window. `objects_xref` reads the cross-reference the last `startxref` names (a classic table with one `/Prev`, or an XRef stream) and its trailer, and commits every active object's location into the walk's state. Every referenced catalog, page, resource, font, content and CMap object must be read at that location, an object-stream member at the pair its entry indexes. The walk refuses incomplete stacks. Its root pins seven step keys and publishes exactly `[fonts_commit, pages_commit, file_commit, file_len]`.

For each page, the objects walk authenticates every compressed stream byte and its direct `/Length` from file Merkle blocks. In catalog order it folds:

```text
Poseidon2(previous, compressed_commit, file_offset, compressed_len, content_commit, fonts_commit)
```

The escrow verifies a matching closed inflate proof and one complete folded page proof for each descriptor. It requires file-relative offsets, stream bounds inside the decoded file, identical content and font commitments, page indices in order, page start and end states, and a continuous candidate chain. Omitting, repeating or swapping a page changes the ordered commitment and is rejected. A substituted font table or second PDF cannot satisfy the decoded file commitment.

Candidate offsets refer to each page's drawn text and restart at zero on the next page. Finalization partitions the flat candidate list by the authenticated page counts, replays strictly increasing offsets within each page and checks every page's chain endpoints. The existing scorer then receives the complete list in catalog/page-text order. This permits the same offset on different pages while refusing duplicates within a page or records moved between pages.

The page scanner authenticates textual glyph evidence and its complete candidate set under the supported syntax. This is not a proof of rasterized pixels, visibility, layering or the visual meaning of images. OCR and scanned invoices are outside this phase.

## Supported profile and refusals

The first complete binding path deliberately admits a bounded profile. Unsupported input fails closed before payment:

- One `application/pdf` part, base64 encoded, inside a signed `multipart/mixed` or `multipart/alternative` root. The PDF may occur at any position. Nested mixed/alternative containers, nonempty plain/HTML covers, opaque non-message siblings, preambles and epilogues are supported. Other multipart subtypes, embedded messages and multiple PDFs are refused.
- At most three active multipart boundaries and sixteen parts; boundaries have 1–70 bytes, a boundary is decided at its own length, and a delimiter line that satisfies two active boundaries is refused. Each part header block has at most 16,384 bytes, 64 fields and 998 bytes per physical line. Header names and structural tokens are case-insensitive; ordinary reordering, folding and quoted parameter escapes are supported. Duplicate structural headers or boundary parameters, missing closures and a parent delimiter before its child closes are refused. Multipart transfer encoding must be absent or identity (`7bit`, `8bit`, `binary`).
- The PDF media type determines evidence scope; a filename ending in `.pdf` alone does not. Cover data never fills a missing PDF total, currency, account, payee or metadata field. The proof currently returns reference zero; authenticating a PDF reference needs its own page evidence lane. This explicit attachment policy also applies when a cover contains a different amount or account.
- A PDF beginning with `%PDF-`, ending at its final `startxref`/`%%EOF`, with at most 512 objects located by a classic xref table of up to four subsections (plus one older table through `/Prev`) or by an XRef stream whose members sit in one object stream. Active objects must have generation zero. Hybrid `/XRefStm`, longer chains, chained XRef streams and encryption are refused.
- One through four pages, with exactly one Flate content stream per page. `/Contents` arrays and `/DecodeParms` are unsupported. Each compressed stream is at most 12,288 bytes and each inflated stream at most 51,200 bytes. A stream is inflated by a chain of links, each walking at most 1,279 tokens and 8,320 inflated bytes and verifying the link before it; the escrow verifies the last link alone.
- The current object-window, font-table, CMap, file-size and page-scanner bounds also apply. The file bound is 163,840 bytes; this is a proving bound, not the parser's advertised capacity.
- Escaped dictionary names, Type 3 fonts, pattern resources and annotation appearance streams are refused. A form XObject is admitted when it is one Flate stream of at most 2,048 compressed and 4,096 inflated bytes whose content carries no `BT`, `Tj`, `TJ`, `'` or `"` byte sequence; its own `/XObject` map is read under the same rule, its `/Resources` must be inline and name no pattern, and a form that shows text is refused. A page's `/Annots` may be inline or one referenced array object; a `/Font` map names at most 16 fonts. All referenced draw entries must be discharged. Unmapped glyphs, ambiguous payable totals, inconsistent currencies or conflicting bank evidence fail the existing finalization checks.
- A figure printed without a currency mark of its own is a candidate carrying no currency. Every leaf that scans text publishes a mask of the currency marks it sees on a word boundary, beside a figure or not; the folds union the masks, and `score::settle_currency` stamps a bare pick with the one currency the whole document names and refuses it under none or several. A figure with its own mark keeps it whatever the document names. This is the rule `@obsidion/mail-core`'s `documentCurrency` applies, decided in circuit.

These restrictions affect coverage independently of extraction/model accuracy. Corpus reporting must distinguish a readable invoice, a planner-supported invoice, an executed witness, a verified proof and a successful settlement transaction. None implies the next.

## Current corpus coverage

The broader [2026-09-14 corpus audit](pdf-corpus-coverage.md) supersedes this initial first-refusal snapshot for prioritization: it covers 696 distinct PDFs from the newer model corpus, with 61 objects plans and 53 documents whose checked PDF plans agree. It identifies indirect annotation/font structures, empty pattern maps and reader/page candidate gaps as major remaining work. The following older measurement remains recorded for comparison.

A read-only objects-planner run on 2026-09-13 covered the 258 PDFs in `test/corpus/web` and six in `test/corpus/invoices`: **17 planned and 247 refused**. No documents were added to the repository. These are planner results only, not verified invoices or model accuracy.

| First refusal category | Documents |
| --- | ---: |
| Xref/trailer profile | 90 |
| Font or CMap support/bounds | 83 |
| File-size bound | 40 |
| Content-stream profile/bounds | 16 |
| Painting resources | 8 |
| Other profile bounds | 8 |
| PDF header | 2 |

Reproduce the two runs with `pnpm exec tsx test/objects/corpus.ts test/corpus/web` and `pnpm exec tsx test/objects/corpus.ts test/corpus/invoices` from `packages/mail-extension`. The corpus is local and gitignored; its membership can change. Broader document coverage remains work even after the supported synthetic flow settles successfully.

Unsupported PDF MIME envelopes are now terminal preflight refusals, including automatic/manual queue admission. The payment UI disables payment and marks payout blocked instead of leaving it pending. The preflight follows the same bounded MIME profile as the circuit and checks the signed outer header before queuing work.

## Browser and transaction budgets

The measured browser limit on the recorded bb.js 5.2 toolchain is between 1,800,718 gates, which proved, and 2,001,453, which exhausted wasm memory. Gate count is a sizing guide; each changed circuit still needs a real browser proof and memory measurement.

The recorded v2 two-page Chromium run completed all **24 constituent proofs in 646.5 seconds** with 16 prover threads and one attempt. It verified four body leaves, three body nodes, two inflate proofs, three page leaves, one page node and the complete objects tree, including the forced current root. Peak resident memory was **8,941 MiB for the browser/driver process tree** and **7,852 MiB for its largest process**, with no allocation failure. The 1,790,743-gate page circuit proved successfully. The persisted result was 450,989 bytes; amount and bank evidence remained proved after storage, while currency stayed a readout pending escrow scoring. This synthetic browser fixture puts monetary evidence on page one; the separate Node fixture splits monetary evidence across pages to exercise finalization. These are host measurements, not a guarantee of fit on an 8 GB laptop.

| Body circuit (measured 2026-09-14, generic MIME leaves at 1,024 bytes with gathered headers) | Gates |
| --- | ---: |
| `invoice_leaf_bound` | 1,679,829 |
| `invoice_leaf_final_bound` | 1,690,862 |
| `invoice_leaf_b64_bound_v2` | 1,368,451 |
| `invoice_body_node` | 1,445,504 |

An `N`-leaf PDF body costs `N` leaf proofs and `N - 1` browser node proofs, leaving one body root for the escrow. Each page likewise folds completely to one root; nodes never join different pages. The transaction has one body verification, four fixed stream slots, four fixed page slots, one objects verification and one payout verification: eleven recursive slots. Page leaves do not consume the legacy body's eighteen-leaf allowance.

The historical transaction measurement in `circuits/invoiceTree/ECCVM.md` found approximately 6,816 fixed ECCVM rows plus 1,276 per recursive verification against 32,768 rows. This superseded the earlier estimate based on a thirty-three-leaf goblin op queue. Conditional slots still cost capacity. The current one- and two-page transactions successfully prove and mine with funding, payout verification, nullifier use and withdrawal included, establishing that these complete transaction shapes fit. Their exact ECCVM row counts were not recorded; the historical formula is not presented as a current measured count.

## Capsule and caller interface

`claim_pdf(terms, now, page_count, dkim, candidates, payout)` takes six arguments. `page_count` is one through four. Text invoices keep their existing `claim` path. The transport uses `format: "pdf-bound-v3"`, retains `leafCount` for diagnostics and requires `pageRootCount == page_count`.

| Capsule slot | Contents |
| --- | --- |
| `0x30000` | Eight 115-field keys: bound interior, bound final, bound base64, body node, inflate, page, objects, page node |
| `0x30001` | Body kind, 84 public fields, 410 proof fields |
| `0x30010 + i` | Stream's five public fields and 410 proof fields |
| `0x30020 + i` | Page kind, 105 public fields, 410 proof fields |
| `0x30030` | Objects root's four public fields and 410 proof fields |
| `0x20000` | Existing payout capsule |

Body kinds are interior 0, final 1, base64 2 and node 3; a non-node kind must agree with its range claim. Page kind is leaf 0 or node 1. Kind checks occur in constrained code. Every actual key array is hashed against the admitted commitments before its proof can authorize a claim. The objects root's six internal child pins and the escrow's pin of that root are separate requirements.

## Artifacts and compile performance

`readCircuit` refuses a divergent local target/archive pair. Source-map checks resolve repository files against this checkout, never another worktree embedded in compiler metadata. `build-circuits.sh` compiles and packs the extension's 19 circuits, derives the six objects child keys, then compiles their root. `pnpm escrow:keys` must run afterwards to regenerate the escrow's thirteen lane commitments and archive bindings, before rebuilding `PaylinkInvoice`.

Noir omits constants-only files such as the objects root's `keys.nr` from `file_map`. Matching that map cannot establish that the executable embeds current keys. Always force the root recompile after child-key generation; `test/objects/admission.node.test.ts` separately executes its admission constraints with all six current child keys and their exact set commitment. This check caught the stale root retained by an earlier source-map-only reconciliation. It checks embedded constants with dummy proof inputs; the complete PDF tests provide actual recursive proof verification.

The [compile report](pdf-compile-profile.md) records two pinned Noir optimizations. The ancestry cache reduced the prior canonical font archive recompile to 200.62 seconds with all checks enabled, against an observed running duration of at least 97 minutes for the unmodified compiler. Bytecode, ABI and eight warnings agreed for that comparison. Using an unordered set for LICM's temporary predecessor membership reduced a later visit compile from 907.73 to 414.56 seconds, with identical bytecode, ABI and four diagnostics. The ordered loop-processing sets remain unchanged. The aligned file absorb separately measured 46 seconds and 993,578 gates at 163,840 bytes. These measurements describe their recorded revisions; the report distinguishes compiler parity from subsequent dictionary changes and circuit validation.

## Reproducing complete proof validation

The ordinary extension suite excludes expensive `*.node.test.ts` files. The complete PDF test generates synthetic signed one- and two-page invoices, verifies every constituent proof, executes the escrow's finalization checks and exports private inputs for the local settlement test. It requires the separate finalization harness, which is test-only and is never an admitted settlement verifier:

```sh
# From the repository root; keep generated messages and proof inputs outside the checkout.
export PDF_E2E_OUTPUT_DIR="$(mktemp -d -t invoice-pdf.XXXXXX)"
NARGO_BIN="$(node packages/mail-extension/scripts/noir/build-compiler.mjs)"
(cd packages/contracts/circuits/invoiceTree/pdf_finalize && "$NARGO_BIN" compile --force)
PROVE=1 PROVE_THREADS=32 pnpm --dir packages/mail-extension exec vitest run test/objects/prove.node.test.ts
PROVE=1 pnpm --dir packages/mail-extension exec vitest run test/objects/admission.node.test.ts test/escrowKeys.test.ts
```

The browser equivalent is `pnpm test:browser test/browser/pdfProof.spec.ts` from `packages/mail-extension`, after `pnpm build` and installing the matching Playwright Chromium. The SDK test `test/paylink/invoice/pdf-sandbox.test.ts` is opt-in with `INVOICE_PDF_SANDBOX=1`, uses the same `PDF_E2E_OUTPUT_DIR`, and requires local Aztec/Anvil endpoints. Write its `contracts-ready` marker only after regenerating keys, building the nullifier and escrow artifacts and completing `pnpm build` in the SDK. Invoke that test through `pnpm exec vitest`, because the SDK's general `pnpm test` script removes shared PXE directories. The test creates an isolated PXE and synthetic funding, and never finalizes the withdrawal on L1.

## Follow-up scope

Broader PDF syntax and MIME subtype coverage, lower browser memory use and proving latency, and replacing the fixed scorer with a circuit-bound learned model remain separate work. The current model remains advisory. Public deployment, live Bridge integration and L1 withdrawal finalization require their own release validation; the completed transaction tests use synthetic evidence and local chains. Continue reporting corpus refusals separately from extraction/model accuracy.

## The payout's amount

The 2026-09-11 payout measurement: `payoutAttest` reads the `amount` and `currency` of the one `destination` object out of the bytes Bridge signed and publishes them as `destination_minor` (minor units at two places) and `destination_currency` (the ISO-4217 code packed big-endian), the way the invoice leaves publish a figure. Under a fixed output that is the invoiced figure in the invoice's currency whatever funded the transfer: a payer who funds six dollars of USDC against a five-euro invoice needs a proof that the payee receives five euros. The read is one level of nesting on the same uniqueness rule as the address: `"destination":` must occur once in the signed preimage, the object after it is flat (`{` to the first `}`, no `{` between), and the two members are the first such keys inside it, which is what keeps the event's top-level `"amount":` (the funding side) from being read as the payee's. Measured with `bb gates` at nargo 1.0.0-beta.25 / bb 5.2.0-nightly.20260807: 368,945 gates at `SIGNED_MAX_LEN = 2048`, against 317,816 before, with the then-recorded proof format and 115-field key. The current caller uses the shared 410-field proof width and 13 payout public inputs. Browser readouts and partial seam checks do not replace the invoice scorer and settlement equalities in the contract.

**What the invoice scorer returns.** `invoice_escrow::finalize` returns an `InvoiceClaim` with `amount` from `score::pick` over the replayed candidate records, `currency` from `score::settle_currency` over the pick's own mark and the folded currency mask, and `iban_hash` from `invoice_destination::finalize` over the leaves' `dest` (`circuits/invoiceTree/libs/escrow/src/lib.nr`). `finalize_pdf` returns the same fields from the authenticated complete page set. The earlier `PaylinkEmail::deposit_with_invoice` design holds only the amount to its funded `u128`; the current `PaylinkInvoice` claim source additionally compares the scorer's fields with both the terms and the payout below.

**What the current claim source compares.** `PaylinkInvoice::_settle` verifies the payout proof under `PAYOUT_VKEY_HASH` and calls `settle.nr::assert_settles`. That function holds the invoice's amount, currency and account to the committed terms; the payout commitment to the terms' intent and account; and `destination_minor` and `destination_currency` to the invoice's amount and currency. The two signing keys are also terms, and the recipient is the attested deposit address. `_settle` consumes the invoice nullifier and invokes the withdrawal. This source supersedes the earlier proposal for a separate release verification. The local one- and two-page transaction tests exercise this complete caller with real proofs.
