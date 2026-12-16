# Scanner surface

`ScannerModal` is a phone surface. Its parent must mount it only for an unlocked, registered wallet
on a phone layout, and must exclude the desktop launcher while its camera policy denies access.
Unmount it when any guard stops holding.

The parent supplies `resolvePayload` using the shared `scanPayload` adapter and the current
identity. Camera frames and the manual form use the same resolver and one successful handoff per
mount. `onDestination` receives the existing route and optional navigation state; the parent closes
the overlay and performs navigation after capture has stopped. Close remains available if that
unmount is delayed; the parent should preserve destination focus when handling this late close. An
invalid payload leaves the camera stopped until the user chooses Try camera again. The video stays
mounted below every loading, error and paste state so retry can start a new session.

`onClose` and optional `onShare` run after synchronous camera cleanup and disposal of pending
handoffs. Omit `onShare` to hide that action. The parent owns the underlying route, the overlay, and
viable destination or opener focus.

The surface consumes the shared `Modal` public props: `variant="bare"`, `className`, `label` and
`onClose`. Its CSS module scopes the card as the overlay's direct `.ww-modal` child, with the
scanner child owning safe-area padding and scrolling. The native dialog retains that direct-child
structure. After transient controls disappear, focus may recover to the scanner card or Close; Tab
from the card must reach Close and stay contained. Destination focus takes priority over an old
opener. `useScanShare` owns the opening and its opener, and Close dismisses it.
`ScanNavigationProvider` remains mounted above the shell so `/link` and `/request` can receive focus
after replacing the shell.

The handoff's tests are `wallet-features/test/scan/scanHandoff.test.ts`. The explicit
`pnpm test:ui-capture` browser suite includes the isolated surface proof. To run only that proof,
use
`PLAYWRIGHT_BROWSERS_PATH=/path/to/browser-cache pnpm exec node --test scripts/ui-capture/test/scanner-surface.test.mjs`.
It uses the real camera hook, bundled worker and controlled canvas streams, with fixture payload
resolution and a fixture Share endpoint. Its screenshots and report are written to a fresh
`/tmp/ult-785-isolated-surface-*` directory. Reduced CSS viewport height checks scrolling; physical
keyboard, toolbar, camera and deployed policy remain separate acceptance gates. See the
[integrated scanner plans](../../../scripts/ui-capture/plans/scan/README.md) for real App
transitions and production worker verification.

Phone Contacts exposes one `Scan QR code` button after `Search @tag`; it has no header Share button.
Close returns to the invoking Scan control, while a successful unsaved-tag handoff focuses Search.
Show my QR code closes the scanner and opens Receive. The scanner uses the supplied web QR and
flashlight assets. Close uses the web menu x asset; the Scan reference contains a text symbol rather
than an exported SVG, so this is not an exact Scan-symbol export. Viewfinder and manual-form layout
are unchanged.
