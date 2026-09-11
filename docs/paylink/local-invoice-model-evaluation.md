# Local invoice model evaluation

The optional trained classifier improves the generated synthetic regression set but does not demonstrate an improvement on the existing real invoice corpus. Its known-amount semantic diagnostic regresses. The hand-seeded classifier remains the default, and neither classifier authorizes settlement. Measurements below were completed locally on 2026-09-11; only aggregate results are recorded here.

## Model and experiment

The new runtime fits a sparse linear softmax head for each annotated candidate type. This experiment trains only the 13 monetary labels; banking, reference, currency, name and date classification retain the existing baseline. Inference uses local JavaScript, with no model server or additional runtime dependency. The model receives the complete deterministic candidate/context batch and returns labels, scores and abstentions keyed by candidate ID. It cannot return payment values.

The fixture generator authors 240 fictitious PDFs in 12 layout families, with six monetary annotations per document. Family groups are assigned before training: 160 documents / 8 groups / 960 annotations for training, 40 / 2 / 240 for validation, and 40 / 2 / 240 for testing. Every one of the 1,440 annotated occurrences must be enumerated uniquely or fixture generation fails. This checks those authored money occurrences; it does not measure recall for every candidate type or real invoice layout. The families share phrase and layout generation rules, so their test split is a synthetic development regression rather than an independent real-invoice benchmark.

The frozen configuration uses 1,024 hashed features, 800 full-batch epochs, learning rate 2, L2 regularization 0.0001 and class balancing. Training and validation determined the configuration and abstention policy before the test split was evaluated. An initial 200-epoch run failed validation and did not evaluate the test split. The validation rule requires nonzero output, at most 1% incorrect returned labels, no false payable labels, and more correct returned labels than the baseline. The selected policy is minimum softmax probability 0.4 and minimum probability margin 0; neither is a calibrated confidence guarantee.

The resulting JSON artifact is 195,413 bytes, SHA-256 `b47369429bcf5df30c681e6adf6617dab36323f46251d68b93f685d519cf9646`. It was trained exclusively on the generated synthetic documents. Model artifacts, datasets and annotation exports remain local and ignored by Git; hashed weights are not a privacy guarantee for models trained on private data.

## Synthetic semantic results

Each row evaluates 240 explicit monetary annotations. Abstentions count against accuracy and coverage. Conditional accuracy includes only returned labels; zero errors in this small synthetic test is not evidence of production precision.

| Split / classifier | Correct | Incorrect returned | Abstained | Coverage | Accuracy over all annotations | Conditional accuracy | Macro F1 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Validation / baseline | 128 | 1 | 111 | 53.75% | 53.33% | 99.22% | 0.6406 |
| Validation / trained | 228 | 0 | 12 | 95.00% | 95.00% | 100.00% | 0.9740 |
| Test / baseline | 125 | 0 | 115 | 52.08% | 52.08% | 100.00% | 0.6391 |
| Test / trained | 224 | 0 | 16 | 93.33% | 93.33% | 100.00% | 0.9650 |

The baseline returned one false payable label on validation; the trained model returned none. Both returned none on the test split. These are semantic label measurements, not final payment-field measurements. This synthetic training evaluation does not execute the escrow scorer or generate proofs.

## Paired real-corpus comparison

The frozen model was then compared against the baseline on all 264 existing local PDFs. No corpus documents trained this model. The corpus has already informed extractor and baseline development, however, and its 53 cached amount/currency labels are document-level values rather than independently reviewed occurrence semantics. There are 19 cached IBAN labels and 211 documents without amount labels. See the [corpus evaluation](local-invoice-corpus-evaluation.md) for label origins and extraction limitations.

For each document, the runner classifies the baseline's complete evidence batch with the trained model, then independently re-extracts the PDF through normal preflight. It requires identical candidates, contexts, circuit records and raw scorer results. Every attempted document remains in the denominators. Workers use a 60-second timeout, a 512 MiB V8 heap limit and a 20 MiB PDF size limit, with two workers at once. Only aggregate measurements leave each worker.

| Measurement | Baseline | Trained |
| --- | ---: | ---: |
| Documents attempted | 264 | 264 |
| Extraction completed | 262 | 262 |
| Extraction errors | 2 | 2 |
| Review required | 262 | 262 |
| Accepted proof preflights | 0 | 0 |
| Settlement authorizations | 0 | 0 |
| Known amount present | 50/53 | 50/53 |
| Known currency present | 48/53 | 48/53 |
| Known IBAN present | 16/19 | 16/19 |
| Payable label on a candidate matching the known amount | 11/53 | 3/53 |
| Raw existing scorer: matching amount/currency | 41/53 | 41/53 |
| Raw existing scorer: mismatching amount/currency | 8/53 | 8/53 |
| Raw existing scorer: refused | 4/53 | 4/53 |

