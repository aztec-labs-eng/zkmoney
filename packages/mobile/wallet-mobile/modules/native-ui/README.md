# NativeUIKit: the zk.money SwiftUI design system

The production SwiftUI UI for the wallet app, packaged three ways from **one set of
source files** under `ios/`:

| Consumer | Mechanism | What it compiles |
| --- | --- | --- |
| Production app | `ios/NativeUI.podspec` (Expo autolinked CocoaPod `NativeUI`) | `ios/**/*.swift` including `Bridge/` |
| **NativeUIKit** (this package) | `Package.swift` at this directory, target path `ios/` | `Components/ Models/ Screens/ Shapes/ Theme/` (no `Bridge/`) |
| PreviewApp | folder references into `ios/` (`PreviewApp/generate.rb`) | same five folders, compiled per-target |

There are no replicas: the StorybookKit catalogue, Xcode previews, and the shipping
app all render the identical component implementations. `Bridge/` is the Expo module
layer (imports `ExpoModulesCore`) and is deliberately outside the package.

## Installing / importing

Local SPM dependency (an Xcode target or another package):

```swift
.package(path: "packages/mobile/wallet-mobile/modules/native-ui") // product: NativeUIKit
```

```swift
import NativeUIKit
FontLoader.register() // once at startup: registers Sen + Inter from the package bundle
```

Resources (asset catalog, Sen/Inter variable TTFs, Lottie JSON) ship in the package
bundle; `NativeUIBundle.bundle` resolves to `Bundle.module` under SPM and to the
pod's `NativeUI.bundle` in production, so components never care which packaging
they're in. The package pins `lottie-ios >= 4.5`, the same engine as the pod, so
Lottie-backed views render identically (PreviewApp instead relies on the
`#if canImport(Lottie)` fallback).

Deployment floor is **iOS 15.1**, matching the app. Swift access levels are as
production wrote them: most components are `internal` because the app consumes them
inside one module. The published Swift API today is the foundations
(`FontLoader`; use previews and the catalogue for component discovery). Publishing
per-component `public` APIs (each needs an explicit public init) is deliberate
follow-up work per consumer, not a blanket rewrite.

## Architectural boundaries

- **Foundations**: `Theme/` (`AppTheme` colors and gradients, `Font.appXxx` Dynamic
  Type tokens, `FontLoader`, `ScaleButtonStyle`, `GradientText`, `IconCircle`,
  glass row cards) and `Shapes/IconShapes.swift` (51 hand-traced `Shape` glyphs).
- **Primitives / components**: `Components/` (buttons, avatars, rows, pills,
  nav bars, tab bar, sheets, backgrounds, effects). Reusable across screens;
  presentation-only (values, bindings, callbacks; no stores, no fetching).
- **Screens**: `Screens/<Section>/` ContentView plus colocated ViewModel
  (`ObservableObject`, SwiftUI/Combine only; the one exception is
  `QRScannerViewModel`, which owns an `AVFoundation` capture session).
- **Feature/app infrastructure**: `Bridge/` (Expo modules; excluded here) and the
  RN layer above it.

## Running the StorybookKit catalogue

```sh
cd StorybookApp
ruby generate.rb        # regenerates StorybookApp.xcodeproj (idempotent)
open StorybookApp.xcodeproj
```

