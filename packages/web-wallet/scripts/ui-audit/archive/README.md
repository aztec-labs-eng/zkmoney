# Historical audit inputs

This directory contains the web-only before/Figma/after report configuration and the sealed 18c3 screenshot inventory. These are historical records. Do not edit them when current flows, tests or routes change.

`index.json` records the last maintained specification and reconciliation files, their hashes and the Git commit containing their exact bytes. Recover an input without rebuilding it from current flows:

```sh
git show 7be2c36a4edc329d1953b4573b0e444f817c2c04:packages/web-wallet/scripts/ui-audit/final-spec.json > /tmp/original-final-spec.json
```

The completed 18c3 and b08 portable reports already include their frozen manifests, source identities, receipts, full aggregates, media and inspection records. This maintenance refactor does not rewrite or replace those bundles. Historical test hashes remain meaningful for their original source; current test hashes are generated during a new freeze.

`../report-epochs.mjs` still accepts an explicit report configuration, original-schema aggregates and a reference-image root. Use `design-fidelity-v1/report.json` here for the archived eight-correction report. It keeps historical and current epochs separate and does not infer acceptance from report links. Updating current flow definitions must not silently change what the archived before/after comparison means.
