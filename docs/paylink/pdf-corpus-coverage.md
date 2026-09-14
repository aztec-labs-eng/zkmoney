---
title: PDF proof coverage and next implementation steps
---

# PDF proof coverage and next implementation steps

The next work should make the proof walker handle ordinary indirect PDF structures, make the page candidate set agree with the reader, and broaden authenticated MIME framing. More classifier training cannot remove these format refusals. The complete synthetic proof flow works, but the measured corpus coverage is still low.

## Measurement and limits

The 2026-09-14 run used the current checkout's 264 PDF files and the newer 696-file `inspector-round8-20260912` corpus retained in the invoice scorer worktree. Deduplicating by complete-file SHA256 gives **696 distinct PDFs**: the checkout contributes 263 distinct files, all already in the newer corpus. The aggregate corpus fingerprint, calculated by hashing the sorted SHA256 strings joined with newlines, is `309f87a140ae6ba7ce1d6fe0fd09cd91acd36c1cc0a476a95f83e8be77f8c642`.

Source manifests assert English for 427 files; language is unknown for 269. They explicitly mark 78 as synthetic; the remaining 618 have unknown synthetic status, not independently established production provenance. The latest two 100-file rounds each carry source assertions of English and visual/manual language review. This run did not redo those reviews. Template-family metadata exists for 523 files and should be used to keep related templates together in future training/evaluation splits.

The report independently ran the production objects, compressed-stream and page planners, their resource checks, and the available page/stream/font joins. It also used the existing test xref reader for descriptive structure inventory. That inventory needed scan fallback for one file; it is not an acceptance authority. Counts of `/Prev`, `/ObjStm` and similar raw markers may include embedded files and are explicitly descriptive, not proof that those structures are active. No PDF was rewritten, no private document was committed and no contents were uploaded.

| Stage | Distinct PDFs passing |
| --- | ---: |
| Objects planner | 61 / 696 |
| Stream planning and inflate witness bounds | 439 / 696 |
| Page planning, font bounds and glyph/candidate checks | 257 / 696 |
| All checked PDF plans and joins agree | **53 / 696 (7.6%)** |
| All checked PDF plans agree and publish at least one money candidate | **38 / 696 (5.5%)** |
| All checked PDF plans agree, among source-asserted English files | 40 / 427 |
| Same, among the latest two 100-file rounds | 35 / 200 |

These are **planner results**, not executed witnesses, verified proofs, candidate recall, total accuracy or settled invoices. A money candidate is not necessarily a payable total. No language assumption, sender-domain assertion, MIME wrapper or model prediction was used to turn a refusal into a pass. Even the 38 files with agreement and monetary candidates still need field truth, sender binding, supported signed envelopes, real proofs and settlement validation.

## What refuses first

The objects planner reports its first refusal. These categories sum to the 635 refused files; fixing one can expose a later restriction.

| First object-planner refusal | PDFs |
| --- | ---: |
| Annotations | 201 |
| Xref/trailer profile | 123 |
| Font maps and font-table bounds | 117 |
| File-size bound | 77 |
| CMap support/bounds | 64 |
| Content-stream structure/bounds | 35 |
| Font dictionary windows | 8 |
| Painting resources | 5 |
| Other dictionary windows | 4 |
| PDF header | 1 |

The most useful distinctions come from inspecting structures independently of that first refusal:

- **199** first refusals are an indirect `/Annots` array; **179** of those documents contain an indirect empty annotation array. Across the corpus, 185 documents contain indirect empty annotation arrays and 34 contain indirect nonempty arrays; a document can contain both. Following and authenticating an empty array is a smaller requirement than supporting annotation painting.
- **97** first refusals are an indirect `/Font` map; 129 documents contain one. Font-map references need the same authenticated object resolution as existing resource references.
- **214** documents contain an empty `/Pattern` map. The current walker refuses the presence of `/Pattern`, including an empty map. All 214 already fail an earlier object check, so this limit would otherwise remain hidden until those checks were repaired. Ten documents have nonempty or unresolved pattern maps; these are a separate painting requirement.
- **331** files report unmapped glyphs in page planning. In **64** files the ordinary text reader finds money candidates while the page planner finds none; 40 of those have no unmapped page glyphs. This establishes an additional text reconstruction/candidate enumeration gap, not just missing fonts. Twenty of the 64 carry source English assertions. The text reader is a diagnostic comparator, not labelled ground truth.
- **239** files have indirect content lengths, 86 have content filter arrays, 51 have `/Contents` arrays and 31 have uncompressed content. These are document-level observations and can overlap with every category above.

On the 427 source-asserted English files, annotation and font-map/table failures account for 194 and 100 first refusals respectively; only one fails first at the CMap stage. This differs substantially from the older web-only corpus and argues for resolving ordinary structures before concentrating exclusively on larger CMaps.

## Recommended implementation order

