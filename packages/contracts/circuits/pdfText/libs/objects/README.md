# pdf_objects

The objects lane of the PDF invoice proof: from a PDF's trailer to its glyph table and its page list, in circuit. It discharges the second and third obligations `libs/text/src/lib.nr` states and publishes the two fields the escrow's `attachment.nr` pins, `fonts_commit` and `pages_commit`. The crate header in `lib/src/lib.nr` says what is proven and what is not; this file carries the corpus survey the bounds come from, the object-location decision, the bounds, and the measurements.

## Corpus survey

Five real invoices under `packages/mail-extension/test/corpus/invoices/` (gitignored, never committed), read by `test/survey.ts` on 2026-09-10. Run it from `packages/mail-extension` with `pnpm dlx tsx ../contracts/circuits/pdfText/libs/objects/test/survey.ts`.

| invoice | bytes | xref | ObjStm | page tree | pages | fonts on a page | font types | `/ToUnicode` | `/Differences` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Harbour Freight | 30,666 | classic (behind a 223-byte HTTP prefix, so `startxref` is off by 223 and `lib/xref.ts` falls back to scanning) | no | root with 2 kids, `/Resources` inline on the root and inherited | 2 | 2 | Type1 `/WinAnsiEncoding` | none | none |
| the Lexware invoice | 57,060 | stream (`/W [1 2 1]`, 87 B) | yes: one, 12 objects, holding the page, both fonts, the descendants, the pages root | root, 1 kid, all in the ObjStm | 1 | 2 | Type0 `/Identity-H`, CIDFontType2, `/CIDToGIDMap /Identity` | both, Flate, 2-byte codes, 1 bfchar + 6 bfrange, 67 and 32 rows | none |
| invoice C | 62,621 | classic, `/Prev` chain of 2 (objects 1 and 4 defined twice) | no | depth 3: root, node, node, page | 1 | 1 | Type0 `/Identity-H` | Flate, 71 bfchar, one destination with no 1252 form | none |
| invoice D | 84,429 | classic, `/Prev` | no | depth 3 | 1 | 1 | Type0 | Flate, 66 bfchar | none |
| the Xero invoice | 148,370 | classic, `/Prev` | no | depth 2 | 1 | 13 | Type3, all | Flate, 1 to 48 rows each, 1-byte codes, bfchar and bfrange | inline `/Encoding` dict, 109 to 249 names each, all `gNN` subset names |

Every stream is one dynamic DEFLATE block, zlib-wrapped, `/Length` direct. Every CMap has one codespace range, at most two-byte codes, at most one UTF-16 unit per destination, no surrogates, and no array-form `bfrange`. No font uses an `/Encoding` object through a reference. The 70 `/Differences` names in the corpus are all `gNN`, so every one resolves to nothing and every Xero glyph draws through its CMap. `/Resources` is inline on every page or page-tree node; none is a reference. Content is one stream per page, 931 to 11,959 compressed bytes.

Two shapes the corpus does not have and the reader does not read: `/Encoding` as a reference is planned for and tested; array-form `bfrange`, an `/XRefStm` hybrid and `/DecodeParms` predictors are not.

## Object location

Two ways to reach object `n`: walk the cross-reference to its offset, or take the offset as a witness and check the bytes there. Measured in `bin/` on bb 5.2.0-nightly.20260807 at a 32,768-byte file: `header::object_at`, which reads 26 bytes at the witnessed offset and asserts `<n> <gen> obj` with white space before and after, costs **663 gates per object**; the file itself as a ROM costs about 143,000 once at that width, 186,000 at 65,536. A classic cross-reference lookup would be a subsection-header parse and a 20-byte row read per section in the `/Prev` chain, on the order of 1,000 gates per object per section, plus for a cross-reference stream one more inflate at about 60,000 fixed. Neither cost decides it.

