# Local invoice evidence

Phase 1 reads born-digital English PDF invoices locally: PDF.js → positioned tokens → deterministic candidates → fixed contexts → a replaceable semantic classifier → the existing invoice scorer and proof reader. The API returns evidence and a proof preflight, never payment authorization. All fixture data is fictitious and generated in memory; do not commit real invoices, extracted private text, or bank details.

## Run

From a clean checkout, install workspace dependencies and build the public entry points before running tests or starting the inspector:

```sh
pnpm install --frozen-lockfile
pnpm --filter @obsidion/front-core run build:invoice-evidence
pnpm --filter @obsidion/front-core run test:invoice-evidence
pnpm --filter @obsidion/mail-extension run build:invoice-evidence
pnpm --filter @obsidion/mail-extension run test:invoice-evidence
pnpm --filter @obsidion/mail-extension run dev:invoice-evidence
```

The front-core build emits JavaScript and declarations under `dist/invoice-evidence` and first builds its core types and mail-core scorer dependencies. The extension build runs that same dependency build before checking and bundling the inspector. The extension tests and inspector resolve these compiled public entry points without source aliases, so repeat the build after changing extractor, shared types or scorer code. These focused build commands do not require the wallet SDK or contract artifact build.

The final command starts a local inspection app at `http://127.0.0.1:4179`. Select a PDF to inspect its tokens, candidates, classifications and refusal reasons. File bytes stay in browser memory. Build and Node evaluation require Node >=20.19 (or >=22.13), as required by the pinned PDF.js version. The browser integration uses a locally bundled module worker. The Playwright smoke test serves the production `dist-evidence` build through Vite preview, checks that the bundled PDF.js worker loads locally, and observes browser-context requests including worker traffic. Run the extension build first. To run the smoke test, install Chromium with `pnpm --filter @obsidion/mail-extension exec playwright install chromium --only-shell`, then run `pnpm --filter @obsidion/mail-extension run test:invoice-browser`. An existing browser executable can be selected with `PLAYWRIGHT_CHROMIUM_EXECUTABLE`.

## Interfaces

Import the compiled `@obsidion/front-core/invoice-evidence` subpath; it avoids the wallet SDK initialization in the main front-core barrel and exposes JavaScript with TypeScript declarations. Pure DTOs live in `@obsidion/core/types`.

```ts
import {
  extractInvoiceEvidence,
  classifyInvoiceEvidence,
} from "@obsidion/front-core/invoice-evidence"

const evidence = await extractInvoiceEvidence(pdfBytes, { worker: localPdfWorker })
const classified = await classifyInvoiceEvidence(evidence) // or inject InvoiceEvidenceClassifier
```

`InvoiceEvidenceClassifier.classify({ candidates, contexts }, signal)` receives the entire frozen batch and returns exactly one `{ candidateId, label, scores, abstained }` per candidate. It cannot return values. Missing, duplicate, fabricated IDs, unknown labels, extra fields, and non-finite scores are rejected. The initial `invoice-semantic-linear-baseline-v1` uses hand-seeded phrase and layout features; it is not trained and its scores are not probabilities. It is an inexpensive local reference implementation for replacing later with a quantized WebGPU/WASM model, not a new amount-selection algorithm.

The shared `extractAndPreflightEvidence`/`preflightEvidence` functions take an `InvoiceProofReader` seam. The extension's `src/invoice/evidenceAdapter.ts` supplies its existing `planPages` reader and circuit constants. Persisted evidence is re-extracted from the PDF and compared in full; a matching caller-supplied hash alone is insufficient. `classifyCandidates`, exported through the compiled `@obsidion/mail-core/invoice-scoring` subpath, shares the existing ranking arithmetic between ordinary text and unchanged PDF proof records.

## Determinism and provenance

Tokens carry a SHA-256 document identity, catalog page reference, PDF.js text-item index, exact UTF-16 character span, and source transform. Coordinates use a top-left origin normalized by page dimensions. Word widths are approximated from text-item widths; font size is retained and boldness stays unknown unless PDF.js exposes it. IDs and geometric line order have stable tie-breaks. Candidate spans refer to those deterministic lines and source tokens. Same-line text and fixed nearby windows, typography, geometry and page number reach the model; context strings quote document text so it cannot forge context keys.

