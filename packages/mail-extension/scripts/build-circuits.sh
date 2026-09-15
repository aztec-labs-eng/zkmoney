#!/usr/bin/env sh
# Compile every circuit the extension proves and pack each beside its sources, so a checkout without
# a matching nargo builds from the bytes a recompile would produce. `circuitSource.ts` reads the same
# paths; `test/circuitArchive.test.ts` is what notices an archive this did not refresh.
set -eu

HERE="$(cd "$(dirname "$0")/.." && pwd)"
CIRCUITS="$(cd "$HERE/../contracts/circuits" && pwd)"
NARGO_BIN="${NARGO_BIN:-nargo}"

# root:crate:compiled:archived, under $CIRCUITS. `--force`, because nargo skips a recompile whose
# program hash is unchanged and leaves the artifact carrying the sources it was last compiled from.
pack() {
  root="${1%%:*}"; rest="${1#*:}"
  crate="${rest%%:*}"; rest="${rest#*:}"
  compiled="${rest%%:*}"; archived="${rest#*:}"
  (cd "$CIRCUITS/$root/$crate" && "$NARGO_BIN" compile --force)
  mkdir -p "$CIRCUITS/$root/artifacts"
  gzip -9 -c "$CIRCUITS/$root/$crate/target/$compiled.json" > "$CIRCUITS/$root/artifacts/$archived.json.gz"
  echo "packed $root/artifacts/$archived.json.gz"
}

for entry in \
  invoiceTree:leaf:invoice_leaf:invoice_leaf \
  invoiceTree:leaf_final:invoice_leaf_final:invoice_leaf_final \
  invoiceTree:leaf_b64:invoice_leaf_b64:invoice_leaf_b64 \
  invoiceTree:leaf_b64_bound:invoice_leaf_b64_bound:invoice_leaf_b64_bound \
  invoiceTree:leaf_bound:invoice_leaf_bound:invoice_leaf_bound \
  invoiceTree:leaf_final_bound:invoice_leaf_final_bound:invoice_leaf_final_bound \
  invoiceTree:leaf_b64_bound_v2:invoice_leaf_b64_bound_v2:invoice_leaf_b64_bound_v2 \
  invoiceTree:body_node:invoice_body_node:invoice_body_node \
  inflate:bin:inflate_bin:inflate \
  pdfText:page_figures:pdf_text_page_figures:page_figures \
  invoiceTree:page_node:page_node:page_node \
  pdfText:objects/file:objects_file:objects_file \
  pdfText:objects/xref:objects_xref:objects_xref \
  pdfText:objects/open:objects_open:objects_open \
  pdfText:objects/visit:objects_visit:objects_visit \
  pdfText:objects/draws:objects_draws:objects_draws \
  pdfText:objects/font:objects_font:objects_font \
  pdfText:objects/node:objects_node:objects_node \
  payoutAttest:.:payoutAttest:payoutAttest
do
  pack "$entry"
done

# The objects root pins the seven step keys, so it compiles after they are written.
(cd "$HERE" && pnpm exec tsx scripts/objectsKeys.ts)
pack pdfText:objects/root:objects:objects
