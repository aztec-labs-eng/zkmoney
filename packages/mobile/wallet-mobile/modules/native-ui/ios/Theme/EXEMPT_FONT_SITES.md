# EXEMPT_FONT_SITES

`.font(.system(...))` call sites that are intentionally exempt from the typography
migration. Each entry is one line, format:

```
- packages/mobile/wallet-mobile/modules/native-ui/ios/path/to/File.swift:LINE — reason
```

Recognised reasons:

- **computed size** — `.system(size: variable)`; can't map to a fixed-size vocabulary token.
- **monospaced digits** — `.system(..., design: .monospaced)`; tabular numeric alignment in amount displays.
- **rounded design** — `.system(..., design: .rounded)`; specific shape for branding.
- **single-use one-off** — pattern occurs in <3 sites total; vocabulary token doesn't earn its keep.

The drift script (`scripts/check-theme-drift.sh`) treats any line in this file matching
`<path>:<line>` as exempt. Other content (headings, prose) is ignored.

See the typography refactor plan (Unit 5) for the long-tail policy.

## Exemptions

<!-- Append entries below as Phase 3 batches discover them. -->