Enumeration retains repeated occurrences and overlapping syntactic interpretations. Money is normalized with string arithmetic, including integer amounts, signed credits and decimal commas. Ambiguous `1,234` and `1.234` retain both grouping and decimal interpretations; whitespace-separated cells retain their complete values as well as the possible grouped figure. Symbols `$` and `¥` retain their denomination ambiguity; explicit currency codes remain distinct. Names include complete alphabetic runs and word subspans; IDs do not require labels. IBAN candidates are retained without checksum filtering. Numeric dates with two valid day/month orders retain the printed value. Finite page/token/candidate limits reject rather than truncate the set. OCR, image-only pages, rotated/vertical/RTL text and external PDF resources are unsupported; mixed documents with unreadable pages require review. No extracted text cache or persistence is added.

## Trust boundary and current limits

The model cannot alter PDF bytes, candidates, circuit feature weights, witness records, or payment values. The adapter retains every original circuit candidate record and checks complete occurrence counts against the layout reader. Links use document/page identity and unique occurrence agreement; they are explicitly **not** a cryptographically proven mapping from PDF.js item offsets to content-stream byte offsets. Repeated amounts without a unique mapping require review. Signed-body, inflate, PDF object/font/page proofs and escrow verification are still required by the existing settlement path.

The current proof scanner accepts explicitly marked positive amounts with two decimal places. It cannot prove every integer, signed credit, bare column amount, or currency the broader extractor can enumerate. The reference scanner in `invoiceTree/libs/claim/src/refscan.nr` is unfinished. Explicit payment references therefore require review; invoice numbers, dates and names remain advisory evidence. Conflicting currencies/accounts/dues, ambiguous dates, incomplete readers, and disagreement between the existing text and proof-record scorers also require review. No field is guessed to gain coverage. The PDF sweep and text scorer currently have differing local label vocabularies; the adapter preserves both and rejects winner disagreement. It does not update circuits or their pinned weights.

Every result has `settlementAuthorized: false`. `proof-preflight` means the local gates agree on an amount and destination; it is not a proof or an instruction to transfer funds.

## Actual proof regression

After building the public extractor entry point, run `pnpm --filter @obsidion/mail-extension test test/circuitArchive.test.ts` and `INVOICE_PROOF_THREADS=2 pnpm --filter @obsidion/mail-extension run test:invoice-proof`. The latter generates an invoice and ephemeral RSA signer in memory, verifies its signed message, then generates and verifies actual UltraHonk body, base64, final-body, inflate and page proofs through the existing `proveInvoice` pipeline. It checks all six monetary records, their committed chain and destination against preflight: the proved maximum is £120,000 while the existing scorer selects the £80,000 balance. Four altered public claims and a modified signed body are rejected; a missing objects proof prevents constructing deposit capsules. The local run took 6m09s with two threads and 3.48 GiB peak RSS. CI runs this regression separately from the fast extraction tests using the committed circuit archives, whose embedded sources are checked against the current checkout.

This is integration coverage for the implemented proof stages. The production proving port has no objects stage, and the current objects circuit exposes font/page commitments without publishing the PDF file commitment or enforcing xref revision selection. Its own source documents this incomplete binding. Proving the available stages does not close that boundary, cryptographically execute final escrow selection, or authorize settlement. Closing it requires a separate circuit/proof-pipeline change; the extractor does not synthesize the missing proof.

## Evaluation

The nine synthetic PDFs and independent gold labels are in `test/invoice-evidence/fixtures.ts`. Tests measure annotated candidate recall, semantic accuracy, and existing scorer/preflight amount and account precision separately. Unsupported or ambiguous documents reduce coverage, not precision. The report is in [`docs/paylink/local-invoice-evaluation.md`](../../../../docs/paylink/local-invoice-evaluation.md). Regenerate it with `WRITE_INVOICE_EVALUATION=1 pnpm --filter @obsidion/mail-extension run test:invoice-evidence`. This is a development regression corpus, not a held-out or real-world evaluation; no cryptographic proofs are generated by this script.

To evaluate existing local PDFs, run `pnpm --filter @obsidion/mail-extension run evaluate:invoice-corpus --corpus /absolute/path/to/corpus`. It reads existing `truth.json` and legacy `invoices/expected.json` labels without downloading or uploading documents. Each PDF runs in a bounded child process; only aggregate counts and fixed failure categories leave that process. Output excludes filenames, values, extracted text and bank details. The corpus is not part of CI; the runner itself has synthetic privacy and execution tests. Existing amount/currency labels support known-value presence and scorer amount accuracy, but cannot establish complete occurrence-level candidate recall or semantic classification accuracy. The aggregate local run is documented in [`docs/paylink/local-invoice-corpus-evaluation.md`](../../../../docs/paylink/local-invoice-corpus-evaluation.md).
