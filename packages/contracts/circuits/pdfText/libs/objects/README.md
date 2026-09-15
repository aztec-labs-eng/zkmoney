# pdf_objects

The objects lane of the PDF invoice proof: from a PDF's trailer to its glyph table and its page list, in circuit. It discharges the second and third obligations `libs/text/src/lib.nr` states and publishes four fields for the bound attachment join: `fonts_commit`, `pages_commit`, `file_commit`, and `file_len`. The bound PDF caller joins these fields to the signed decoded-file chain and every page’s inflate proof. The crate header in `lib/src/lib.nr` says what is proven and what is not; this file carries the split, the corpus survey the bounds come from, the object-location decision, the bounds, and the measurements. What binds the lane to the signed bytes, and what it still owes, is item 6 of `docs/paylink/pdf-invoice-proof.md`.

## Current supported proof profile

The recursive lane authenticates the cross-reference the last `startxref` names and carries every active object's location in every state: a classic table of up to four subsections, with one older table through `/Prev` (the newer table's rows win, and a row it lists as free stays free), or a `/Type /XRef` stream whose type-2 rows place objects in one object stream. It supports at most 512 objects and generation zero for active objects. Every dictionary and stream header must occur where the cross-reference puts it, and an object-stream member at the pair its entry indexes. It refuses hybrid `/XRefStm`, chains longer than two tables, chained XRef streams, `/Encrypt`, `/DecodeParms` anywhere but on the XRef stream (where a PNG None, Sub or Up predictor is read, with `/Colors` and `/BitsPerComponent` taken at their defaults), nonzero reference generations, escaped PDF names, and prefixes before `%PDF-`. A table is followed immediately by its trailer and the final `startxref`/`%%EOF`; an XRef stream by `endobj` and the same.

Each page must have one Flate stream of at most `PAGE_STREAM_WINDOW` (12,288) compressed bytes. A visit opens 49 consecutive authenticated blocks, zeroes bytes beyond `/Length`, and computes `invoice_commit::page_stream_commit` over that window, the commitment every inflate link publishes. Its page fold is `H(previous, compressed_commit, absolute_file_offset, compressed_len, content_commit, fonts_commit)`. The escrow must verify one matching inflate proof and the complete content chain for every page in tree order. Omitting, reordering or substituting a stream changes the fold. The root still publishes four fields.

A page's `/Annots` may be an inline array or a reference to one array object, which the walk reads as a visit of its own. A form XObject is admitted when its content, inflated at the `STM_*` bounds, carries no text-showing operator; what it draws through is read under the same rule. `/Contents` arrays, appearance streams, patterns, forms that show text and Type3 fonts fail closed. Images remain outside text extraction; this proves born-digital text evidence and does not prove rendered pixels, glyph outlines or visibility under occlusion. The corpus survey and cost tables below describe the earlier profile and are retained as historical measurements, not current acceptance results. In particular, `/Prev`, prefixed and xref-stream entries in that survey are now explicitly refused. Current source and tests take precedence over those historical shape descriptions.

The first xref-bound rebuild on 2026-09-13, before the dictionary radix correction described below, measured 999,783 gates for `file`, 668,202 for `open`, and 521,889 for the one-node `visit` with bb 5.2.0. The visit compiled in 907.73 seconds with the ancestry-cache compiler and every compiler check enabled; 876 seconds were in its initial SSA loop-invariant-code-motion pass. Its peak resident memory was 962,312 KiB. The subsequent LICM optimization compiled the same source in 414.56 seconds with identical bytecode, ABI and gates; see the [pinned compiler report](../../../../../mail-extension/scripts/noir/README.md). Compilation still emits four `dict::scan` Brillig constraint-analysis diagnostics despite exiting successfully; these diagnostics remain an audit item and are not resolved by successful execution tests.

The corrected radix-256 `visit` rebuild measures 521,891 gates, two above that compiler-comparison snapshot. The correction changes circuit bytecode and verification keys; the admitted child keys, objects root and escrow pins must be regenerated together before those archives become a usable settlement path.

## The walk as leaves

The walk is split at object reads into six leaf circuits under `pdfText/objects/`, each a step over the walk's state (`lib/src/fold.nr`), with the steps themselves in `lib/src/steps.nr`:

