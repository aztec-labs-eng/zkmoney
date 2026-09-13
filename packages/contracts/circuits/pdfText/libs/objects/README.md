# pdf_objects

The objects lane of the PDF invoice proof: from a PDF's trailer to its glyph table and its page list, in circuit. It discharges the second and third obligations `libs/text/src/lib.nr` states and publishes four fields for the bound attachment join: `fonts_commit`, `pages_commit`, `file_commit`, and `file_len`. The escrow caller still needs the bound PDF integration described below. The crate header in `lib/src/lib.nr` says what is proven and what is not; this file carries the split, the corpus survey the bounds come from, the object-location decision, the bounds, and the measurements. What binds the lane to the signed bytes, and what it still owes, is item 6 of `docs/paylink/pdf-invoice-proof.md`.

## The walk as leaves

The walk is split at object reads into five leaf circuits under `pdfText/objects/`, each a step over the walk's state (`lib/src/fold.nr`), with the steps themselves in `lib/src/steps.nr`:

- `file` (`objects_file`): every byte of the file, hashed into the block tree and absorbed into the sponge the escrow holds the body's decoded bytes to. Its `state_in` is `STATE_START`, which no state commits to, so every chain starts here.
- `open` (`objects_open`): checks `%PDF-`, the last `startxref` and `%%EOF` at the file's end, reads the trailer (a classic table's, or the XRef stream's dictionary), inflates the one object stream when the file has one, reads the catalog, pushes the page tree's root, and fixes the glyph table (`assert_sorted`, `table_commit`, its counts).
- `visit` (`objects_visit`): up to `VISITS` dictionary reads, each popped off the state's stack: page-tree nodes and the resource dictionaries they reference. An inner node pushes its kids last first; a page's `/Contents` has to be one Flate stream the file frames, and the page is folded into `pages_acc` with its final content state and the table. A node's `/Resources` may be inline or a reference, including resources inherited from an ancestor. A reference schedules another authenticated dictionary read using the same file-block or object-stream location checks. Its `/Font` map is still inline and is merged into the state's font list, one object per name; everything the node draws through is pushed onto the draw stack.
- `draws` (`objects_draws`): up to `DRAWS` of those objects, read and refused if they paint. See the rule below.
- `font` (`objects_font`): one table slot, in slot order, once the stack is empty: the font object the list names for the slot's name, its subtype and code width, its `/Encoding` (inline or a reference), its `/ToUnicode` inflated and read as a CMap, and `table::justify` over the slot's rows, which start where the previous slot's ended.