Run the `StorybookApp` scheme on any iOS 17+ simulator. First build: Xcode prompts
to trust swift-storybook's macro ("Trust & Enable"); from the CLI pass
`-skipMacroValidation`. The root view is `StorybookKit.Storybook()`, which gathers
every `#Preview` in the linked NativeUIKit library at runtime (230 previews across
100 files, all named). The catalogue target links with `-all_load` because
NativeUIKit is a static library and the linker would otherwise dead-strip the
preview registrations; this flag is catalogue-only. StorybookKit is pinned to
`2.9.1` (`3.0.0` needs swift-tools 6.3, newer than Xcode 26.0's Swift 6.2) and the
catalogue's 17.0 floor matches PreviewApp (the `Storybook` view is iOS 17+); the
package itself stays at 15.1.

An on-simulator smoke test (`StorybookAppUITests`) asserts the catalogue discovers
the NativeUIKit previews and opens a component page:

```sh
xcodebuild -project StorybookApp.xcodeproj -scheme StorybookApp \
  -destination 'platform=iOS Simulator,name=iPhone 17 Pro' -skipMacroValidation test
```

Package tests (foundations: bundle resolution, font registration, token values):

```sh
xcodebuild -scheme NativeUIKit -destination 'platform=iOS Simulator,name=iPhone 17 Pro' test
```

## Web design-system reconciliation (`packages/design-system`)

The web DS (`@obsidion/web-ds`, classic Storybook) is a hand-maintained React
re-creation of this SwiftUI code; SwiftUI is canonical. Sync to claude.ai/design is
governed by `.design-sync/`; token drift is governed by `scripts/check-theme-drift.sh`.

**Color tokens map 1:1 by value** (`AppTheme` hex to web CSS custom properties):
`background`/`--surface-canvas` `#181818` · `sheetSurface`/`--surface-sheet` `#212121` ·
`surfaceDark`/`--surface-dark` `#070707` · `cardSurface`/`--surface-card` (white 5%) ·
`searchBarBackground`/`--surface-faint` (3%) · `tabBarActiveBackground`/`--surface-strong` (20%) ·
`pinkSurface`/`--surface-pink` · `progressTrackBackground`/`--surface-track` `#0F100F` ·
`primaryText`/`--text-primary` `#FDFDFD` · `secondaryText`/`--text-secondary` `#BFC2D7` ·
`inactiveTabText`/`--text-tab-inactive` `#C7CDEA` · `accentGold/Green/Pink/Amber/BlueGrey`/`--accent-*` ·
`cardGradientStart/End`/`--purple-500` and `--blue-500` · `divider`/`--border-hairline` (white 8%) ·
`purpleCyanGradient`/`--gradient-brand` · `backgroundGradient`/`--gradient-bg`.
(No native counterpart for `--gradient-title`: native titles render solid white.)

**Typography**: `Font.appHero`...`appMicro` map to `.zkm-type-hero`...`-micro`
(same sizes/weights). **Documented discrepancy**: native body tokens (`appBody*`,
`appCaption*`, `appMicro`) use **Inter**; the web DS renders everything in **Sen**
(`--font-body` is Sen and the web package dropped its Inter TTF). Production
SwiftUI keeps Inter. Reconcile only when design decides; do not silently converge
either side.

**Structural differences (intentional, platform-appropriate):**
- Native has no spacing/radius constant tokens (inline values,
  `.cardContainer(cornerRadius:)`); the web `--space-*`/`--radius-*` scale is a
  web-side convenience. Extracting native spacing tokens is a candidate follow-up,
  not forced parity.
- Web `Numpad` was removed from the web DS; native `NumpadView` remains production
  (Wallets amount entry) and stays in the package.
- Web `Toast` has no native counterpart (toasts are handled in the RN layer).
- Native-only, sensibly so: Lottie animations, `PullToRefreshAnchor`, QR scanning,
  scroll/keyboard compat modifiers.
- Several components are web-active but currently unreferenced by native screens
  (kept as design-language primitives, previews included): `AmountSourceCard`,
  `StoryRingAvatar`, `HomeQuickActionsRow`, `SearchResultRow`, `ConfirmationSheetShell`.
- Known internal duplication, documented for deliberate consolidation (no behavior
  change performed): three glass/blur mechanisms (`LiquidGlass*Modifier` is the
  intended path; `GlassEffectView` is dead; two screens use ad-hoc
  `UIVisualEffectView`), gradient text via both `GradientText` components and inline
  `foregroundStyle` gradients, and three overlapping amount-card layouts.

## Production app linkage (status and rationale)

The app consumes these sources through the autolinked `NativeUI` pod: the same
files, not a copy. Converting the app to link the SPM product instead would require
publishing every type consumed by `Bridge/`, adding SPM to an Expo/CocoaPods-managed
project with zero prior SPM adoption, and re-plumbing the pod resource bundle. That
is real regression risk for zero rendering difference, so the conversion is
intentionally deferred; the package boundary (this directory) is already the single
source of truth.