- `file` (`objects_file`): every byte of the file, hashed into the block tree and absorbed into the sponge the escrow holds the body's decoded bytes to. Its `state_in` is `STATE_START`, which no state commits to, so every chain starts here.
- `xref` (`objects_xref`): checks `%PDF-`, the last `startxref` and `%%EOF` at the file's end, reads the cross-reference it names (a classic table and the older one its trailer's `/Prev` names, or an XRef stream inflated by its witness and read as rows), holds the trailer to the profile, and writes every active object's location and the trailer's `/Root` into the state.
- `open` (`objects_open`): reads the object stream when the file has one, at the location the state names, reads the catalog at its, pushes the page tree's root, and fixes the glyph table (`assert_sorted`, `table_commit`, its counts).
- `visit` (`objects_visit`): up to `VISITS` object reads, each popped off the state's stack: page-tree nodes, the resource dictionaries they reference and the annotation arrays they reference. An inner node pushes its kids last first; a page's `/Contents` has to be one Flate stream the file frames, and the page is folded into `pages_acc` with its compressed commitment, absolute stream offset, compressed length, final content state and the table. A node's `/Resources` may be inline or a reference, including resources inherited from an ancestor. A reference schedules another authenticated dictionary read using the same authenticated file-block and active-xref checks. Its `/Font` map is still inline and is merged into the state's font list, one object per name; everything the node draws through is pushed onto the draw stack.
- `draws` (`objects_draws`): up to `DRAWS` of those objects, read and refused if they paint what no lane reads. The first slot alone may hold a form XObject: its stream is inflated by the leaf's `form` witness at the `STM_*` bounds and its own `/XObject` entries are stacked for later steps. See the rule below.
- `font` (`objects_font`): one table slot, in slot order, once the stack is empty: the font object the list names for the slot's name, its subtype and code width, its `/Encoding` (inline or a reference), its `/ToUnicode` inflated and read as a CMap, and `table::justify` over the slot's rows, which start where the previous slot's ended.

Every leaf publishes `Step { state_in, state_out, keys_commit }`. `objects_node` verifies two adjacent steps under any of the seven admitted keys (the six leaves' and its own), which it takes as a witness and whose commitment it requires both children to carry, and publishes their join. `objects` verifies the last two, holds `keys_commit` to `root/src/keys.nr` (written by `packages/mail-extension/scripts/objectsKeys.ts` from the compiled leaves and node), holds the first state to `STATE_START` and the last to a finished walk (`fold::close`: nothing pending, nothing undrawn, a page, every slot justified, every row claimed), and publishes `fonts_commit`, `pages_commit`, `file_commit`, and `file_len`. Order needs no index: `xref` needs the root unread and `open` needs it read, a visit needs the stack non-empty, a font step needs it empty and nothing refills it.

The pending stack reserves the two high bits of each `u32` object number for a resource-dictionary read (`PENDING_RESOURCE`) and an annotation-array read (`PENDING_ANNOTS`); page-tree, resource and annotation-array object numbers must therefore be below `2^30`. Resource references are pushed above the referencing node's children, so inherited fonts are read before those children, and an `/Annots` reference above that. A page-local reference may be read in the next leaf, but `font` and `fold::close` require the pending stack to be empty. Neither read can be omitted when closing a walk. The state additionally carries the 512-entry location map: a file offset, or `xref::IN_OBJSTM | stream << 16 | index` for an object-stream member. `VISITS = 1` keeps each visit proof within the browser budget; recursive nodes fold any additional steps into the same single objects root.

A leaf holds only the file blocks it reads. `lib/src/blocks.nr` makes the file a Merkle tree of 256-byte blocks, 1,024 of them; `file` builds the root from every byte, the state carries it, and every other read opens a run of consecutive blocks against it. The whole file as a ROM costs about 143,000 gates at 32 KiB and grows with the file; a run of blocks costs about 1,500 gates a block whatever the file's size.

`file_commit` and `file_len` hold the walk to the signed message. The bound base64 leaves absorb every decoded byte, including the padded final tail, into the same carried file sponge. The bound join flushes that chain and compares both commitment and length. The all-page join then verifies each compressed stream and its complete plaintext page chain through the six-value fold above. A substituted file/font table, omitted decoded tail, missing stream or reordered page therefore cannot close these joins.


What this lane pins from `pdf_text` is the glyph table: `fonts_commit` is `font::table_commit` over a `FontTable`, `justify` writes rows `font::decode` reads, and `assert_sorted` is what makes an absent code absent. `MAX_FONTS`, `MAX_GLYPH_ROWS`, the row layout and that commitment are therefore one statement shared with the page lane, and a change to any of them moves both lanes and both keys at once.

## What a page may not carry

A page's drawn text has to be in the content stream the page lane reads. Three things put text on a page that no lane reads: a form XObject invoked by `Do`, a tiling pattern's own content stream, and an annotation's appearance stream, which is painted over the page and is not in its content at all. `pdf_text`'s operator set has no `Do`, so any of them would be a total a reader sees and the proof does not.

What draws text is refused; what cannot is admitted. A tiling pattern carries a content stream of its own, and no read tells it from a shading pattern that carries none, so `visit` refuses any `/Pattern` in inline or referenced resources. Every `/XObject` entry and every annotation is pushed onto the state's draw stack instead, the annotations by the visit that reads the array (the page's own when `/Annots` is inline, a later one when it is a reference), and a `draws` step reads each one: an annotation may carry no `/AP`, an image costs its dictionary read, and a form XObject is read in the step's first slot. A form's stream is framed by its dictionary, inflated by the leaf's witness at the object-stream bounds (`STM_C` compressed, `STM_P` inflated), and refused if any byte of the inflated content is `'` or `"` or begins `BT`, `Tj` or `TJ`, inside a string or inline image data as well: the rule over-refuses and never over-admits. The form's whole object, header to `endstream`, lies in the step's three-block object region, so its compressed stream is bounded by what 768 bytes hold after the dictionary, well under `STM_C`. Its `/Resources` must be inline, name no pattern and name its `/XObject` map inline; every entry of that map is pushed onto the draw stack, so an image the form wraps costs one more read and a form drawn inside a form is held to this same rule in a later step. A form outside the first slot refuses, so the planner starts a batch at every form. `fold::close` refuses a walk with an entry no step read, so a page cannot hide one by leaving it on the stack.

