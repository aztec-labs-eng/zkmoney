## PrimaryGradientButton
- purpose: Full-width capsule primary CTA for onboarding/account-creation/high-emphasis flows, with gradient or dark style and optional trailing icon.
- anatomy: `Button` > `ZStack` [ `HStack(spacing: 4)` [ title Text, optional trailing icon (asset Image 24x24 template-tinted, else SF Symbol) ] , conditional centered `ProgressView` ] > background layer > Capsule stroke overlay > `clipShape(Capsule())`. Label HStack is centered; `.frame(maxWidth: .infinity)`.
- metrics: height 56 fixed; label-to-icon spacing 4; trailing asset glyph 24x24; capsule border lineWidth 1 (dark style only); no explicit horizontal padding inside (content centered); default width = full available (caller may constrain).
- colors: gradient style enabled = purpleCyanGradient (#A000FF→#0099FF leading→trailing); gradient style disabled = ZStack of solid #1A1A1A base + purpleCyanGradient at opacity 0.3 composited on top (fully opaque result); dark style fill = #1A1A1A with strokeBorder #2A2A2A @ 1pt; gradient style stroke = clear; label white, or white@50% when disabled; loading spinner tint white (CircularProgressViewStyle).
- typography: title = appSectionHead (Sen 18 semibold); SF-symbol trailing icon = appCardTitle (Sen 16 semibold) font sizing.
- props/variants: `title: String`, `style: Style = .gradient` (enum: `.gradient`, `.dark`), `trailingIcon: String?` (SF Symbol), `trailingAsset: String?` (bundle template image, takes precedence over trailingIcon), `isLoading: Bool = false`, `isDisabled: Bool = false`, `action`.
- states: pressed = ScaleButtonStyle (scale 0.9, opacity 0.7, spring response 0.3 / damping 0.6 — animation-only); loading = label HStack opacity 0, white spinner shown, button disabled; disabled = opaque dimmed gradient (see colors) + label white@50% + button disabled. `.disabled(isLoading || isDisabled)`.
- icons: caller-supplied SF Symbol (e.g. "arrow.right" in preview) or catalog asset; none hardcoded.
- notes: disabled gradient deliberately opaque (composited over #1A1A1A) so scrolled content doesn't show through on transparent bottom bars; asset icon uses `.renderingMode(.template)` + `scaledToFit`.

## DestructiveActionButton
- purpose: Full-width destructive action row (pink text + trailing icon on translucent pink surface) at the bottom of detail sheets.
- anatomy: `Button` > `HStack` [ title Text, `Spacer()`, SF Symbol Image ] > `.padding(16)` > background RoundedRectangle.
- metrics: padding 16 all sides; corner radius 12; height intrinsic (16 + line height + 16); full width via Spacer.
- colors: text + icon = accentPink (#FE708B); background fill = pinkSurface (#E6657E @ 10%).
- typography: title = appCardTitle (Sen 16 semibold); icon = appBodyMedium (Inter 14 medium) font sizing.
- props/variants: `title: String`, `icon: String = "trash.fill"`, `identifier: String?` (optional accessibilityIdentifier), `action`.
- states: pressed = ScaleButtonStyle (scale 0.9, opacity 0.7, spring 0.3/0.6 — animation-only). No disabled/selected variants.
- icons: default "trash.fill"; preview also uses "xmark.circle.fill". No custom shapes.
- notes: none — flat fill, no stroke/shadow/material.

## GlassCircleButton
- purpose: 40x40 glass-circle icon button used in nav bars and trailing icon slots; also a non-tappable decorative variant.
- anatomy: Group [ if action: `Button` wrapping caller `content()` with `contentShape(Circle())`; else bare content ] > outer `.frame(40x40)` > `LiquidGlassCircleModifier`.
- metrics: fixed 40x40 (applied both to inner content frame and outer frame); shadow radius 5.5.
- colors: LiquidGlassCircleModifier fallbackColor = white @ 0.03; shadowColor = black @ 0.1.
- typography: none of its own; previews use `.system(size: 16, weight: .medium)` white glyphs.
- props/variants: `action: (() -> Void)? = nil` (nil = decorative, non-tappable), `accessibilityLabel: String? = nil`, `@ViewBuilder content`.
- states: tappable variant uses `.buttonStyle(.plain)` (no scale animation); decorative variant has no interaction.
- icons: none hardcoded; previews use "xmark", "person.fill".
- notes: depends on `LiquidGlassCircleModifier` (specced elsewhere) — glass circle chrome with shadow black@10% radius 5.5, flat white@3% fallback pre-iOS 26.

## GradientToggle
- purpose: Pill-shaped on/off toggle with gradient track when on.
- anatomy: `Button` > `ZStack(alignment: isOn ? .trailing : .leading)` [ track Capsule, knob Circle ]. Knob alignment flips with state.
- metrics: track 64x28 capsule; knob circle 24x24; knob horizontal padding 2 (so knob inset 2pt from track edge); total travel 64 − 24 − 2·2 = 36pt.
- colors: track on = purpleCyanGradient; track off = white @ 0.1; knob on = white; knob off = secondaryText (#BFC2D7).
- typography: none.
- props/variants: `@Binding isOn: Bool`.
- states: tap toggles binding; transition animated `easeInOut(duration: 0.18)` on isOn (animation-only); `.buttonStyle(.plain)` — no press scale.
- icons: none.
- notes: knob position implemented via ZStack alignment (leading/trailing), not offset.

## HomeQuickActions
- purpose: Row of home-screen quick-action buttons (icon tile + caption below).
- anatomy: `HomeQuickActionsRow` = `HStack(spacing: 24)` of Buttons; each Button = `VStack(spacing: 8)` [ tile ZStack (RoundedRectangle fill + strokeBorder overlay, icon centered), caption Text ]; tile and VStack both `.frame(maxWidth: .infinity)` so tiles share width equally.
- metrics: inter-button spacing 24; VStack spacing 8; tile corner radius 15.69; tile height 70.5; tile stroke lineWidth 1; icon frame 32x32; SF symbol variant font size 24 regular; shadow radius 22, x 0, y 0.
- colors: tile fill white @ 0.03; tile strokeBorder white @ 0.06; shadow black @ 0.05; caption = secondaryText (#BFC2D7); SF symbol icon white; asset icons rendered as-is (not template).
- typography: caption = appBodyMedium (Inter 14 medium).
- props/variants: `HomeQuickAction` model: `title: String`, `icon: Icon` enum (`.asset(String)` bundle image or `.systemSymbol(String)`), `action`; two convenience inits (`assetName:` / `systemIcon:`). Row takes `actions: [HomeQuickAction]`.
- states: pressed = ScaleButtonStyle (scale 0.9, opacity 0.7, spring 0.3/0.6 — animation-only). accessibilityIdentifier `home-quick-action-<lowercased title>`.
- icons: none hardcoded; preview uses "paperplane.fill", "qrcode", "arrow.down.circle.fill", "arrow.up.circle.fill".
- notes: unusual fractional values (15.69 radius, 70.5 height) come from Figma — match exactly; shadow is a soft ambient glow (0 offset).

## TopNavBar
- purpose: Centered-title top nav for tab screens (Activity, Notifications, contact detail), with leading/trailing view slots.
- anatomy: `ZStack` [ title() centered against full width, `HStack` [ leading(), Spacer, trailing() ] ]. Title is a slot: `TopNavBarTitle` (plain text) via String convenience init, or custom view (e.g. `TopNavBarStackedTitle` = `VStack(spacing: 0)` [ name Text, handle Text ]).
- metrics: horizontal padding 16; top padding 20; bottom padding 13; stacked title max width 220; stacked title VStack spacing 0; title tracking (letter-spacing) 0.3.
- colors: title white; stacked handle = secondaryText (#BFC2D7).
- typography: TopNavBarTitle and stacked name = appSectionHead (Sen 18 semibold) with tracking 0.3; stacked handle = appCaptionMedium (Inter 12 medium).
- props/variants: generic `title`/`leading`/`trailing` ViewBuilders; String-title convenience inits with leading-only, trailing-only, or both. `TopNavBarStackedTitle(name:handle:)` — name lineLimit 1 tail-truncated, handle lineLimit 1 middle-truncated. Helper `TopNavIconButton(systemName:accessibilityLabel:action:)` = GlassCircleButton containing SF Symbol at appCardTitle (Sen 16 semibold) sizing, white.
- states: none of its own; slot buttons carry their own press behavior.
- icons: none hardcoded; previews use "line.3.horizontal.decrease", "magnifyingglass", "chevron.left", "ellipsis".
- notes: title in ZStack so leading/trailing widths never push it off true center.

## ScreenNavBar
- purpose: Standard nav bar for full-screen/modal screens and tab roots: optional leading glass-circle back/close button + title (optional subtitle) + optional trailing slot.
- anatomy: `.center` alignment: `ZStack` [ `HStack(spacing: 0)` [ leadingButton, Spacer(minLength: 0), trailing() ], titleStack overlaid centered ], `.frame(minHeight: 40)`. `.leading` alignment: single `HStack(spacing: 12)` [ leadingButton, titleStack, Spacer(minLength: 0), trailing() ], `.frame(minHeight: 40)`. Whole bar `.padding(.vertical, 13)`. titleStack = `VStack(spacing: 2)` [ title, optional subtitle ], alignment follows titleAlignment.
- metrics: vertical padding 13; minHeight 40 (reserves leading-button slot height even when absent); leading-mode HStack spacing 12; title/subtitle spacing 2; title tracking 0.3; back arrow shape frame 13 x 11.25; leading button chrome = 40x40 GlassCircleButton.
- colors: title white; subtitle = secondaryText (#BFC2D7); back arrow fill white; xmark white.
- typography: title = appSectionHead (Sen 18 semibold); subtitle = appCaptionMedium (Inter 12 medium); close xmark = appBodySemibold (Inter 14 semibold) font sizing.
- props/variants: `title: String`, `subtitle: String? = nil`, `leadingIcon: LeadingIcon = .back` (enum `.back` | `.close`), `titleAlignment: TitleAlignment = .center` (enum `.center` | `.leading`), `onLeading: (() -> Void)?` (nil hides the leading button), trailing ViewBuilder; convenience init with `Trailing == EmptyView`. Accessibility label "Back"/"Close" per icon.
- states: leading button press behavior comes from GlassCircleButton (plain style, no scale).
- icons: `.close` = Image(systemName: "xmark"); `.back` = custom `BackArrowShape` (dependency, specced elsewhere) filled white at 13 x 11.25.
- notes: centered mode overlays title in ZStack so slot widths don't shift it; minHeight 40 keeps title vertical position constant with/without leading button.

## TabBarContentView
- purpose: Bottom pill tab bar with a single liquid-glass sliding indicator; tap to switch or drag the indicator to scrub between tabs.
- anatomy: `GeometryReader` content inside a fixed-height capsule chrome (`LiquidGlassCapsuleModifier`). Content = `ZStack(.topLeading)` with 3 layers: (0) sliding glass indicator capsule (wrapped in `GlassEffectContainer(spacing: 0)` on iOS 26); (1) `HStack(spacing: 16)` of tab buttons with `.padding(4)`, each button a `VStack(spacing: 2)` [ 24x24 icon frame, label Text ] at height 55, `.frame(maxWidth: .infinity)` (equal widths); (2) transparent Color.clear drag target sized to indicator, capsule contentShape, accessibilityHidden.
- metrics: barHeight 63; tabHeight 55; innerPadding 4 (indicator y-offset and HStack padding); interTabSpacing 16; icon slot 24x24; label/icon VStack spacing 2; drag scale 1.3 while dragging (1.0 if Reduce Motion); indicator width = full tab cell width (from measured frames; fallback = (availableWidth − 16·(n−1)) / n where availableWidth = width − 8); indicator corner = capsule; label minimumScaleFactor 0.75, lineLimit 1; chrome shadow radius 8. Custom icon frames: home 22 x 19.6, send 19 x 17, clock 20 x 20 (eoFill), up/down arrows 20 x 18, profile 16 x 21 (eoFill), receive arrow 15.55638 x 16.
- colors: bar chrome = LiquidGlassCapsuleModifier fallbackColor white @ 0.1, shadow black @ 0.1 radius 8; indicator iOS 26 = `.glassEffect(.regular.tint(white @ 0.3), in: .capsule)` forced light colorScheme; indicator pre-26 fallback = capsule `.ultraThinMaterial` + overlay capsule fill white @ 0.12 + strokeBorder white @ 0.2 lineWidth 1, forced light colorScheme; active label/icon = white; inactive = inactiveTabText (#C7CDEA).
- typography: label = scaledSen(12, weight: .medium) (Sen 12 medium, scales with Dynamic Type relative to .caption).
- props/variants: `viewModel: TabBarViewModel` (`activeTab: String`, `tabs: [TabConfig{name,label,icon}]`, `isHidden: Bool`), `onTabPress: ((String) -> Void)?`. Icon key routes to custom Shapes ("house.fill", "paperplane.fill", "clock.fill", "arrow.up.arrow.down", "person.crop.circle.fill"/"person.fill", "arrow.down"); unknown keys fall back to SF Symbol at appSectionHeadMedium (Sen 18 medium).
- states: tap = selectedIndex change + light impact haptic; indicator animates spring(response 0.35, damping 0.85) on activeTab change, interactiveSpring(0.18, 0.9) while dragging, spring(0.22, 0.78) on drag start/end; drag scales indicator to 1.3 (suppressed by Reduce Motion), release snaps to nearest tab + selection haptic; scaled indicator clamped inside bar inner bounds (innerPadding 4 each side); active tab announced `.isSelected` to VoiceOver. All indicator motion animation-only.
- icons: custom Shapes HomeIconShape, SendIconShape, HistoryClockIconShape (eoFill), PaymentsArrowsIconShape, ProfileSilhouetteIconShape (eoFill), ReceiveIconShape (dependencies, specced elsewhere); fallback Image(systemName: key).
- notes: depends on `LiquidGlassCapsuleModifier` and `GlassEffectContainer`; indicator width uses per-tab measured frames via PreferenceKey (CSS equivalent: indicator = width of tab cell, positioned at cell's x); pre-iOS-26 fallback uses `.ultraThinMaterial` blur — CSS analog is backdrop-blur + white 12% fill + 1px white 20% rim; Figma reference for active pill: 80x55, radius 999, bg white/0.2.

## TabBarShell
- purpose: Full-bleed positioning + hide/show wrapper around TabBarContentView with a dark halo gradient behind the pill.
- anatomy: `ZStack(alignment: .bottom)` filling its host frame: (a) bottom halo LinearGradient (top→bottom), horizontally padded, clipped to rounded rect, blurred, non-interactive; (b) TabBarContentView with same side/bottom padding, offset + fade when hidden.
- metrics: sidePadding 12 (each side; Figma 378pt pill on 402pt frame); bottomPadding 24; hideTranslation 120 (y-offset when hidden); halo clip corner radius 31.5 (= pill capsule radius, 63/2); halo blur radius 12; shell `.frame(maxWidth/maxHeight: .infinity)`.
- colors: halo gradient stops: clear @ 0, black @ 0.45 @ 0.84135, black @ 0.45 @ 1.0 (Figma: rgba(0,0,0,0)→rgba(0,0,0,0.9) at 84.135%).
- typography: none.
- props/variants: `viewModel: TabBarViewModel`, `onTabPress: ((String) -> Void)?`. Visibility driven by `viewModel.isHidden`.
- states: hidden = pill offset y +120, opacity 0, halo opacity 0, both animated spring(response 0.35, damping 0.85) (animation-only); hidden pill also gets `.allowsHitTesting(false)` so it stops stealing touches; empty shell area is non-interactive (pair with React `pointerEvents="box-none"`).
- icons: none.
- notes: halo is width-constrained to pill width + clipped to pill radius then blurred 12, so it reads as a localized glow, not a full-width band.

## NumpadView
- purpose: 4x3 amount-entry numpad (digits, decimal, backspace) writing into a bound amount string.
- anatomy: `VStack(spacing: 8)` of 4 `HStack(spacing: 8)` rows; layout `[1 2 3] [4 5 6] [7 8 9] [, 0 ⌫]`. Each key = Button > (digit: `VStack(spacing: 2)` [ digit Text, optional letters subtitle ]; decimal: "," Text; backspace: SF Symbol) > `.frame(maxWidth: .infinity)` `.frame(height: 52)` > background > rounded clip.
- metrics: row/column gaps 8; key height 52; key corner radius 8; digit-to-subtitle spacing 2; subtitle font size 9 medium with tracking 1.5; keys share width equally (maxWidth infinity).
- colors: key background white @ 0.06; digit/decimal/backspace glyph white; subtitle white @ 0.4.
- typography: digit and "," = appTitleMedium (Sen 24 semibold); backspace icon = appTitleSmall (Sen 20 semibold) font sizing; subtitle = `.system(size: 9, weight: .medium)`, tracking 1.5.
- props/variants: `@Binding amountText: String`, `maxDecimals: Int = 2`, `maxDigits: Int = 10`. Subtitles: 2 ABC, 3 DEF, 4 GHI, 5 JKL, 6 MNO, 7 PQRS, 8 TUV, 9 WXYZ (none on 1, 0). Decimal key displays "," but appends "." ; input logic: replaces leading "0", blocks >maxDecimals fraction digits and >maxDigits length, backspace to "0" at single char.
- states: pressed = NumpadButtonStyle: scale 0.92 + opacity 0.6, spring(response 0.2, damping 0.7) — animation-only.
- icons: Image(systemName: "delete.left").
- notes: free helper `formatDisplayAmount(_:)` — "0"/empty → "0.00", comma normalized to dot, preserves trailing "." while typing, integers shown without decimals.

## NumpadTypes
- purpose: Numpad key model and its press-feedback button style.
- anatomy: `NumpadKey` enum + `NumpadButtonStyle: ButtonStyle` applied to key labels.
- metrics: pressed scale 0.92; pressed opacity 0.6; spring response 0.2, dampingFraction 0.7.
- colors: none.
- typography: none.
- props/variants: `NumpadKey` = `.digit(String)` | `.decimal` | `.backspace`.
- states: press animation only (scale + opacity, spring above).
- icons: none.
- notes: none.

## ScaleButtonStyle
- purpose: App-wide press feedback style, plus the shared `CopyFeedbackButton` "Copied!" state machine.
- anatomy: `ScaleButtonStyle: ButtonStyle` transforming the label; `CopyFeedbackButton<Label>` = Button whose label closure receives a live `copied: Bool`.
- metrics: ScaleButtonStyle pressed scale 0.9, pressed opacity 0.7, spring(response 0.3, dampingFraction 0.6); CopyFeedbackButton default `resetAfter` 2 seconds; copied-flag flips animated spring(response 0.3, dampingFraction: 0.8) both directions.
- colors: none (label-owned).
- typography: none (label-owned).
- props/variants: CopyFeedbackButton: `action: () -> Void`, `resetAfter: Double = 2`, `label: (copied: Bool) -> Label`.
- states: press = scale/opacity spring (animation-only); copy tap sets `copied = true`, auto-reverts after resetAfter with cancelable reset (mashing keeps confirmation shown, no flicker); CopyFeedbackButton itself uses ScaleButtonStyle.
- icons: none.
- notes: appearance of the copied state is entirely call-site-owned; only the timing state machine is shared.

## IconCircle
- purpose: Liquid-glass circle hosting an SF Symbol (settings rows etc.), plus a custom-icon variant and a settings-row chevron.
- anatomy: `IconCircle` = `IconCircleChrome` wrapping an SF Symbol; `IconCircleChrome<Icon>` = `ZStack { icon() }` framed square + `LiquidGlassCircleModifier`; `RowChevron` = `ChevronRightIconShape` fill.
- metrics: circle size default 44 (44x44); glyph default 18pt semibold (customizable, e.g. 56/22 in preview); chrome shadow radius 8; RowChevron frame 5 x 8.5.
- colors: chrome fallbackColor white @ 0.20; shadowColor black @ 0.10; glyph white; RowChevron fill white @ 0.5.
- typography: glyph = `.system(size: glyphSize, weight: .semibold)`.
- props/variants: `IconCircle(systemName:size:glyphSize:)` with size 44 / glyphSize 18 defaults; `IconCircleChrome(size:icon:)` for custom Shape icons (X/Twitter logo, Streamline Remix, etc.).
- states: none — purely decorative chrome, no button.
- icons: caller-supplied SF Symbol; RowChevron uses custom `ChevronRightIconShape` (dependency). Preview uses "person.crop.circle", "lock.shield", "bell.fill".
- notes: depends on `LiquidGlassCircleModifier` (specced elsewhere); note its fallback fill here is white@20% — brighter than GlassCircleButton's white@3%.

## GradientText
- purpose: Gradient-masked text: purple→cyan (`GradientText`, e.g. "zk.money" card label) and white→gray (`TitleGradientText`, section/card titles).
- anatomy: Text > `.overlay(gradient)` > `.mask(Text with same font)` — gradient clipped to glyph shapes.
- metrics: none beyond font sizes.
- colors: GradientText = purpleCyanGradient (#A000FF→#0099FF leading→trailing); TitleGradientText = titleTextGradient (white→#CACACA).
- typography: GradientText default `.system(size: 12, weight: .regular)`; TitleGradientText default `.system(size: 20, weight: .semibold)`; both accept a custom Font.
- props/variants: `text: String`, `font: Font` (defaults above).
- states: none.
- icons: none.
- notes: CSS analog is `background-clip: text` with the respective linear-gradient; gradient direction is leading→trailing (horizontal, LTR).