What decides it is what each proves. The file's bytes are committed, so a witnessed offset cannot lie about content: whatever is at the offset is what the proof reads, and the header pins which object number it is. What it leaves the prover is the choice between two definitions of one number, which the corpus has (objects 1 and 4 in the three Adobe-produced files, an incremental update rewriting the catalog's `/Metadata`) and a hostile producer could use to define a second font or page tree that a viewer following the cross-reference would never see. The cross-reference walk closes that; it is the one thing the walk adds, and it is owed. The witnessed offset is what is built, because the walk is three formats (`xref` tables, `/Type /XRef` streams, the `/XRefStm` hybrid) and a `/Prev` chain, and the corpus shows all three on five files. Its cost when built: roughly 150,000 gates per document at these bounds.

Object streams are read the same way: the container is inflated by the inflate lane's witness, and a member is a witnessed offset into the container's `num offset` header, checked to sit on an even token and to name `n`.

## Where the cost is, and why the lane does not fit one leaf

The parsers are token walks, not byte automata. A byte-wide automaton in the shape of `pdf_text::scan` was built first and measured at 1,105 gates a byte for a dictionary and 535 for a CMap; a dictionary is mostly the inside of tokens, and the automaton pays its whole dispatch on each. `tokens.nr` instead takes the token list as a hint the circuit derives itself, checks that the tokens tile the bytes with one table read per byte (a token's bytes are of its class, the byte after a scalar would not have continued it, everything between tokens is white space), and walks the grammar over tokens. Measured:

| circuit | bound | gates |
| --- | --- | --- |
| dictionary, byte automaton | 128 B / 256 B / 512 B | 148,521 / 289,961 / (1,105 per byte) |
| dictionary, token walk | 256 B, 64 tokens | 164,004 |
| dictionary, token walk | 512 B, 64 tokens | 239,588 |
| dictionary, token walk | 512 B, 128 tokens | 291,412 |
| CMap, byte automaton | 256 B / 512 B | 144,875 / 281,835 (535 per byte) |
| file ROM, 32,768 B | 8 windows of 256 | 163,574 |
| file ROM, 65,536 B | 8 windows of 256 | 302,838 |
| `object_at` | per object | 663 |

So a dictionary costs **295 gates a byte plus 810 a token**, about 36,600 fixed, and a font dictionary of 130 bytes and 30 tokens is about 100,000 gates. Every dictionary the walk reads is a full window at its bound whether or not the document uses it, and the walk reads the trailer, the catalog, `NODES_MAX` tree nodes, `RES_SLOTS` resource objects, `FONTS_MAX` fonts, as many encoding objects, and a stream dictionary per content stream, CMap and object stream. Inflating a CMap costs the inflate lane's 53,700 per block slot plus 24 a plaintext byte and 168 a token, about 180,000 at the bounds below; the object stream about 330,000.

The whole-document circuit at the bounds below is measured in the table at the end. At those bounds it is several browser leaves in size; the shape that fits is the one every other lane has: one leaf per object read, with the walk's state (the object number expected next, the fonts named so far, the rows justified so far) folded between them the way `invoiceTree` folds a `RangeClaim`. That is not built. What is built is the whole walk as one circuit, so that every check exists, every one is tested, and the fold is a partition of this code rather than a design.

## Bounds

The committed bounds are the **Harbour Freight profile**: what the demo invoice needs, so that the whole document is one browser leaf. The "corpus" column is what the five invoices need together; the table after the next shows what those cost. All in `lib/src/document.nr` unless named otherwise.

| global | value | corpus | why |
| --- | --- | --- | --- |
| `FILE_MAX_LEN` (`bin/`, `leaf/`) | 32,768 | 30,666 Harbour Freight; 57,060 Lexware; 148,370 Xero | one ROM holds the file |
| `MAX_PAGES` | 2 | 2 | `MAX_ATTACHMENT_PAGES` in the escrow |
| `NODES_MAX` | 3 | 4 (invoice C: root, two nodes, page) | page-tree nodes walked, pages included |
| `TREE_DEPTH_MAX` | 2 | 3 | |
| `CONTENTS_MAX` | 1 | 1 | streams one page may list |
| `FONTS_MAX` | 2 | 2, except Xero's 13 | fonts resolved; each is a font dictionary, a CMap inflate and a CMap scan |
| `RES_SLOTS` | 1 | 0 | `/Resources` read through a reference |
| `CMAP_C / P / T / B` | 64 / 64 / 64 / 1 | 525 / 1,399 / 455 / 1 | `/ToUnicode` inflate; Harbour Freight has none |
| `OBJSTM_C / P / T / B` | 64 / 128 / 32 / 1 | 1,074 / 2,778 / 969 / 1 | object-stream inflate; Harbour Freight has none |
| `OBJSTM_HEADER_MAX` | 32 | 82 | bytes of `num offset` pairs aligned |
| `TRAILER_W / T` | 128 / 32 | 130 B | |
| `CATALOG_W / T` | 128 / 32 | 129 B | |
| `NODE_W / T` | 256 / 64 | 378 B (Xero page) | |
| `RES_W / T` | 128 / 32 | | also an `/Encoding` object |
| `FONT_W / T` | 128 / 32 | 131 B, except Xero's 947 to 2,250 (inline `/Widths` and `/Differences`) | |
| `STREAM_W / T` | 64 / 16 | 41 B | |
| `CMAP_TOKENS` | 32 | 4 + 2 per row: 293 for invoice C | |
| `dict::ARR_MAX` | 4 | 2 | `/Kids`, `/Contents`, `/DescendantFonts` |
| `dict::FONTMAP_MAX` | 4 | 13 | at most `pdf_text::font::MAX_FONTS` |
| `dict::DIFF_MAX` | 8 | 249 | |
| `cmap::RANGES_MAX` | 8 | 71 | |
| `table::ROWS_PER_FONT_MAX` | 8 | 71 codes, fewer rows | codes one font maps; `pdf_text::font::MAX_GLYPH_ROWS` is 512 over all fonts |

The corpus profile measured below is `FILE_MAX_LEN` 65,536, `NODES_MAX` 6, `TREE_DEPTH_MAX` 4, `CONTENTS_MAX` 2, `FONTS_MAX` 4, `RES_SLOTS` 2, CMap inflate 1,024 / 1,536 / 512, object stream 2,048 / 4,096 / 1,024, header 512, windows 256/64, 256/48, 512/128, 512/128, 256/64, 128/32, `CMAP_TOKENS` 384, `ARR_MAX` 8, `FONTMAP_MAX` 24, `DIFF_MAX` 256, `RANGES_MAX` 128, `ROWS_PER_FONT_MAX` 128. Xero does not fit either: 13 Type 3 fonts at 947 to 2,250 bytes each need the fold below, not wider bounds.

## The table's layout

`pdf_text::font` reads rows as ranges: a row covers `key ..= key + span` and a code whose destination is its own WinAnsi projection needs no row. `table::derive_rows` writes that layout canonically, so the page lane's table builder has to write the same for the two `fonts_commit`s to agree: mapped codes in ascending order, identity codes dropped, a maximal run of consecutive codes drawing consecutive single bytes (staying under 256) or drawing nothing merged into one row, every other code its own row with `span` 0, `adv` always `DEFAULT_ADV`, `has_out` always true. Font slots are in the order the page-tree walk first meets each resource name (preorder, each `/Font` map in dictionary order); a name met twice must name the same object, since the table is one for the document. `table::justify` asks only that a table is faithful to the file, so a table both lanes hold and both prove is one statement whatever its layout.

## Tests

`aztec-nargo test` in `lib/`: the token tiling and the three lies it refuses (a name split in two, a token hidden between tokens, a string ended early); the dictionary walk on the corpus's own shapes (a Harbour Freight page and pages node, the Lexware inline resources, an Adobe Type0 font, a Xero inline encoding, a stream dictionary with a comment and a string holding `>>`); the glyph list (names that carry money, a subset name provably absent, `uniXXXX`); the CMap walk (the Xero preamble, two-byte codes, the array form); and whole documents built by `tests/fixture.nr` from parts (the Harbour Freight shape folding two pages in order, a Type0 CMap beside a Type3 `/Differences` producing the rows code by code, a kid or a font the file does not define, a CMap witness that lies about its plaintext).

`test/witness.ts` writes `bin/Prover.toml` (gitignored) for one real invoice so `nargo execute` runs the circuit over it; the witness is the file's bytes and the inflate traces of the streams it reads, and everything else the circuit derives. `test/glyphlist.ts` regenerates `lib/src/glyphlist.nr`.

## Cost

Measured with `bb gates` at nargo 1.0.0-beta.25 / bb 5.2.0-nightly.20260807. `bin/` is the whole document as one circuit; `leaf/` is one step of the fold below.

| circuit | gates | leaves at 1,800,718 |
| --- | --- | --- |
| whole document, corpus profile (`bin/` at the bounds named above) | still compiling: two hours of CPU without finishing, where the Harbour Freight profile compiles in 28 minutes; the pieces above put it near 10 million | about 6 |
| whole document, Harbour Freight profile (the committed bounds) | 1,736,991 | 1 |
| `leaf/`: one page-tree node, its content stream if a page, the state in and out | 374,259 | 1 |

`nargo execute` of `bin/` over the Harbour Freight invoice, with `bin/Prover.toml` from `test/witness.ts`, solves: the circuit accepts the file as it was mailed, HTTP prefix included, and publishes its two commitments. Executing takes ten seconds; compiling the circuit twenty-eight minutes.

## The fold

One circuit per document is one measurement, and the corpus profile is the many leaves the table says. The shape that fits is one leaf per object read, with the walk's state carried between leaves the way `invoiceTree` folds a `RangeClaim`. `lib/src/fold.nr` is that state and `leaf/` is its most repeated step.

**State.** `fold::State`: the file commitment, the stack of kids still to visit (each with whether a node above it carried `/Resources`), the pages seen and their witnessed `content_commit`, and the fonts named so far sorted by name. `fold::commit` is one Poseidon2 over all of it. A leaf publishes `(file_commit, state_in, state_out)`.

**Steps, each its own circuit.** `open`: the trailer and the catalog, leaving the page-tree root pending. `node` (built, `leaf/`): pop the next node, read it, push its kids or record its page and content stream. `font`: one font from the sorted list, its dictionary, its `/ToUnicode` inflated and read, its `/Encoding` if a reference, the table's rows for it justified against the table whose commit the state carries, the rows' end advanced. `close`: the table's fonts are the state's, `rows_end` is the table's row count, and the escrow's `ObjectsClaim { fonts_commit, pages_commit }` is published from the state's pages and the table. Harbour Freight is `open`, three `node`, two `font`, `close`: seven leaves, the largest the `node` at 374,259 gates, the `font` about 143,000 for the file plus a 128-byte dictionary at 100,000 plus a CMap inflate at 190,704 and a CMap scan (295 a byte, so 450,000 at 1,536 bytes) when the font has one.

**Who checks the chain.** Two ways, and the choice is piece 2's ECCVM measurement, not this lane's:

- *The escrow verifies every leaf.* `attachment.nr` grows an `objects: [[Field; 3]; MAX_OBJECT_LEAVES]` slot, checks `state_out[i] == state_in[i + 1]` and one `file_commit` across them, and reads `fonts_commit`, `pages_commit` off the last. Each leaf spends one recursive verification of the transaction's 33: Harbour Freight's seven bring its 12 to 19. Nothing in the leaves changes; they are the circuits above.
- *The last leaf folds its predecessors.* Each leaf verifies the proof of the leaf before it, so the escrow's objects slot stays one proof. `invoiceTree/node` at `dbefcd73f` measured 1,430,157 gates for two child verifications, so one is about 715,000: a `node` leaf becomes about 1.1 million, a `font` leaf with a CMap about 1.6 million, both under the wall. Nothing is spent from the transaction's budget, at the price of a sequential proving chain and a verification key per step kind pinned in every step that can follow it.

The `node` leaf is what a step costs either way: 143,000 for the file, 164,000 for the node dictionary at 256 bytes and 64 tokens, 100,000 for the stream dictionary, two headers at 663, and about 3,000 for the two state commitments.