Across the corpus, counting the ancestors a page inherits resources from, every index names at least one `/XObject`: indexes 2 and 3 name form XObjects (one and two), the rest name images alone. Each corpus form is a 19-byte stream inflating to 11 bytes, one `Do` of an image its own `/XObject` map names, under a 250-byte dictionary of about 62 tokens, which is what sets `FORM_W` and `FORM_T`. None names a pattern. Indexes 0, 2, 4 and 5 carry annotations — two, one, eight and eight — and not one has an appearance stream. So the rule admits all of 0 to 5 at the objects lane, where refusing every `/XObject` and every `/Annots` outright would have refused all six and refusing every form refused 2 and 3. Refusing all three by key alone cost 13,357 gates in `visit` and 3,352 in `open`, all of it the extra keys in every dictionary scan. Reading them instead costs 59,819 more in `visit`, which captures both lists and stacks their entries, and a `draws` leaf at 658,383 gates per four objects before the form slot.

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

`xref::read_table` and `xref::read_stream` read the cross-reference once, in the `xref` leaf. A table's framing, fixed-width entries, generations, subsections and immediate trailer are checked; a stream's `/W`, `/Index` and predictor are read from its dictionary and its rows decoded from the inflate witness. A newer section's row wins over an older one's, and one section naming an object twice is refused. Each step's committed state carries all 512 entries, with zero for free or unlisted objects. Dictionary and stream reads use one indexed equality through `xref::assert_object`, and a member read one through `xref::assert_member` against the pair index `steps::pair_index` counts; no per-read scan is necessary. A witnessed old or embedded header cannot substitute for the active definition. The browser planner reads objects where the same entries put them, so its parser never silently chooses a newer-looking decoy.

## What a dictionary costs

The dictionary's recorded-key occurrence commitment uses radix 256. The constrained token walk enforces `T < 256`, so no key count can carry into the next digit. `KEY_COUNT <= 31` bounds the entire sum below `2^248`, which is below the BN254 scalar modulus. Equality with a sum containing only zero-or-one digits therefore forbids both duplicate recorded keys and invented absent keys. The earlier radix-eight sum was unsound: nine occurrences of key `k` could impersonate one occurrence each of `k` and `k + 1` in a malicious hint. `dict::duplicate_key_carry_cannot_invent_pages` exercises that forged hint directly against the constrained walk; honest hint generation alone would have missed the issue.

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

In `lib/src/steps.nr` unless named otherwise. The profile is what indexes 1 to 5 need; index 0 is past it on its fonts (13 Type 3 fonts, 947 to 2,250 bytes each); its 11,959-byte content stream fits the page-stream window.

