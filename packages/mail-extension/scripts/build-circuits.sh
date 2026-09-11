#!/usr/bin/env sh
# Compile every circuit the extension proves and pack each beside its sources, so a checkout without
# a matching nargo builds from the bytes a recompile would produce. `circuitSource.ts` reads the same
# paths; `test/circuitArchive.test.ts` is what notices an archive this did not refresh.
set -eu

CIRCUITS="$(cd "$(dirname "$0")/../../contracts/circuits" && pwd)"

# root:crate:compiled:archived, under $CIRCUITS. `--force`, because nargo skips a recompile whose
# program hash is unchanged and leaves the artifact carrying the sources it was last compiled from.
for entry in \
  invoiceTree:leaf:invoice_leaf:invoice_leaf \
  invoiceTree:leaf_final:invoice_leaf_final:invoice_leaf_final \
  invoiceTree:leaf_b64:invoice_leaf_b64:invoice_leaf_b64 \
  inflate:bin:inflate_bin:inflate \
  pdfText:page_figures:pdf_text_page_figures:page_figures \
  invoiceTree:page_node:page_node:page_node \
  payoutAttest:.:payoutAttest:payoutAttest
do
  root="${entry%%:*}"; rest="${entry#*:}"
  crate="${rest%%:*}"; rest="${rest#*:}"
  compiled="${rest%%:*}"; archived="${rest#*:}"
  (cd "$CIRCUITS/$root/$crate" && nargo compile --force)
  mkdir -p "$CIRCUITS/$root/artifacts"
  gzip -9 -c "$CIRCUITS/$root/$crate/target/$compiled.json" > "$CIRCUITS/$root/artifacts/$archived.json.gz"
  echo "packed $root/artifacts/$archived.json.gz"
done