All 262 completed comparisons passed the candidate, context, record, scorer and authorization invariants. Of 13,991 money candidates, 1,061 labels changed across 140 documents; 1,042 abstention flags changed. Semantic-veto documents increased from 246 to 255, while semantic-conflict documents decreased from 52 to 16. Multiple refusal reasons can apply to one document; a lower count of one reason does not establish improved correctness. A hard worker timeout or resource kill during model inference would currently lose an already completed baseline measurement because the worker sends only its final paired result. This run had only extraction errors and is unaffected; future resource comparisons should checkpoint the sanitized baseline first.

The 11/53 to 3/53 change is an adverse known-value diagnostic, not a measured semantic accuracy drop: equal amounts can occur in different roles, and these cached labels do not identify the correct occurrence or its semantic class. It nevertheless provides no reason to promote this synthetic-trained model. Candidate recall across all occurrences and real-document semantic accuracy remain unmeasured. Final preflight coverage is zero for both systems, so accepted-field precision is undefined. The unchanged raw scorer matches 41 of its 49 returned labelled amounts (83.67%); that is not safe automated settlement accuracy.

## Circuit integration

The current adapter in `packages/mail-extension/src/invoice/evidenceAdapter.ts` supplies the existing `planPages()` reader to `@obsidion/front-core/invoice-evidence`. It is called by the inspector, evaluation scripts and integration tests; the production `proveInvoice()` function does not automatically invoke this model preflight. PDF.js candidates and model classifications stay in the local evidence path. The proof reader separately supplies the existing records `(offset, minor, currency, label_biased, emph)` unchanged. Local preflight compares complete monetary occurrence counts and rejects ambiguous mappings; its unique-page/value links are not cryptographic proofs of PDF.js item-to-stream byte provenance.

The page circuit derives its own deterministic local features and commits the ordered record sequence. The escrow opens that commitment, computes the existing global features over the complete record set, calls `score::pick`, and enforces the ambiguity margin. The model can only corroborate or veto the local scorer result; its semantic labels and scores do not replace record fields or reach Noir. This also means improved semantic labels cannot correct the current circuit's choice of a different amount. Model abstention and veto are local policy, not additional constraints enforced by the existing circuit.

Allowing trained semantics to influence the circuit selector requires a versioned circuit change: authenticate the source PDF and complete candidate sequence; derive the model's exact context/layout features from those authenticated bytes; pin the feature, quantization, weight and policy versions; prove deterministic integer inference for every relevant candidate; and bind those classifications to the same ordered candidate commitment consumed by the existing selector. Range, rounding and overflow constraints and JavaScript/Noir parity tests are required. Merely accepting a model-supplied label, feature vector or weight hash as an unconstrained witness would not establish that relationship. A smaller feature set already available to the proof reader may be a more practical first version than proving PDF.js layout behavior.

The separate existing regression verifies five real proof stages over a synthetic invoice. It does not close the missing PDF objects/xref/file binding, complete reference extraction, or cryptographically execute final escrow selection. Every extractor result therefore remains `settlementAuthorized: false`. Model accuracy work and completing that proof chain are separate prerequisites for integration.

## Reproduction and next work

Build the compiled entry points first as described in the [extractor README](../../packages/front-core/src/invoice-evidence/README.md), then run from `packages/mail-extension`:

```sh
pnpm train:invoice-model --synthetic --epochs 800 --learning-rate 2 --l2 0.0001 --out .cache-evidence/models/example.json
pnpm compare:invoice-model --corpus /absolute/path/to/local/corpus --model .cache-evidence/models/example.json
```

Use a fresh ignored output path; the trainer refuses to overwrite an artifact. The browser inspector accepts a local model file and provides manual annotation export with initially blank labels. Reviewers must label actual occurrences, group supplier/template variants together, reserve an independent test set before fitting, and keep private exports local. Previously inspected documents belong in development. Banking/reference heads need their own reviewed examples and metrics. Supported proof grammar and authenticated source binding must improve before semantic gains can produce useful settlement coverage.

Validation completed for this implementation: 69 front-core invoice tests, 73 extension invoice tests, two production browser tests, and the focused library/inspector builds. Browser tests cover local worker/model loading, reviewed annotation export, complete candidate batches, unchanged circuit records and recovery from invalid model files. The runtime also tests that a disabled model head still abstains when floating-point softmax saturates to 1. No private invoices, extracted text, annotation exports or model artifacts are included in the change.