| global | value | corpus | why |
| --- | --- | --- | --- |
| `FILE_MAX` | 163,840 (640 blocks) | 148,370 | bytes `open` hashes; `blocks::BLOCKS_MAX` is 1,024 |
| `VISITS` | 1 | historical maximum 4 nodes (index 2) | page-tree nodes and resource dictionaries one `visit` leaf reads; more reads is more leaves |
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
| `DRAW_W / T` | 256 / 64 | | an image or annotation dictionary, draw slots 1 to 3 |
| `FORM_W / T` | 384 / 96 | 251 B, 62 tokens (index 3) | draw slot 0, the one that may hold a form XObject; the form's stream inflates at `STM_*` |
| `STM_DICT_W / T` | 128 / 32 | | the object stream's dictionary |
| `dict::ARR_MAX` | 4 | 2 | `/Kids`; four pages is the escrow's `MAX_PAGE_ROOTS` |
| `dict::FONTMAP_MAX` | 16 | 2, except index 0's 13 | fonts one `/Font` map names; `FONTS_MAX` bounds the walk's list |
| `dict::DIFF_MAX` | 8 | 249 (index 0) | |
| `cmap::RANGES_MAX` | 128 | 71 | |
| `table::ROWS_PER_FONT_MAX` | 128 | 71 codes, fewer rows | codes one font maps; `pdf_text::font::MAX_GLYPH_ROWS` is 512 over all fonts |

## The table's layout

`pdf_text::font` reads rows as ranges: a row covers `key ..= key + span` and a code whose destination is its own WinAnsi projection needs no row. `table::derive_rows` writes that layout canonically, and the page lane's table builder writes the same, so the two `fonts_commit`s agree: mapped codes in ascending order, identity codes dropped, a maximal run of consecutive codes drawing consecutive single bytes (staying under 256) or drawing nothing merged into one row, every other code its own row with `span` 0, `adv` always `DEFAULT_ADV`, `has_out` always true. Font slots are in the page lane's order, sorted by packed name; a `font` leaf finds its slot's object by name in the state's list, so the walk's order does not matter. `table::justify` asks only that a table is faithful to the file, so a table both lanes hold and both prove is one statement whatever its layout.

## Cost

Measured with `bb gates` at nargo 1.0.0-beta.25 / bb 5.2.0-nightly.20260807, against the browser wall at 1,800,718.

| circuit | gates |
| --- | --- |
| `objects_file`, 640 blocks hashed and absorbed | 1,006,061 |
| `objects_xref`, two 512-row tables or an XRef stream | 1,394,717 |
| `objects_open` | 891,907 |
| `objects_visit`, one page-tree node, resource dictionary or annotation array, its page's stream committed at `PAGE_STREAM_WINDOW` | 750,642 |
| `objects_draws`, four objects, the first slot a form inflated at `STM_*` | 1,444,001 |
| `objects_font` | 1,386,178 |
| `objects_node`, two children | 1,432,410 |
| `objects`, the root, two children | 1,448,284 |
| `blocks::file_root` alone, 640 blocks | 496,785 |

The `xref` leaf is the cross-reference's whole cost: two 42-block regions, two 512-row table reads, the 320-byte trailer scan, the XRef-stream inflate at `XS_*` and the row decode under its predictor. Its state carries 512 entries, which is what moved every other leaf's commitments. A row is read raw once the table is known to lie inside the live bytes, the predictor keeps the row above in an eight-slot ring, and every entry write is one in-place memory write: read back out of the output array, or written through a reference, the same loops cost twenty times as much.

Committing a page's stream at `PAGE_STREAM_WINDOW` (12,288 bytes, 49 blocks) instead of 4,096 (17 blocks) costs `visit` 189,393 gates, 561,249 to 750,642: 32 more block openings and a window three times as wide to read, pack and hash. The leaf compiles in 44 minutes with the pinned compiler at 1.1 GB peak resident memory, four times the 17-block build; the widened read loop is what the SSA passes spend it on. The form slot costs `draws` 699,799 gates over the 744,202 it measured with four plain reads: the `STM_*` inflate, the byte scan over `STM_P` inflated bytes, the stream framing and the wider first window. The leaf compiles in 4 minutes 15 seconds with the pinned compiler at 1.7 GB peak resident memory, with the same four `dict::scan` Brillig diagnostics. The root's gates do not move; only its admitted keys do.