Every leaf publishes `Step { state_in, state_out, keys_commit }`. `objects_node` verifies two adjacent steps under any of the six admitted keys (the five leaves' and its own), which it takes as a witness and whose commitment it requires both children to carry, and publishes their join. `objects` verifies the last two, holds `keys_commit` to `root/src/keys.nr` (written by `packages/mail-extension/scripts/objectsKeys.ts` from the compiled leaves and node), holds the first state to `STATE_START` and the last to a finished walk (`fold::close`: nothing pending, nothing undrawn, a page, every slot justified, every row claimed), and publishes `fonts_commit`, `pages_commit`, `file_commit`, and `file_len`. Order needs no index: a visit needs the stack non-empty, a font step needs it empty and nothing refills it.

The pending stack reserves the high bit of each `u32` object number for a resource-dictionary read (`PENDING_RESOURCE`); page-tree and resource object numbers must therefore be below `2^31`. Resource references are pushed above the referencing node's children, so inherited fonts are read before those children. A page-local reference may be read in the next leaf, but `font` and `fold::close` require the pending stack to be empty. The resource read therefore cannot be omitted when closing a walk. This keeps the state layout and the four-read visit budget unchanged.

A leaf holds only the file blocks it reads. `lib/src/blocks.nr` makes the file a Merkle tree of 256-byte blocks, 1,024 of them; `file` builds the root from every byte, the state carries it, and every other read opens a run of consecutive blocks against it. The whole file as a ROM costs about 143,000 gates at 32 KiB and grows with the file; a run of blocks costs about 1,500 gates a block whatever the file's size.

`file_commit` and `file_len` are what hold all of this to the signed message. The body's bound base64 leaves absorb every byte they decode into the same carried sponge (`invoice_commit::file_absorb`), and `join_attachment_bound` flushes that chain, holds it to `file_commit`, and holds the bytes it covered to `file_len`. So the table the page leaves read through is the table of the file the supplier's domain signed, and a chain that stopped short of the whole attachment is a refusal rather than a pass over a prefix. Without this the walk proves a font table and a page list of a file nobody signed, which is a substituted glyph table and a substituted total. `join_attachment` and its two-field claim stay as they are, for the escrow that does not verify this lane. The bound base64 leaf that would produce this chain measures 2,680,575 gates against the wall's 1,800,718, so it does not prove in a browser as written; item 6 of the doc carries the number and the shapes that might. What the body's leaves do not yet decode — the base64 run's padded tail, which sits in the leaf that sweeps rather than decodes — is in item 6 of `docs/paylink/pdf-invoice-proof.md`, with the measured coverage.

What this lane pins from `pdf_text` is the glyph table: `fonts_commit` is `font::table_commit` over a `FontTable`, `justify` writes rows `font::decode` reads, and `assert_sorted` is what makes an absent code absent. `MAX_FONTS`, `MAX_GLYPH_ROWS`, the row layout and that commitment are therefore one statement shared with the page lane, and a change to any of them moves both lanes and both keys at once.

## What a page may not carry

A page's drawn text has to be in the content stream the page lane reads. Three things put text on a page that no lane reads: a form XObject invoked by `Do`, a tiling pattern's own content stream, and an annotation's appearance stream, which is painted over the page and is not in its content at all. `pdf_text`'s operator set has no `Do`, so any of them would be a total a reader sees and the proof does not.

What draws is refused; what cannot is admitted. A tiling pattern carries a content stream of its own, and no read tells it from a shading pattern that carries none, so `visit` refuses any `/Pattern` in inline or referenced resources. Every `/XObject` entry and every annotation is pushed onto the state's draw stack instead, and a `draws` step reads each one: an XObject's `/Subtype` may not be `/Form`, and an annotation may carry no `/AP`. An image and a bare annotation therefore cost one dictionary read and nothing else, and `fold::close` refuses a walk with an entry no step read, so a page cannot hide one by leaving it on the stack.

Across the corpus, counting the ancestors a page inherits resources from, every index names at least one `/XObject`: indexes 2 and 3 name form XObjects (one and two), the rest name images alone. None names a pattern. Indexes 0, 2, 4 and 5 carry annotations — two, one, eight and eight — and not one has an appearance stream. So the precise rule admits 0, 1, 4 and 5 and refuses 2 and 3 for their forms, where refusing every `/XObject` and every `/Annots` outright would have refused all six. Refusing all three by key alone cost 13,357 gates in `visit` and 3,352 in `open`, all of it the extra keys in every dictionary scan. Reading them instead costs 59,819 more in `visit`, which captures both lists and stacks their entries, and a `draws` leaf at 658,383 gates per four objects.

## Corpus survey

Six local invoices under `packages/mail-extension/test/corpus/invoices/` (gitignored, never committed), by index in sorted order. Indexes 4 and 5 are one document twice. `test/survey.ts` reads them; run it from `packages/mail-extension` with `pnpm dlx tsx ../contracts/circuits/pdfText/libs/objects/test/survey.ts`.

| index | bytes | xref | ObjStm | page tree | pages | fonts on a page | font types | `/ToUnicode` | `/Differences` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | 148,370 | classic, `/Prev` | no | depth 2 | 1 | 13 | Type3, all | Flate, 1 to 48 rows each, 1-byte codes, bfchar and bfrange | inline `/Encoding` dict, 109 to 249 names each, all `gNN` subset names |
| 1 | 57,060 | stream (`/W [1 2 1]`, 87 B) | yes: one, 12 objects, holding the page, both fonts, the descendants, the pages root | root, 1 kid, all in the ObjStm | 1 | 2 | Type0 `/Identity-H`, CIDFontType2, `/CIDToGIDMap /Identity` | both, Flate, 2-byte codes, 1 bfchar + 6 bfrange, 67 and 32 rows | none |
| 2 | 62,621 | classic, `/Prev` chain of 2 (objects 1 and 4 defined twice) | no | depth 3: root, node, node, page | 1 | 1 | Type0 `/Identity-H` | Flate, 71 bfchar, one destination with no 1252 form | none |
| 3 | 84,429 | classic, `/Prev` | no | depth 3 | 1 | 1 | Type0 | Flate, 66 bfchar | none |
| 4, 5 | 30,666 | classic (behind a 223-byte HTTP prefix, so `startxref` is off by 223 and `lib/xref.ts` falls back to scanning) | no | root with 2 kids, `/Resources` inline on the root and inherited | 2 | 2 | Type1 `/WinAnsiEncoding` | none | none |

Every stream is one dynamic DEFLATE block, zlib-wrapped, `/Length` direct. Every CMap has one codespace range, at most two-byte codes, at most one UTF-16 unit per destination, no surrogates, and no array-form `bfrange`. No font uses an `/Encoding` object through a reference. The 70 `/Differences` names in index 0 are all `gNN`, so every one resolves to nothing and every glyph there draws through its CMap. `/Resources` is inline on every page or page-tree node in this corpus; separate synthetic fixtures cover resource references on pages and ancestors. Content is one stream per page, 931 to 11,959 compressed bytes. Page-tree nodes run to 377 bytes, which is what sets `NODE_W`.

Two shapes the corpus does not have and the reader does not read: `/Encoding` as a reference is planned for and tested; array-form `bfrange`, an `/XRefStm` hybrid and `/DecodeParms` predictors are not.

## Object location

Two ways to reach object `n`: walk the cross-reference to its offset, or take the offset as a witness and check the bytes there. `header::object_at`, which reads 26 bytes at the witnessed offset and asserts `<n> <gen> obj` with white space before and after, costs 663 gates per object. A classic cross-reference lookup would be a subsection-header parse and a 20-byte row read per section in the `/Prev` chain, on the order of 1,000 gates per object per section, plus for a cross-reference stream one more inflate at about 60,000 fixed. Neither cost decides it.

What decides it is what each proves. The file's bytes are committed, so a witnessed offset cannot lie about content: whatever is at the offset is what the proof reads, and the header pins which object number it is. What it leaves the prover is the choice between two definitions of one number, which the corpus has (objects 1 and 4 in index 2, an incremental update rewriting the catalog's `/Metadata`) and a hostile producer could use to define a second font or page tree that a viewer following the cross-reference would never see. The cross-reference walk closes that; it is the one thing the walk adds, and it is owed. The witnessed offset is what is built, because the walk is three formats (`xref` tables, `/Type /XRef` streams, the `/XRefStm` hybrid) and a `/Prev` chain, and the corpus shows all three. Its cost when built: roughly 150,000 gates per document at these bounds, which is one more leaf.