1. **Keep refusal honest in preflight and the UI.** Unsupported PDF envelopes now return terminal `none` and cannot be admitted through automatic or manual proof requests. The payment page disables payment and says “Payout blocked: invoice proof unavailable”; it retains the extracted fields as readings. A known format refusal does not offer a transport-switch retry. A transient proof retry cannot create a duplicate in-flight payment request. These changes pass 688 extension tests and six targeted browser tests; they do not expand the accepted circuit profile.
2. **Resolve common PDF references and empty containers in the circuit and planner together.** Start with indirect `/Annots` arrays, indirect `/Font` maps and empty `/Pattern` maps. Authenticate the referenced object against the active xref and constrain emptiness where that is the admitted case. Continue refusing nonempty drawing resources unless every draw is accounted for. Follow with indirect `/Length`, equivalent single-filter arrays and normal dictionary/window variations. Do not skip unknown objects, silently drop annotations, or infer emptiness from an absent rendered mark.
3. **Close text and candidate parity before calling new structural passes payable.** Add synthetic reproductions of the reader/page gaps, including positioned runs and split currency/number text, and review private examples against labelled totals, currencies and banking fields. Fix byte/glyph/context reconstruction in the witness and constrained code together. Replay the complete resulting candidate list through the existing scorer. Learnable labels remain advisory; training must not compensate for an omitted candidate or become an uncommitted settlement score.
4. **Broaden MIME as a separate authenticated layer.** The subsequent `pdf-bound-v3` refactor adopts an explicit PDF-only evidence policy: cover text and HTML are authenticated transport and never compete with or fill gaps in PDF fields. It adds bounded mixed/alternative traversal and ordinary header case/order/folding variations while preserving the signed bytes, attachment offsets, continuous base64 state and full-file commitment. The outer boundary must be authenticated by DKIM. This policy does not require decoding opaque cover bodies into economic text, and browser-only relaxation or repackaging a signed message remains invalid. See [the current proof profile](pdf-invoice-proof.md) for supported limits and validation; this audit did not measure real email compatibility.
5. **Expand xref, font, stream and file coverage in measured stages.** Add active-reference handling for additional classic xref forms, incremental revisions, xref streams and object streams before relying on them. Expand font dictionaries, maps and CMaps using bounded steps. Add authenticated ordered content-stream sequences and continuation proofs for larger streams/files rather than blindly multiplying monolithic circuit bounds. Keep OCR, scanned-invoice interpretation and unsupported painting outside this phase.

Steps 2 and 4 can proceed independently. Re-run all stages after each change; the first-refusal counts above are not additive estimates of how many invoices a patch will unlock. Each changed circuit needs matching TS/Noir execution tests, archive regeneration, child/root key admission checks, escrow key regeneration, a real browser proof and final settlement validation.

## Bounds worth targeting

| Observed requirement | Current bound | Corpus measurement |
| --- | ---: | --- |
| Pages per PDF | 4 | Median 1; p95 3; only 9 exceed 4 |
| File bytes | 163,840 | p95 483,510; 662 fit 512 KiB and 687 fit 1 MiB |
| Largest compressed content stream per PDF | 4,096 | p95 7,869; 111 documents exceed the bound |
| Largest decoded content stream per PDF | 24,576 | p95 75,183 among 612 with decoded content; 102 exceed the bound |
| Fonts per page resource map | 4 | p95 7; 85 documents exceed the bound |
| Largest compressed CMap per PDF | 1,024 | p95 1,137 among 465 with CMaps |
| Largest decoded CMap per PDF | 1,536 | p95 1,674 among 464 with decoded CMaps |

The four-page limit is not the first limit to raise. A 512 KiB file profile and bounded continuation through roughly 8 KiB compressed / 80 KiB decoded page content would cover the observed p95 sizes, but those are engineering targets, not approved circuit settings or coverage guarantees. The existing two-page browser proof already takes about eleven minutes and peaks near 9 GiB across its process tree. Any expanded profile needs new latency/memory measurements; accepting larger files in a planner alone does not make them usable in a browser.

## Missing email evidence

The scoped checkout and invoice-model worktrees contain no identified authentic PDF email envelopes. Their 20 unique `.eml` files are generated test fixtures and none carries a PDF. Thus the real sample size for email nesting, header variation, transfer encoding, extra attachments and cover text is **zero**. Wrapping the PDFs in generated messages can test implementation, but cannot establish real email compatibility. The failing UI message identifies an unsupported envelope, not which specific MIME variation the original message contains.

Before setting broader MIME limits, retain a small private sample of original signed invoice emails through the existing local ingestion path. Regression coverage should include benign nonempty covers; payment evidence in covers; folded/reordered/duplicate headers; nested alternatives; missing/extra/reordered parts; truncated boundaries; and base64 wrapping/padding across leaf boundaries. Only aggregate results and synthetic reproductions belong in the repository.

## Reproduction

From `packages/mail-extension`, run the aggregate-only profiler against the local corpus directories:

```sh
pnpm exec tsx test/objects/profile.ts test/corpus/web test/corpus/invoices /path/to/inspector-round8-20260912/corpus > /private/pdf-profile.json
```

Each argument gets a separate cohort summary and the combined report deduplicates file bytes. Add the snapshot's `web-round7` and `web-round8` directories as further arguments to report those cohorts separately. The command writes aggregate metadata to stdout and progress counts to stderr. `PROFILE_DETAILS=/private/details.json` optionally saves per-hash diagnostics for local investigation; keep that file private because parser errors may contain document-specific names. The descriptive inventory is independent of production planner admission. Language/synthetic strata in this report were joined locally from existing source manifests by SHA256; they are not language detection performed by the profiler.