The indirect-resource update was measured with bb 5.2.0: `open` adds 3 gates for the reserved object-number bit and `visit` adds 1,359 gates. Widening `dict::FONTMAP_MAX` from 4 to 16 and reading a referenced `/Annots` array as a visit cost 69 gates in `xref`, 138 in `open`, 7,199 in `visit`, 276 in `draws` and 207 in `font`: a font-map slot is a dynamic read per dictionary token, and `merge_fonts` compares each of the sixteen against the state's list. `nargo compile --force` exits successfully but still emits the pre-existing `dict::scan` Brillig constraint-analysis diagnostics; the execution, adversarial-witness and recursive-proof tests below are additional checks, not a resolution of those diagnostics.

The file step is linear in `F`: a block hash and a node hash per 256-byte block, and a permutation per 31-byte pack. It measures 13,640 / 21,248 / 36,628 / 67,439 / 129,087 / 252,600 / 499,538 gates at bounds 1,280 / 2,560 / 5,120 / 10,240 / 20,480 / 40,960 / 81,920, which is `5,818 + 6.0235 F`; at `FILE_MAX` that fit gives 992,708 against the 993,578 it measures, 807,140 under the wall.

That row was a fit rather than a reading until the sponge stopped rolling. `invoice_leaf_lib::absorb` carries a roll of the pack starting at every byte, which is what a leaf whose carry is a witness needs; absorbing a whole file carries nothing in, so every pack starts at a multiple of `PACK_BYTES` and one roll entry in thirty-one is read. Building the other thirty cost an array as wide as the file and a loop as long, which the compiler rewrites per byte: compilation went as `F^2.07` and projected about four hours at `FILE_MAX`, and two attempts were stopped by the host's memory watchdog before they finished. `file_absorb_aligned` builds the aligned packs instead. The same bounds now compile in 2 / 2 / 2 / 4 / 5 / 9 / 20 seconds and `FILE_MAX` in 46 s, and the circuit is cheaper besides: rolled measured `6,634 + 8.9044 F`, or 1,465,533 fitted at `FILE_MAX`.

A document proves as `file`, `open`, one `visit` per page-tree node or referenced resource dictionary, one `draws` per four objects its pages draw through and one `font` per table slot, joined pairwise by nodes until two remain for the root. `document.nr` is kept in `bin/` as a historical monolithic reader; it has the old object-location and page-fold interface and is not an admitted settlement circuit; at the corpus profile it does not compile in two hours.

## Tests

`nargo test` in `lib/`: the token tiling and the three lies it refuses (a name split in two, a token hidden between tokens, a string ended early); the dictionary walk on the corpus's own shapes; the glyph list (names that carry money, a subset name provably absent, `uniXXXX`); the CMap walk; whole documents built by `tests/fixture.nr` from parts; and `tests/fold.nr`: the block hash, the file root, a state's commitment and a page's fold pinned to the values `packages/mail-extension/test/objects/plan.test.ts` pins, a block the root does not hold, and the chain's and the close's refusals.

In `packages/mail-extension`: `test/objects/plan.test.ts` holds every bound the TypeScript mirror uses to the Noir source and plans the demo PDF; `test/objects/walk.node.test.ts` executes every leaf over the demo PDF and holds each published state to the mirror's; `test/objects/prove.node.test.ts` proves the demo through the whole pipeline and runs the escrow's `join_attachment` over the lanes' public inputs through `invoiceTree/attachment_join`. `test/objects/resources.node.test.ts` executes direct and inherited resource references, checks a reference carried across leaves, refuses substituted objects, altered file blocks and patterns, and proves/verifies the complete objects walk with a resource reference through its recursive root with UltraHonk. `test/objects/corpus.ts` plans the local corpus by index.

`test/objects/xref.node.test.ts` executes the compiled `open` circuit against the two-page synthetic fixture and rejects nonzero active generations and inconsistent trailer size even when every Merkle witness authenticates the altered file. `lib/src/tests/xref.nr` covers authoritative-offset substitution, free entries, generations and truncated tables. Synthetic fixtures contain no supplier invoices or private financial data.

`test/witness.ts` writes `bin/Prover.toml` (gitignored) for one local PDF so `nargo execute` runs the whole-document reference over it. `test/glyphlist.ts` regenerates `lib/src/glyphlist.nr`.
