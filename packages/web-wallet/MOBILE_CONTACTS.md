# Mobile Contacts and Share

ULT-783 uses the existing contact directory, registry lookup and fresh verification before saving. The shared search shows local matches, lookup progress, an explicit Add action for an unsaved result, and a not-found state. Add remains busy through fresh verification. Verification errors stay next to the result for retry, and editing or dismissing a search invalidates its pending navigation and verification.

## Activity recency

`recentContacts` in front-core selects up to three saved contacts by their latest recorded interaction. It uses transfer timestamps, contact-request creation times and bridge start times. It matches L2 addresses or normalized tags, and matches L1 addresses with their wallet provider. It excludes unknown contacts, cancelled requests, locally cancelled transfers without a transaction hash and unfunded SIPA deposits. A directory without activity has no Recent section. Completion and polling times do not move a contact forward.

## Share and QR

Share keeps a full newly minted connect link in the generated QR, Web Share and both copy controls. An optional `onScan` callback renders the scan entry; without it the entry is hidden. The parent owns switching between Share and Scan and mounts a new Share session on return. Mint errors expose Retry.

Phone Share is centered with 24px outside each safe-area edge, 24px inner padding and an internal height limit. The Figma reference at node `10212:62707` has a 402×678 app body; its surrounding browser strips are excluded from comparison. Desktop Share geometry and QR styling remain unchanged.

The existing white overlay on the QR gradient prevents jsQR 1.4.0 from reading the test corpus. At widths up to 640px, Share removes that overlay while retaining the gradient and generated white modules. The phone correction decoded all nine tagged, tagless and long-packet cases at 390×844, 402×879 and 390×667. The initial foundation CSS decoded none of those nine cases. The three 1280×832 desktop QR images are byte-for-byte identical before and after this change; both versions fail this decoder corpus. That desktop limitation is pre-existing and is not presented as a successful decode check.

`test/gradientQrCard.test.tsx` mints real connect packets, renders the production QR component with the actual stylesheet in Chromium, and decodes unprocessed screenshot pixels with jsQR. It compares the decoded string with the full payload and parses it with the shared connect codec. Tests use public deterministic fixture keys and write PNGs and a JSON report outside the repository. This validates the rendered codec path, separate from scanner mocks and physical-camera testing.

```sh
PLAYWRIGHT_BROWSERS_PATH=/path/to/ms-playwright QR_EVIDENCE_DIR=/tmp/contact-qr pnpm test test/gradientQrCard.test.tsx
```

For a baseline measurement, set `QR_BASELINE_CSS` to the stylesheet extracted from the initial commit. Baseline mode records decoder outcomes without requiring the unfixed phone screenshots to decode. Preserve its report and images next to the fixed corpus. Physical-device camera readability remains a separate check.

## Demo fixtures

The repository capture plans use local data and block external services. Run them from `packages/web-wallet` with `pnpm ui:capture --plan scripts/ui-capture/plans/<name>.json --preset all --port 5783 --browser-cache /path/to/ms-playwright`.

| Plan | Data and states |
| --- | --- |
| `contacts-empty` | Fresh wallet without contacts |
| `contacts` | 26 contacts, long L1 and L2 labels, recorded activity and scrolling |
| `contact-search` | Local, lookup, resolved, not found, fresh verification busy/error/retry and save |
| `share-tag` | Real connect mint pending, ready and copy feedback |
| `share-tag-retry` | Recoverable mint failure and retry |
| `share-tag-long` | Real long-origin, maximum-tag-length connect packet |

Capture reports establish local rendering and navigation. Physical iOS Safari and Android Chrome keyboard/toolbars, device QR readability and design review remain external acceptance checks.
