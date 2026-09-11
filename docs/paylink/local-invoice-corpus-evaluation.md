# Local invoice corpus evaluation

Evaluated on 2026-09-11 using the existing local corpus: 264 PDFs (6 invoice fixtures and 258 cached web-corpus documents). No documents were downloaded or uploaded. This report contains aggregate measurements only; private PDFs, filenames, extracted text, payment values and cached labels are excluded from the change.

## Method and labels

The runner processes every PDF with the compiled extractor, the complete deterministic candidate batch, the local semantic baseline and the existing proof-reader/scorer adapter. Documents run in separate processes with a 512 MiB V8 heap limit and a 30-second timeout, two at a time. The heap setting is not a total-process RSS limit. It reads the cached `truth.json` and legacy `invoices/expected.json`, preferring the former for overlapping records. These provide 53 amount/currency labels (32 from embedded XML, 17 manual and 4 legacy manual) and 19 IBAN labels; 211 documents have no labels. Labels were not refreshed or independently revalidated. English language and born-digital status are not independently annotated across this corpus.

```sh
pnpm --filter @obsidion/mail-extension build:invoice-evidence
pnpm --filter @obsidion/mail-extension run evaluate:invoice-corpus --corpus /absolute/path/to/corpus
```

The runner emits aggregate JSON and progress counts. It suppresses document-level parser output and uses fixed error/origin categories. Its synthetic tests check both subprocess execution and omission of document values and filenames. Private corpus files are not needed by CI.

## Results

| Measurement | Result |
| --- | --- |
| Documents attempted | 264 |
| Completed extraction/preflight | 262 |
| Processing errors | 2 |
| Worker startup failures / timeouts / resource kills | 0 / 0 / 0 |
| Review-required results | 262 |
| Accepted preflights | 0 |
| Known amount value present in candidates | 50/53 (94.3%) |
| Known currency value present in candidates | 48/53 (90.6%) |
| Known IBAN value present in candidates | 16/19 (84.2%) |
| Known amount present with a payable semantic label | 11/53 (20.8%) |
| Existing text scorer amount/currency matches | 41/53 |
| Existing text scorer amount/currency mismatches | 8/53 |
| Existing text scorer returns no amount | 4/53 |
| Final accepted amount/currency matches | 0/53 |
| Settlement authorizations | 0 |

Known amount presence by label source is 17/17 manual, 30/32 embedded XML and 3/4 legacy manual. Among the 49 non-null text-scorer selections, 41 match the cached amount/currency labels (83.7%). None passes all preflight gates. Accepted payment-field precision therefore cannot be estimated; zero accepted results is not evidence of perfect precision. The payable-label row measures a joint value-and-label signal from the hand-seeded baseline; it is not semantic classification accuracy.

The five missing currency-code labels comprise one processing error and four documents whose ambiguous currency symbols were retained as candidates. Those four have no matching ISO code or unambiguous currency text in their extracted tokens or lines. Resolving the symbols to the cached labels would require guessing; this diagnostic did not demonstrate a currency enumeration defect.

This run exposed missing decimal-comma enumeration. The fix retains both separator conventions and ambiguous interpretations, including complete numeric table cells, with exact source spans and string arithmetic. The initial run found 14/53 known amount values, but also had transient worker startup failures during a build; that initial result is not a controlled before/after comparison. The final run above uses stable build output. Three amount labels remain unmatched: one processing error, one value not located in the extracted lines, and a positive cached label whose printed amount has a minus sign. The extractor preserves the printed negative value. Of the three unmatched IBAN labels, one was not located in extracted text and two are printed with 18 characters where the parser's country-length rule requires 22. These cases remain for review; values are not repaired to fit the cached labels.

The completed results contain 414 pages, 73,596 tokens and 13,991 monetary candidates. Twenty-two documents report unsupported extraction features: four lack extractable text, three have rotated pages, fourteen have unsupported text orientation and one has unmapped text. Refusal counts overlap: unsupported payment syntax appears in 261 documents, semantic vetoes in 246, unsupported destinations in 221, candidate-set disagreement in 211 and ambiguous currencies in 201. This shows the current proof grammar and baseline have very low real-corpus coverage even when candidate values are retained.

## What this measures

Known-value presence is not complete candidate recall: these labels do not enumerate every monetary occurrence, currency, identifier, bank field, name or date in each PDF. There are also no occurrence-level semantic labels, so field classification accuracy cannot be measured from this corpus. The [synthetic regression report](local-invoice-evaluation.md) measures those separately on explicitly labelled fixtures. Its 100% annotated recall and semantic scores are development regressions, not claims about this corpus.

These corpus results measure local extraction and scorer preflight, not cryptographic settlement. Unsupported syntax, incomplete proof-reader coverage, ambiguous currencies/accounts/references and semantic disagreement remain refusal conditions. The separate [actual proof regression](../../packages/front-core/src/invoice-evidence/README.md#actual-proof-regression) generates and verifies five real proof stages over a synthetic six-amount invoice; the existing objects/xref/file binding remains incomplete and prevents authenticated settlement.