Object streams are read the same way: `open` inflates the container out of the file's blocks and commits to its plaintext, and a leaf reading a member holds the plaintext to that commitment and takes the member at a witnessed offset into the container's `num offset` header, checked to sit on an even token and to name `n`.

## What a dictionary costs

The parsers are token walks, not byte automata. A byte-wide automaton in the shape of `pdf_text::scan` was built first and measured at 1,105 gates a byte for a dictionary and 535 for a CMap; a dictionary is mostly the inside of tokens, and the automaton pays its whole dispatch on each. `tokens.nr` instead takes the token list as a hint the circuit derives itself, checks that the tokens tile the bytes with one table read per byte (a token's bytes are of its class, the byte after a scalar would not have continued it, everything between tokens is white space), and walks the grammar over tokens. Measured:

| circuit | bound | gates |
| --- | --- | --- |
| dictionary, byte automaton | 128 B / 256 B / 512 B | 148,521 / 289,961 / (1,105 per byte) |
| dictionary, token walk | 256 B, 64 tokens | 164,004 |
| dictionary, token walk | 512 B, 64 tokens | 239,588 |
| dictionary, token walk | 512 B, 128 tokens | 291,412 |
| CMap, byte automaton | 256 B / 512 B | 144,875 / 281,835 (535 per byte) |
| file as a ROM, 32,768 B | 8 windows of 256 | 163,574 |
| `object_at` | per object | 663 |

So a dictionary costs 295 gates a byte plus 810 a token, about 36,600 fixed.

## Bounds

In `lib/src/steps.nr` unless named otherwise. The profile is what indexes 1 to 5 need; index 0 is past it on its fonts (13 Type 3 fonts, 947 to 2,250 bytes each), and its content stream is past the inflate lane's bound as well.

| global | value | corpus | why |
| --- | --- | --- | --- |
| `FILE_MAX` | 163,840 (640 blocks) | 148,370 | bytes `open` hashes; `blocks::BLOCKS_MAX` is 1,024 |
| `VISITS` | 4 | 4 nodes (index 2) | page-tree nodes and resource dictionaries one `visit` leaf reads; more reads is more leaves |
| `fold::PENDING_MAX` | 8 | 2 | page-tree nodes and resource dictionaries pending across the walk |
| `fold::FONTS_MAX` | 24 | 13 | `pdf_text::font::MAX_FONTS` |
| `STM_C / P / T / B` | 2,048 / 4,096 / 1,024 / 1 | 1,074 / 2,778 / 969 / 1 | object-stream inflate |
| `STM_HEADER_MAX` | 128 | 82 | bytes of `num offset` pairs aligned |
| `CMAP_C / P / T / B` | 1,024 / 1,536 / 512 / 1 | 525 / 1,399 / 455 / 1 | `/ToUnicode` inflate |
| `CMAP_TOKENS` | 384 | 4 + 2 per row: 293 (index 2) | |
| `TRAILER_W / T` | 256 / 64 | 130 B | |
| `CATALOG_W / T` | 256 / 48 | 129 B | |
| `NODE_W / T` | 512 / 128 | 377 B (index 0) | |
| `FONT_W / T` | 256 / 64 | 131 B, except index 0's 947 to 2,250 | |
| `ENC_W / T` | 128 / 32 | | an `/Encoding` object |
| `STREAM_W / T` | 64 / 16 | 41 B | a content or CMap stream's dictionary |
| `STM_DICT_W / T` | 128 / 32 | | the object stream's dictionary |
| `dict::ARR_MAX` | 4 | 2 | `/Kids`; four pages is the escrow's `MAX_PAGE_ROOTS` |
| `dict::FONTMAP_MAX` | 4 | 2, except index 0's 13 | |
| `dict::DIFF_MAX` | 8 | 249 (index 0) | |
| `cmap::RANGES_MAX` | 128 | 71 | |
| `table::ROWS_PER_FONT_MAX` | 128 | 71 codes, fewer rows | codes one font maps; `pdf_text::font::MAX_GLYPH_ROWS` is 512 over all fonts |

## The table's layout

`pdf_text::font` reads rows as ranges: a row covers `key ..= key + span` and a code whose destination is its own WinAnsi projection needs no row. `table::derive_rows` writes that layout canonically, and the page lane's table builder writes the same, so the two `fonts_commit`s agree: mapped codes in ascending order, identity codes dropped, a maximal run of consecutive codes drawing consecutive single bytes (staying under 256) or drawing nothing merged into one row, every other code its own row with `span` 0, `adv` always `DEFAULT_ADV`, `has_out` always true. Font slots are in the page lane's order, sorted by packed name; a `font` leaf finds its slot's object by name in the state's list, so the walk's order does not matter. `table::justify` asks only that a table is faithful to the file, so a table both lanes hold and both prove is one statement whatever its layout.

## Cost

Measured with `bb gates` at nargo 1.0.0-beta.25 / bb 5.2.0-nightly.20260807, against the browser wall at 1,800,718.

| circuit | gates |
| --- | --- |
| `objects_file`, 640 blocks hashed and absorbed | 993,578 |
| `objects_open` | 1,007,800 |
| `objects_visit`, four page-tree or resource dictionaries | 1,421,877 |
| `objects_draws`, four objects | 658,383 |
| `objects_font` | 1,333,005 |
| `objects_node`, two children | 1,432,328 |
| `objects`, the root, two children | 1,434,382 |
| `blocks::file_root` alone, 640 blocks | 496,785 |

The indirect-resource update was measured with bb 5.2.0: `open` adds 3 gates for the reserved object-number bit and `visit` adds 1,359 gates. `nargo compile --force` exits successfully but still emits the pre-existing `dict::scan` Brillig constraint-analysis diagnostics; the execution, adversarial-witness and recursive-proof tests below are additional checks, not a resolution of those diagnostics.

The file step is linear in `F`: a block hash and a node hash per 256-byte block, and a permutation per 31-byte pack. It measures 13,640 / 21,248 / 36,628 / 67,439 / 129,087 / 252,600 / 499,538 gates at bounds 1,280 / 2,560 / 5,120 / 10,240 / 20,480 / 40,960 / 81,920, which is `5,818 + 6.0235 F`; at `FILE_MAX` that fit gives 992,708 against the 993,578 it measures, 807,140 under the wall.

That row was a fit rather than a reading until the sponge stopped rolling. `invoice_leaf_lib::absorb` carries a roll of the pack starting at every byte, which is what a leaf whose carry is a witness needs; absorbing a whole file carries nothing in, so every pack starts at a multiple of `PACK_BYTES` and one roll entry in thirty-one is read. Building the other thirty cost an array as wide as the file and a loop as long, which the compiler rewrites per byte: compilation went as `F^2.07` and projected about four hours at `FILE_MAX`, and two attempts were stopped by the host's memory watchdog before they finished. `file_absorb_aligned` builds the aligned packs instead. The same bounds now compile in 2 / 2 / 2 / 4 / 5 / 9 / 20 seconds and `FILE_MAX` in 46 s, and the circuit is cheaper besides: rolled measured `6,634 + 8.9044 F`, or 1,465,533 fitted at `FILE_MAX`.

A document proves as `file`, `open`, one `visit` per four page-tree nodes or referenced resource dictionaries, one `draws` per four objects its pages draw through and one `font` per table slot, joined pairwise by nodes until two remain for the root. `document.nr`, the same walk as one circuit, is kept in `bin/` as the reference the leaves partition; at the corpus profile it does not compile in two hours.

## Tests

`nargo test` in `lib/`: the token tiling and the three lies it refuses (a name split in two, a token hidden between tokens, a string ended early); the dictionary walk on the corpus's own shapes; the glyph list (names that carry money, a subset name provably absent, `uniXXXX`); the CMap walk; whole documents built by `tests/fixture.nr` from parts; and `tests/fold.nr`: the block hash, the file root, a state's commitment and a page's fold pinned to the values `packages/mail-extension/test/objects/plan.test.ts` pins, a block the root does not hold, and the chain's and the close's refusals.

In `packages/mail-extension`: `test/objects/plan.test.ts` holds every bound the TypeScript mirror uses to the Noir source and plans the demo PDF; `test/objects/walk.node.test.ts` executes every leaf over the demo PDF and holds each published state to the mirror's; `test/objects/prove.node.test.ts` proves the demo through the whole pipeline and runs the escrow's `join_attachment` over the lanes' public inputs through `invoiceTree/attachment_join`. `test/objects/resources.node.test.ts` executes direct and inherited resource references, checks a reference carried across leaves, refuses substituted objects, altered file blocks and patterns, and proves/verifies the complete objects walk with a resource reference through its recursive root with UltraHonk. `test/objects/corpus.ts` plans the local corpus by index.

`test/witness.ts` writes `bin/Prover.toml` (gitignored) for one local PDF so `nargo execute` runs the whole-document reference over it. `test/glyphlist.ts` regenerates `lib/src/glyphlist.nr`.
