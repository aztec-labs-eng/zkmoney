## AmountSourceCard

- purpose: Amount-entry source card ("From:" + balance header, avatar + name/handle + amount slot)
  for send/request amount screens; file also defines TransferAmountCard (stacked From/To variant)
  and the private AmountSourceAvatar.
- anatomy: AmountSourceCard = VStack(alignment: leading, spacing 12) → [row 1: HStack{ "From:" label
  · Spacer(min 0) · HStack(spacing 2){ "Balance:" · formatted value } } · row 2: HStack(spacing 8){
  avatar(40) · VStack(leading, spacing 0){ name / handle } · Spacer(min 0) · amount() slot }].
  TransferAmountCard identical structure with: header roleLabel instead of "From:", optional
  ProgressView while balance loads, optional 9.6×9.6 token icon after balance, avatar = remote image
  (AsyncImage, fill, circle-clipped) or GradientInitialAvatar fallback, trailing VStack(trailing,
  spacing 0){ amount · optional amountCaption }; bottom row fixed `.frame(height: 40)`.
- metrics: outer padding 16 all sides; VStack spacing 12; bottom-row HStack spacing 8; balance
  HStack spacing 2; avatar 40×40; corner radius 12 (TransferAmountCard corner variants: allRounded =
  12 all; roundedTop = 12 top-leading/top-trailing + 4 bottom; roundedBottom = 4 top + 12 bottom;
  continuous corner style; iOS<16 fallback single radius 12 for allRounded else 8); token icon
  9.6×9.6 circle; amount minimumScaleFactor 0.6 (AmountSourceCard) / 0.55 (TransferAmountCard),
  lineLimit 1; balance ProgressView scaleEffect 0.55; tracking: -0.132 (all caption text), +0.3
  (name), -0.121 (amountCaption); avatar initial font = size×0.42 semibold system (16.8pt at 40);
  shadow radius 22.4, x0 y0.
- colors: card fill white @10%; shadow black @5%; labels/handle/balance secondaryText #BFC2D7;
  name/amount primaryText #FDFDFD (TransferAmountCard amountColor prop, default primaryText); avatar
  gradient = per-person colors, default [purpleAccent #A000FF, cyanAccent #0099FF] linear
  topLeading→bottomTrailing; avatar initial white.
- typography: labels/balance/handle appCaptionMedium (Inter 12 medium); name appCardTitle (Sen 16
  semibold); amount appDisplay (Sen 32 semibold); amountCaption appMicro (Inter 11).
- props/variants: AmountSourceCard(senderName, senderHandle, senderAvatarColors: [Color], balance:
  Double, @ViewBuilder amount). TransferAmountPerson{name, handle, imageUrl?, avatarColors default
  [#A000FF,#0099FF]}. TransferAmountCard(roleLabel, person, balanceText? default
  nil→"$0", balanceLoading=false, showsBalanceTokenIcon=false, amountColor=primaryText, amountCaption?=nil, cornerStyle: .roundedTop|.roundedBottom|.allRounded (default), @ViewBuilder amount). Balance formatter: "$"
  currency, 0 fraction digits when whole else 2.
- states: none animated; balanceLoading swaps balance text for spinner.
- icons: Image("dai-logo") asset (bundle), 9.6×9.6, circle-clipped, shown when
  showsBalanceTokenIcon/trailing token flag set.
- notes: shadow black@5% r22.4 y0 gives a very soft halo; UnevenRoundedRectangle only ≥iOS16;
  cross-file deps: GradientInitialAvatar, AppTheme, Typography, NativeUIBundle.

## OnchainPrivacyBanner

- purpose: "Private by default" gradient info banner on receive-via-link screens.
- anatomy: HStack(spacing 16){ shield image · VStack(leading, spacing 4){ title, body } ·
  Spacer(min 0) }, padded, gradient background, clipped, stroked overlay.
- metrics: image 84×84 (scaledToFit); text VStack spacing 4; outer padding 24 all sides; corner
  radius 12; border strokeBorder lineWidth 1; title tracking -0.22.
- colors: background LinearGradient leading→trailing [#A000FF @82%, #0099FF @82%]; border #A000FF
  @100%; both text lines primaryText #FDFDFD.
- typography: title scaledSen(20, bold); body scaledSen(12, regular).
- props/variants: none (static copy: "Private by default" / "This is a one-time unique address. It
  can't be linked to your zk.money @tag.").
- states: none.
- icons: Image("privacy-shield-eye") bundle asset (raster), 84×84.
- notes: body text `.fixedSize(horizontal: false, vertical: true)` (wraps, never truncates).
  Cross-file: AppTheme.cardGradientStart/End.

## ModalContainerView

- purpose: Full-screen modal host: dark scrim + upper-left purple radial blob, content slides in
  from the right.
- anatomy: ZStack → [flat color layer · RadialGradient layer · content(animateOut) with x-offset].
  Both background layers ignoresSafeArea + allowsHitTesting(false); whole ZStack hit-testable only
  while backgroundOpacity > 0.
- metrics: radial startRadius 0, endRadius 620, center UnitPoint(0.19, 0); content initial offset x
  = screen width.
- colors: base #0B0B0B (opacity animated 0→1); radial stops: #633AFF @70% loc 0 → #633AFF @50% loc
  0.25 → #633AFF @20% loc 0.5 → clear loc 1.
- typography: none (content supplied by caller).
- props/variants: isVisible: Binding<Bool>; content closure receives `animateOut` callback.
- states: animate-in: background easeOut 0.25s (opacity 0→1) + content spring(response 0.4, damping
  0.92) (offset→0). animate-out: easeIn 0.2s (opacity→0) + spring(response 0.35, damping 0.95)
  (offset→screen width). onAppear kick-starts animation when mounted already-visible (tab-root
  case). All animation-only.
- icons: none.
- notes: background never intercepts touches; ModalTopBarBackdrop repaints this exact gradient for
  sticky bars.

## SheetDragHandle

- purpose: Shared top-of-sheet drag-handle capsule.
- anatomy: single Capsule.
- metrics: 64×4.
- colors: white @ opacity prop, default 0.3.
- typography: none.
- props/variants: opacity: Double = 0.3 (0.35 used by ConfirmationSheetShell; higher for prominent
  affordance).
- states: none (visual primitive; callers add gestures).
- icons: none.
- notes: same geometry as the handle overlaid by SheetSurface.

## ConfirmationSheetParts

- purpose: Building blocks for confirmation bottom sheets: shell chrome, header, section label,
  party card, detail row, plus the app-wide SheetSurface, `appSheetPresentation()` system-sheet
  styling, `floatingSheet` overlay presenter, and ScrollableSheetBody.
- anatomy:
  - ConfirmationSheetShell: VStack(spacing 24){ SheetDragHandle(0.35) padding-top 16 ·
    ConfirmationSheetHeader · content() padding-top 8 · primaryAction() }, padding horizontal 24 /
    bottom 48, maxWidth+maxHeight ∞ aligned top, forced dark colorScheme, accessibilityIdentifier.
  - ConfirmationSheetHeader: ZStack{ centered title · HStack{ GlassCircleButton(BackArrowShape white
    13×11.25) · Spacer } }; onClose nil hides button.
  - ConfirmationSheetSectionLabel: single Text.
  - ConfirmationSheetPartyCard: HStack(spacing 8){ avatar slot · VStack(leading, spacing 0){
    HStack(spacing 8){ name · optional badge } · handle } · Spacer(min 8) · VStack(trailing, spacing
    0){ trailingText · optional HStack(spacing 2){ trailingSubtitle · optional dai-logo 9.6 circle }
    } }, padding 12, maxWidth ∞.
  - ConfirmationSheetDetailRow: HStack{ label · Spacer(min 8) · value (trailing-aligned multiline)
    }, vertical padding 4.
  - SheetSurface: content maxWidth ∞ + top-overlaid capsule 64×4 white@30% padding-top 8 +
    background sheetSurface; clip: `.all` → RoundedRectangle(24), `.top` →
    TopRoundedRectangle(radius 24); drop shadow.
  - FloatingSheetModifier: overlay ZStack{ scrim · VStack{ Spacer · card } }; card = content, bg
    sheetSurface, clip RoundedRectangle(24, continuous), padding horizontal 12 / bottom 12, y-offset
    by live dragOffset.
  - ScrollableSheetBody: ScrollView(vertical, no indicators){ content padded top by topInset }
    capped in height, top blur strip overlay + optional topAccessory.
- metrics: shell spacing 24 / handle top 16 / content top 8 / h-padding 24 / bottom 48; header back
  glyph 13×11.25; party card padding 12, corner radius 12, border 1pt, token icon 9.6×9.6; detail
  row v-padding 4; SheetSurface corner 24, handle 64×4 inset 8 from top, shadow radius 8, y 4;
  floating sheet corner 24, margins 12/12, dismiss thresholds: drag > 140pt or predictedEnd > 320pt;
  snap-back spring(0.3, 0.85); scrim base opacity 0.6 reduced by min(dragOffset/500, 0.6);
  present/dismiss easeOut 0.25 + move-from-bottom+opacity transition; ScrollableSheetBody: topInset
  64, capBottomMargin 32, cap = max(200, screenH − safeTop − safeBottom − 32) (safe-area fallbacks
  47/34), blur opacity ramps 0→1 over first 16pt of scroll, bridge dismissDistance 100 /
  dismissProjection 200 (projectedEnd = translation + 0.5×velocity), snap-back spring(0.3, 0.9).
- colors: shell/header text white; section label + handle + detail label secondaryText #BFC2D7;
  party name fill titleTextGradient (white→#CACACA); nameBadge #72C3FF; trailing default primaryText
  #FDFDFD (caller overrides e.g. accentGreen #56E79D); party card fill white@5%, border white@10%;
  detail value white; SheetSurface bg sheetSurface #212121, handle white@30%, shadow black@25%;
  floating scrim black@60%; system sheet presentationBackground #212121; top blur =
  .ultraThinMaterial masked linear black 0→0.6 then →clear at 1.0.
- typography: header title appTitleSmall (Sen 20 semibold, tracking 0.3); section label + handle +
  badge + trailing subtitle appCaptionMedium (Inter 12 medium, label tracking -0.132); party name
  appCardTitle (Sen 16 semibold, tracking 0.3); trailingText appSectionHeadMedium (Sen 18 medium);
  detail label appBody (Inter 14), value appBodyMedium (Inter 14 medium).
- props/variants: Shell(title, onClose? default {}, accessibilityIdentifier, content,
  primaryAction); Header(title, onClose? — nil hides back); SectionLabel(text); PartyCard(name,
  handle, trailingText, nameBadge?=nil, trailingColor=primaryText, trailingSubtitle?=nil,
  showsTrailingTokenIcon=false, avatar slot); DetailRow(label, value); SheetSurface(corners:
  .all|.top); appSheetPresentation(detentHeight: CGFloat?=nil→.large,
  interactiveDismissDisabled=false) — hidden system drag indicator, corner 24, bg #212121
  (≥iOS16.4); floatingSheet(isPresented, dismissible=true, content); ScrollableSheetBody(dragOffset
  binding, isDismissing=false, topInset=64, capBottomMargin=32, onDismiss, topAccessory?, content).
- states: floating sheet — scrim tap + drag-down dismiss (inert when dismissible=false); drag offset
  reset on re-present; scroll/drag handoff via UIKit pan (bounce disabled) — pull-down at scrollTop
  drives sheet, mid-content scrolls; blur strip fades in with scroll (all animation-only).
- icons: BackArrowShape (see IconShapes), Image("dai-logo") 9.6×9.6 circle.
- notes: system `.sheet` surfaces dock flush (iOS 26 Liquid-Glass platter prevents floating), hence
  the custom floating overlay path; SheetSurface `.top` variant is for bottom-docked sheets.
  Cross-file deps: GlassCircleButton, TopRoundedRectangle, AppTheme, Typography.

## CancelConfirmSheet

- purpose: Cancel-pending-transaction disclosure sheet (fee warning + confirm/keep-waiting buttons).
- anatomy: VStack(alignment leading, spacing 16){ SheetDragHandle() · title · fee line · disclaimer
  · Spacer(min 8) · VStack(spacing 12){ DestructiveActionButton · PrimaryGradientButton(.dark) } },
  maxWidth ∞ leading.
- metrics: spacing 16; button stack spacing 12; padding horizontal 24, top 8, bottom 24; fee line
  lineLimit 2, tail truncation.
- colors: title primaryText #FDFDFD; fee + disclaimer secondaryText #BFC2D7; buttons cross-file
  (DestructiveActionButton, PrimaryGradientButton style .dark — not specced here).
- typography: title appSectionHead (Sen 18 semibold); fee + disclaimer appBody (Inter 14).
- props/variants: estimatedFee: String (e.g. "$0.04"); flowKind: ActivityTxFlowKind = .send — copy
  variants: .send "Cancel payment?"/"Cancel payment"/"Your payment may still go through.
  Cancellation needs a few seconds to prove first."; .withdraw "Cancel withdrawal?"/"Cancel
  withdrawal"/"Your withdrawal may still mine. The L1 redeem won't be attempted if the cancel
  succeeds."; .paylinkCreate "Cancel paylink?"/"Cancel paylink"/"The paylink may still be created.
  If the cancel succeeds, the link won't be valid."; onConfirm, onClose. Fee sentence: "Cancelling
  costs ~<fee> in fees.".
- states: none animated.
- icons: none.
- notes: cross-file deps: SheetDragHandle, DestructiveActionButton, PrimaryGradientButton,
  ActivityTxFlowKind enum.

## RadialPurpleBackground

- purpose: Full-screen dark background with a purple→cyan radial glow past one edge; file also
  defines PurpleBlueGradientBackground (blurred elliptical blob variant). Lives at
  Components/RadialPurpleBackground.swift only (no Backgrounds/ copy).
- anatomy: RadialPurpleBackground = ZStack{ surfaceDark fill · RadialGradient }, both
  ignoresSafeArea. PurpleBlueGradientBackground = GeometryReader ZStack{ surfaceDark · clear
  715.30133×857.58875 rect with EllipticalGradient background, cornerRadius 807.58875 (fully pill),
  blur 65, rotated, positioned }.
- metrics: RadialPurpleBackground: startRadius 0, endRadius = screenHeight × 0.8; center (0.5, −0.2)
  for .top anchor, (0.5, 1.2) for .bottom. PurpleBlueGradientBackground: blob 715.30133 × 857.58875,
  corner radius 807.58875, blur radius 65, rotationEffect −75° (doc comment says −15°; code value
  −75° wins), position center = (geo.width × 0.3, geo.width × 0.2), gradient center (0.5, 0.5).
- colors: RadialPurpleBackground stops: #A000FF loc 0.0 and 0.4 → #0099FF loc 0.65 → #070707 @50%
  loc 0.85 → #070707 loc 1.0, over base #070707. PurpleBlueGradientBackground elliptical stops:
  #9908FF (0.6,0.03,1) loc 0.27 → #8717FF (0.53,0.09,1) loc 0.40 → #7529FF (0.46,0.16,1) loc 0.53 →
  #2E6EFF (0.18,0.43,1) loc 0.78 → #171717 (0.09,0.09,0.09) loc 1.0; base #070707.
- typography: none.
- props/variants: RadialPurpleBackground(anchor: .top (default) | .bottom).
- states: none.
- icons: none.
- notes: PurpleBlueGradientBackground sized against the 402pt design width; both ignoresSafeArea.

## AuroraBackground

- purpose: App-wide dark "aurora" background: three stacked radial washes over #070707.
- anatomy: ZStack of surfaceDark + 3 RadialGradients (each color→clear), all ignoresSafeArea.
- metrics: each wash startRadius 0, endRadius 480; centers (unit points): violet (0.55, 0.05),
  indigo (0.50, 0.30), cyan (0.45, 0.55).
- colors: violet #9907FF @50%→clear; indigo #5349FF @40%→clear; cyan #0396FF @25%→clear; base
  #070707.
- typography: none.
- props/variants: none.
- states: none.
- icons: none.
- notes: tuned against a ~874pt-tall canvas (the backdrop components scale to match).

## AuroraTopBarBackdrop

- purpose: Sticky-top-bar backdrop repainting the aurora at its absolute screen Y, fading to clear
  at the bottom so content scrolls under the bar.
- anatomy: GeometryReader ZStack{ surfaceDark + the 3 aurora RadialGradients } masked by a vertical
  LinearGradient.
- metrics: scale = 874 / backdropHeight; wash centers: violet (0.55, 0.05×scale), indigo (0.50,
  0.30×scale), cyan (0.45, 0.55×scale); endRadius 480 each; mask stops: black @0, black
  @maskFadeStart (default 0.7; 0.85 for tall Activity header), clear @1.0, top→bottom.
- colors: identical to AuroraBackground (#9907FF@50%, #5349FF@40%, #0396FF@25%, base #070707).
- typography: none.
- props/variants: maskFadeStart: Double = 0.7.
- states: none.
- icons: none.
- notes: apply as `.background(alignment: .top)` + ignoresSafeArea(.top) + allowsHitTesting(false);
  bar heights ≈70–230pt.

## AuroraBottomBarBackdrop

- purpose: Bottom-action-bar mirror of AuroraTopBarBackdrop; fades from clear at top to opaque at
  bottom.
- anatomy: GeometryReader ZStack{ surfaceDark + 3 aurora RadialGradients } masked by vertical
  LinearGradient.
- metrics: scale = 874 / height; wash center y remap: localY = (auroraY − 1)×scale + 1 with auroraY
  ∈ {0.05, 0.30, 0.55}; x = {0.55, 0.50, 0.45}; endRadius 480; mask stops: clear @0, black
  @maskFadeEnd (default 0.3), black @1, top→bottom.
- colors: same three washes (#9907FF@50%, #5349FF@40%, #0396FF@25%) over #070707.
- typography: none.
- props/variants: maskFadeEnd: Double = 0.3 (0 = hard cut).
- states: none.
- icons: none.
- notes: apply as `.background(alignment: .bottom)` + ignoresSafeArea(.bottom) +
  allowsHitTesting(false); typical height ~120pt.

## ModalTopBarBackdrop

- purpose: Sticky-top-bar backdrop inside ModalContainerView screens: repaints the modal base +
  purple blob and fades out at the bottom.
- anatomy: ZStack{ #0B0B0B fill · RadialGradient } masked by vertical LinearGradient.
- metrics: radial center (0.19, 0), startRadius 0, endRadius 620; mask stops: black @0, black
  @maskFadeStart (default 0.5), clear @1.0.
- colors: base #0B0B0B; radial #633AFF @70% loc 0 → @50% loc 0.25 → @20% loc 0.5 → clear loc 1
  (identical to ModalContainerView).
- typography: none.
- props/variants: maskFadeStart: Double = 0.5.
- states: none.
- icons: none.
- notes: no geometry scaling needed (gradient center y = 0 pins to top edge at any height).

## DateGrouping

- purpose: Non-visual date utilities: section grouping labels and timestamp formatting for activity
  lists.
- anatomy: DateGroupedSection<Item>{ id = dateLabel, dateLabel, items }; DateGrouping.label /
  .group; TimestampDisplay.rowLabel / .fullLabel / .relativeShort; Date.hoursAgo/.daysAgo helpers.
- metrics: relativeShort thresholds: <60s "now"; <60m "\(m)m ago"; <24h "\(h)h ago"; <7d "\(d)d
  ago"; else "\(w)w ago".
- colors: n/a.
- typography: n/a (produces strings only).
- props/variants: label(for:) → "Today" / "Yesterday" / "d MMMM" (same year) / "d MMMM yyyy";
  group(\_:by:) buckets consecutive items sharing a label (order-preserving, no re-sort); rowLabel
  "d MMM, HH:mm"; fullLabel "d MMM yyyy, HH:mm".
- states: n/a.
- icons: n/a.
- notes: pure Foundation; reimplement as JS date helpers.

## GlassEffectView

- purpose: Blur/glass primitives: a UIVisualEffectView wrapper plus iOS-26 Liquid Glass modifiers
  with pre-26 fallbacks (capsule, circle, rounded-rect, conditional-capsule).
- anatomy: GlassEffectView = UIVisualEffectView(UIBlurEffect(style)) with optional full-bleed tint
  subview. Modifiers wrap content with `.glassEffect(...)` (iOS 26) or background+border+clip
  fallback.
- metrics: tintAlpha default 0.1; all fallback borders strokeBorder lineWidth 1; shadow (when
  passed) x0 y0 with caller radius.
- colors: LiquidGlassCapsule fallback: bg fallbackColor + border divider (white@8%); iOS26:
  `.regular.tint(tintColor.opacity(tintOpacity))` or `.clear`, forced light colorScheme.
  LiquidGlassCircle: iOS26 `.clear` + (prominent) overlay Circle white@12%; fallback bg
  fallbackColor (+ divider white@8% layered when prominent), border white@15% (prominent) else
  white@8%. LiquidGlassRoundedRect: iOS26 `.clear` in rect(cornerRadius), colorScheme dark/light per
  darkMode flag; fallback bg + clip only (no border). ConditionalLiquidGlassCapsule: active → iOS26
  `.clear` capsule / fallback bg + capsule clip; inactive → untouched.
- typography: none.
- props/variants: GlassEffectView(style: UIBlurEffect.Style, tintColor: UIColor?, tintAlpha=0.1);
  LiquidGlassCapsuleModifier(fallbackColor, tintColor?=nil, tintOpacity=0, shadowColor?=nil,
  shadowRadius?=nil); LiquidGlassCircleModifier(fallbackColor, isProminent=false, shadowColor?,
  shadowRadius?); LiquidGlassRoundedRectModifier(cornerRadius, fallbackColor, darkMode=false);
  ConditionalLiquidGlassCapsuleModifier(isActive, fallbackColor, tintColor?, tintOpacity=0).
- states: none animated.
- icons: none.
- notes: CSS analog = backdrop-filter blur + translucent fill + 1px border; iOS26 glass forces light
  scheme so glyphs read dark-on-glass.

## ShimmerEffect

- purpose: Sweeping-highlight loading shimmer (`.shimmering(active:)`) that dims content and sweeps
  a bright band across it.
- anatomy: ZStack{ base content at dimmed opacity · (if active) TimelineView(.animation) copy of
  content masked by a moving LinearGradient band }.
- metrics: duration 1.4s per sweep (looping, wall-clock phase = t mod duration / duration);
  dimOpacity 0.35; bandWidthFraction 0.55 of content width (min 1pt); band gradient stops clear @0 →
  white @0.5 → clear @1, leading→trailing; band x-offset = phase × (width + bandWidth) − bandWidth
  (enters fully off-left, exits off-right).
- colors: mask-only (band is white-in-mask); content colors unchanged.
- typography: none (applies to any view).
- props/variants: shimmering(active:, duration=1.4, dimOpacity=0.35, bandWidthFraction=0.55);
  active=false renders untouched at full opacity.
- states: animation-only, continuous while active; driven by TimelineView (deterministic clock, not
  state animation).
- icons: none.
- notes: CSS analog: base at opacity .35 + overlay copy with linear-gradient mask animating
  background-position, linear infinite 1.4s.

## StatusIcons

- purpose: DoubleCheckIcon ("✓✓" delivered marker) and RotatingSpinnerIcon (open-arc pending
  spinner).
- anatomy: DoubleCheckIcon = MicroDoubleCheckIconShape filled, square frame. RotatingSpinnerIcon =
  TimelineView(.animation){ Circle trimmed 0→0.8, stroked, rotated }.
- metrics: DoubleCheckIcon size default 14 (Figma asset 14×14). Spinner size default 10; trim 0–0.8
  (20% gap); strokeWidth = max(1.5, size × 0.12), round line cap; period default 1.4s; angle = (t
  mod period)/period × 360°.
- colors: DoubleCheckIcon default #56E79D (accentGreen); spinner default secondaryText #BFC2D7; both
  overridable.
- typography: none.
- props/variants: DoubleCheckIcon(color=#56E79D, size=14); RotatingSpinnerIcon(size=10,
  color=secondaryText, period=1.4).
- states: spinner rotation is animation-only, continuous, wall-clock driven (TimelineView to avoid
  repeatForever layout leak).
- icons: MicroDoubleCheckIconShape (geometry in IconShapes block).
- notes: CSS spinner analog: circle with stroke-dasharray 80%/20% of circumference + linear infinite
  rotate 1.4s.

## ProfileBackgroundView

- purpose: Profile/security screens background — three blurred color blobs on the left over #070707;
  file also defines GlassRowCard and TitledGlassRowCard row-card wrappers.
- anatomy: GeometryReader ZStack{ surfaceDark · 3 blurred Ellipses } `.clipped()`. GlassRowCard =
  VStack(rows) with padding + cardContainer(). TitledGlassRowCard = VStack(leading, spacing 8){
  title · GlassRowCard }.
- metrics: every ellipse 440×540, blur radius 104; positions (ellipse centers): cyan (0.05W, 0.58H),
  indigo (0.0W, 0.28H), purple (−0.05W, 0.05H) — right half stays base color; GlassRowCard:
  rowSpacing 16, horizontalPadding 20, verticalPadding 16, cornerRadius 12; TitledGlassRowCard adds
  title spacing 8 + leading padding 4.
- colors: base #070707; cyan #0396FF @25%; indigo #5349FF @40%; purple #9907FF @50% (same trio as
  aurora, higher blur); card title text secondaryText #BFC2D7.
- typography: TitledGlassRowCard title Inter 12 medium.
- props/variants: ProfileBackgroundView none; GlassRowCard(rowSpacing=16, horizontalPadding=20,
  verticalPadding=16, cornerRadius=12, rows); TitledGlassRowCard(title, same params).
- states: none.
- icons: none.
- notes: stacking order bottom→top is cyan, indigo, purple (purple dominant, upper-left, drawn
  last/on top). Cross-file: `cardContainer()` (Components/Effects/CardContainer.swift — the white@5%
  glass card treatment) not specced here.

## IconShapes

- purpose: All custom vector glyphs, each a normalized SwiftUI Shape scaling its source viewBox to
  any frame. Fill/stroke color comes from the consumer. Winding: SwiftUI default nonzero unless the
  shape's doc says the consumer uses `FillStyle(eoFill: true)` (noted per shape). SVG path data
  below is in viewBox coordinates.
- anatomy / icons (viewBox · fill rule · path data):
  - **SearchIconShape** 16.8×16.8 · nonzero, inner circle cut by opposite winding ·
    `M7.351 0 C11.41 0 14.7 3.291 14.7 7.351 C14.7 9.096 14.091 10.701 13.074 11.961 L16.569 15.456 C16.877 15.764 16.877 16.262 16.569 16.569 C16.262 16.877 15.764 16.877 15.456 16.569 L11.961 13.074 C10.701 14.091 9.096 14.7 7.351 14.7 C3.291 14.7 0 11.41 0 7.351 C0 3.291 3.291 0 7.351 0 Z M7.351 1.575 C4.161 1.575 1.575 4.161 1.575 7.351 C1.575 10.54 4.161 13.125 7.351 13.125 C8.945 13.125 10.388 12.48 11.434 11.434 C12.48 10.388 13.125 8.945 13.125 7.351 C13.125 4.161 10.54 1.575 7.351 1.575 Z`
  - **BellIconShape** 24×24 · nonzero (inner CW cutout) ·
    `M20 17 L22 17 L22 19 L2 19 L2 17 L4 17 L4 10 C4 5.5817 7.5817 2 12 2 C16.4183 2 20 5.5817 20 10 L20 17 Z M18 17 L18 10 C18 6.6863 15.3137 4 12 4 C8.6863 4 6 6.6863 6 10 L6 17 L18 17 Z M9 21 L15 21 L15 23 L9 23 Z`
  - **ScanIconShape** 24×24 · plain fill ·
    `M15 3 H21 V8 H19 V5 H15 Z M9 3 V5 H5 V8 H3 V3 Z M15 21 V19 H19 V16 H21 V21 Z M9 21 H3 V16 H5 V19 H9 Z M3 11 H21 V13 H3 Z`
  - **EyeFillIconShape** 24×24 · nonzero: almond CW, iris ring CCW (hole), pupil CW (solid) ·
    `M12 3 C17.392 3 21.878 6.88 22.819 12 C21.879 17.12 17.392 21 12 21 C6.608 21 2.122 17.12 1.181 12 C2.121 6.88 6.608 3 12 3 Z M12 17 C14.761 17 17 14.761 17 12 C17 9.239 14.761 7 12 7 C9.239 7 7 9.239 7 12 C7 14.761 9.239 17 12 17 Z M12 15 C10.343 15 9 13.657 9 12 C9 10.343 10.343 9 12 9 C13.657 9 15 10.343 15 12 C15 13.657 13.657 15 12 15 Z`
    (glyph spans x 1.181–22.819, y 3–21)
  - **EyeSlashLineShape** 24×24 · stroked open line (consumer strokes) · `M3.5 3.5 L20.5 20.5`
  - **HomeIconShape** 22×19.6486 · nonzero ·
    `M19 18.6486 C19 19.2009 18.5523 19.6486 18 19.6486 L4 19.6486 C3.44772 19.6486 3 19.2009 3 18.6486 L3 9.64856 L0 9.64856 L10.3273 0.260062 C10.7087 -0.0866875 11.2913 -0.0866875 11.6727 0.260062 L22 9.64856 L19 9.64856 L19 18.6486 Z M7 13.6486 L7 15.6486 L15 15.6486 L15 13.6486 Z`
  - **SendIconShape** 19.225×17.134 · fill ·
    `M1.298 0.013 C7.847 1.031 13.835 3.744 18.799 7.686 C19.068 7.9 19.225 8.224 19.225 8.567 C19.225 8.91 19.068 9.235 18.799 9.448 C13.835 13.391 7.847 16.103 1.298 17.121 C0.898 17.183 0.495 17.026 0.244 16.709 C-0.008 16.392 -0.07 15.964 0.082 15.589 L2.081 10.631 C2.309 10.063 2.86 9.691 3.471 9.691 L9.37 9.691 C9.991 9.691 10.495 9.187 10.495 8.566 C10.494 7.945 9.991 7.441 9.37 7.441 L3.471 7.441 C2.859 7.441 2.308 7.07 2.08 6.503 L0.082 1.546 C-0.07 1.17 -0.008 0.742 0.244 0.425 C0.495 0.109 0.898 -0.049 1.298 0.013 Z`
  - **ClockIconShape** 21×21 · nonzero (hands cutout) ·
    `M10.5 0 C16.299 0 21 4.701 21 10.5 C21 16.299 16.299 21 10.5 21 C4.701 21 0 16.299 0 10.5 C0 4.701 4.701 0 10.5 0 Z M10.5 3 C9.879 3 9.375 3.504 9.375 4.125 L9.375 10.5 C9.375 11.121 9.879 11.625 10.5 11.625 L15.375 11.625 C15.996 11.625 16.5 11.121 16.5 10.5 C16.5 9.879 15.996 9.375 15.375 9.375 L11.625 9.375 L11.625 4.125 C11.625 3.504 11.121 3 10.5 3 Z`
  - **HistoryClockIconShape** 20×20 · fill · outline
    `M10 0 C15.5228 0 20 4.47715 20 10 C20 15.5228 15.5228 20 10 20 C4.47715 20 0 15.5228 0 10 L2 10 C2 14.4183 5.58172 18 10 18 C14.4183 18 18 14.4183 18 10 C18 5.58172 14.4183 2 10 2 C7.25022 2 4.82447 3.38734 3.38451 5.50024 L6 5.5 L6 7.5 L0 7.5 L0 1.5 L2 1.5 L1.99989 3.99918 C3.82434 1.57075 6.72873 0 10 0 Z` +
    hand `M11 5 L10.9998 9.585 L14.2426 12.8284 L12.8284 14.2426 L8.9998 10.413 L9 5 L11 5 Z`
  - **ReceiveIconShape** natural bounds 15.55638×16 (source 24×24 box, offset minX 4.22192 / minY 4,
    normalized to fill frame) ·
    `M13.0001 16.1716 L18.3641 10.8076 L19.7783 12.2218 L12.0001 20 L4.22192 12.2218 L5.63614 10.8076 L11.0001 16.1716 L11.0001 4 L13.0001 4 L13.0001 16.1716 Z`
    (subtract the offsets to get 0-based coords)
  - **PaymentsArrowsIconShape** 20×18 · fill · up-arrow
    `M10 5 L6.001 5 L6 17 L4 17 L4 5 L0 5 L5 0 L10 5 Z` + down-arrow
    `M20 13 L15 18 L10 13 L14 13 L14 1 L16 1 L16 13 L20 13 Z`
  - **ProfileSilhouetteIconShape** 16×21 · fill · shoulders
    `M0 21 C0 16.5817 3.58172 13 8 13 C12.4183 13 16 16.5817 16 21 L0 21 Z` + head
    `M8 12 C4.685 12 2 9.315 2 6 C2 2.685 4.685 0 8 0 C11.315 0 14 2.685 14 6 C14 9.315 11.315 12 8 12 Z`
  - **PlusIconShape** 20×20 · fill ·
    `M10 0 C10.828 0 11.5 0.672 11.5 1.5 L11.5 8.5 L18.5 8.5 C19.328 8.5 20 9.172 20 10 C20 10.828 19.328 11.5 18.5 11.5 L11.5 11.5 L11.5 18.5 C11.5 19.328 10.828 20 10 20 C9.172 20 8.5 19.328 8.5 18.5 L8.5 11.5 L1.5 11.5 C0.672 11.5 0 10.828 0 10 C0 9.172 0.672 8.5 1.5 8.5 L8.5 8.5 L8.5 1.5 C8.5 0.672 9.172 0 10 0 Z`
  - **PaperAirplaneIconShape** 26.289×25.668 · fill ·
    `M0.287 0.299 C0.545 0.037 0.927 -0.063 1.28 0.04 C10.211 2.634 18.506 6.725 25.873 12.022 C26.134 12.21 26.289 12.512 26.289 12.834 C26.289 13.156 26.135 13.458 25.873 13.646 C18.506 18.943 10.211 23.034 1.28 25.629 C0.927 25.731 0.545 25.632 0.287 25.37 C0.03 25.108 -0.063 24.725 0.045 24.374 L3.287 13.835 L14.642 13.835 C15.194 13.835 15.642 13.387 15.642 12.835 C15.642 12.282 15.194 11.835 14.642 11.835 L3.287 11.835 L0.044 1.295 C-0.064 0.943 0.03 0.56 0.287 0.299 Z`
  - **InfoCircleShape** 11.1992×11.1992 · "i" glyph subpaths cut from the filled circle (opposite
    winding / eoFill) · circle
    `M5.6 0 C8.692 0 11.199 2.507 11.199 5.6 C11.199 8.692 8.692 11.199 5.6 11.199 C2.507 11.199 0 8.692 0 5.6 C0 2.507 2.507 0 5.6 0 Z` +
    hook-i body
    `M4.899 4.899 C4.61 4.9 4.375 5.135 4.375 5.425 C4.375 5.715 4.61 5.949 4.899 5.949 L5.076 5.949 C5.188 5.949 5.271 6.054 5.247 6.163 L4.926 7.608 C4.756 8.373 5.339 9.1 6.122 9.1 L6.3 9.1 C6.59 9.1 6.824 8.864 6.824 8.574 C6.824 8.285 6.59 8.05 6.3 8.05 L6.122 8.05 C6.01 8.05 5.927 7.945 5.951 7.836 L6.272 6.391 C6.442 5.626 5.86 4.899 5.076 4.899 L4.899 4.899 Z` +
    dot
    `M5.6 2.1 C5.213 2.1 4.899 2.413 4.899 2.8 C4.9 3.186 5.213 3.5 5.6 3.5 C5.986 3.5 6.3 3.186 6.3 2.8 C6.3 2.413 5.986 2.1 5.6 2.1 Z`
  - **BackArrowShape** 18.0003×15.7497 · fill ·
    `M7.079 0.329 C7.519 -0.11 8.231 -0.11 8.67 0.329 C9.11 0.769 9.11 1.481 8.67 1.92 L3.841 6.75 L16.875 6.75 C17.497 6.75 18 7.254 18 7.875 C18 8.496 17.496 9 16.875 9 L3.841 9 L8.67 13.829 C9.11 14.269 9.11 14.981 8.67 15.42 C8.231 15.86 7.519 15.86 7.079 15.42 L0.329 8.67 C-0.11 8.231 -0.11 7.519 0.329 7.079 L7.079 0.329 Z`
  - **ArrowRightShape** 16.8008×14.3998 · fill ·
    `M8.651 0.276 C8.996 -0.082 9.566 -0.093 9.924 0.251 L16.524 6.551 C16.701 6.72 16.801 6.955 16.801 7.2 C16.801 7.445 16.701 7.679 16.524 7.849 L9.924 14.148 C9.566 14.493 8.996 14.482 8.651 14.124 C8.307 13.766 8.319 13.196 8.677 12.852 L13.666 8.1 L0.9 8.1 C0.403 8.1 0 7.697 0 7.2 C0 6.703 0.403 6.3 0.9 6.3 L13.666 6.3 L8.677 1.549 C8.319 1.204 8.307 0.635 8.651 0.276 Z`
  - **LinkIconShape** 8.99943×9.00009 · fill · bottom-left link
    `M5.185 3.019 C5.405 2.799 5.761 2.799 5.98 3.019 C7.006 4.044 7.006 5.706 5.98 6.732 L4.48 8.232 C3.455 9.256 1.793 9.256 0.768 8.232 C-0.129 7.334 -0.24 5.949 0.434 4.93 C0.605 4.671 0.954 4.599 1.213 4.771 C1.472 4.942 1.543 5.291 1.372 5.55 C0.987 6.132 1.052 6.924 1.564 7.436 C2.15 8.021 3.1 8.021 3.685 7.436 L5.185 5.936 C5.771 5.35 5.771 4.4 5.185 3.815 C4.966 3.595 4.966 3.238 5.185 3.019 Z` +
    top-right link
    `M4.518 0.769 C5.544 -0.256 7.205 -0.256 8.23 0.769 C9.128 1.666 9.24 3.051 8.566 4.07 C8.395 4.33 8.046 4.401 7.787 4.23 C7.528 4.058 7.457 3.709 7.628 3.45 C8.012 2.868 7.948 2.077 7.435 1.565 C6.85 0.979 5.9 0.979 5.314 1.565 L3.814 3.065 C3.229 3.65 3.229 4.6 3.814 5.186 C4.034 5.405 4.034 5.762 3.814 5.982 C3.595 6.201 3.238 6.201 3.018 5.982 C1.993 4.956 1.993 3.294 3.018 2.269 L4.518 0.769 Z`
  - **TopRoundedRectangle** parametric (radius prop) · rect with only top corners rounded at r =
    min(radius, min(w,h)/2); path: bottom-left → up left edge to y=r → 90° arc (center (r,r)) → top
    edge → arc (center (w−r, r)) → down right edge → close along bottom. CSS: border-radius r r 0 0.
  - **CardBackgroundShape** 354×172 · fill · rounded card (r 19) with a raised bottom-center notch
    channel:
    `M0 19 C0 8.507 8.507 0 19 0 L335 0 C345.493 0 354 8.507 354 19 L354 153 C354 163.493 345.493 172 335 172 L251.269 172 C244.484 172 238.983 166.5 238.983 159.714 C238.983 152.929 233.483 147.429 226.697 147.429 L127.303 147.429 C120.517 147.429 115.017 152.929 115.017 159.714 C115.017 166.5 109.516 172 102.731 172 L19 172 C8.507 172 0 163.493 0 153 Z`
    (notch: bottom edge steps up 24.571pt to y 147.429 between x≈115–239 via 12.286-radius
    S-curves).
  - **DepositTrayIconShape** 12×12 · fill · tray
    `M2 9.5 L10 9.5 L10 6 L11 6 L11 10 C11 10.2761 10.7761 10.5 10.5 10.5 L1.5 10.5 C1.22386 10.5 1 10.2761 1 10 L1 6 L2 6 Z` +
    down-arrow `M7 4.5 L9.5 4.5 L6 8 L2.5 4.5 L5 4.5 L5 1.5 L7 1.5 Z`
  - **GiftFillIconShape** 18.3333×15.8333 · eoFill (bow loops = holes) · outer
    `M11.6667 0 C13.5076 0 15 1.49238 15 3.33333 C15 3.94086 14.8374 4.51042 14.5535 5.00092 L18.3333 5 L18.3333 6.66666 L16.6667 6.66666 L16.6667 15 C16.6667 15.4602 16.2936 15.8333 15.8333 15.8333 L2.5 15.8333 C2.03977 15.8333 1.66667 15.4602 1.66667 15 L1.66667 6.66666 L0 6.66666 L0 5 L3.77981 5.00092 C3.49587 4.51042 3.33333 3.94086 3.33333 3.33333 C3.33333 1.49238 4.82572 0 6.66667 0 C7.66268 0 8.55668 0.436842 9.16743 1.12938 C9.77668 0.436842 10.6707 0 11.6667 0 Z` +
    ribbon `M10 6.66666 L8.33335 6.66666 L8.33335 15 L10 15 Z` + left loop
    `M6.66667 1.66667 C5.74619 1.66667 5 2.41286 5 3.33333 C5 4.21197 5.6799 4.9318 6.54228 4.99543 L6.66667 5 L8.33335 5 L8.33335 3.33333 C8.33335 2.49862 7.71977 1.80724 6.91898 1.68564 L6.79106 1.67123 L6.66667 1.66667 Z` +
    right loop
    `M11.6667 1.66667 C10.788 1.66667 10.0682 2.34657 10.0046 3.20895 L10 3.33333 L10 5 L11.6667 5 C12.5453 5 13.2651 4.3201 13.3288 3.45772 L13.3333 3.33333 C13.3333 2.41286 12.5872 1.66667 11.6667 1.66667 Z`
  - **AdminFillIconShape** 24×24 · eoFill (shackle hole) · body
    `M12 14 L12 22 L4 22 C4 17.5817 7.58172 14 12 14 Z` + head
    `M12 13 C8.685 13 6 10.315 6 7 C6 3.685 8.685 1 12 1 C15.315 1 18 3.685 18 7 C18 10.315 15.315 13 12 13 Z` +
    lock
    `M21 17 L22 17 L22 22 L14 22 L14 17 L15 17 L15 16 C15 14.3431 16.3431 13 18 13 C19.6569 13 21 14.3431 21 16 L21 17 Z` +
    shackle
    `M19 17 L19 16 C19 15.4477 18.5523 15 18 15 C17.4477 15 17 15.4477 17 16 L17 17 L19 17 Z`
  - **MailFillIconShape** 24×24 · eoFill (V cutout) · envelope
    `M3 3 L21 3 C21.5523 3 22 3.44772 22 4 L22 20 C22 20.5523 21.5523 21 21 21 L3 21 C2.44772 21 2 20.5523 2 20 L2 4 C2 3.44772 2.44772 3 3 3 Z` +
    V
    `M12.0606 11.6829 L5.64722 6.2377 L4.35278 7.7623 L12.0731 14.3171 L19.6544 7.75616 L18.3456 6.24384 L12.0606 11.6829 Z`
  - **FingerprintFillIconShape** 24×24 · nonzero, 5 closed arc-band subpaths · (1)
    `M17.0003 13 L17.0003 14 C17.0003 16.7696 16.3364 19.445 15.0853 21.8455 L14.8585 22.2663 L13.1116 21.2924 C14.2716 19.2115 14.9211 16.8817 14.9935 14.4559 L15.0003 14 L15.0003 13 Z`
    (2)
    `M11.0003 10 L13.0003 10 L13.0003 14 L12.9948 14.3787 C12.9153 17.1495 11.9645 19.7731 10.3038 21.928 L10.073 22.2189 L8.52406 20.9536 C10.0408 19.0969 10.9145 16.8017 10.9943 14.3663 L11.0003 14 L11.0003 10 Z`
    (3)
    `M12.0003 6 C14.7617 6 17.0003 8.23858 17.0003 11 L15.0003 11 C15.0003 9.34315 13.6571 8 12.0003 8 C10.3434 8 9.00025 9.34315 9.00025 11 L9.00025 14 C9.00025 16.2354 8.1806 18.3444 6.72928 19.9768 L6.51767 20.2067 L5.06955 18.8273 C6.23328 17.6056 6.92099 16.0118 6.99381 14.3027 L7.00025 14 L7.00025 11 C7.00025 8.23858 9.23883 6 12.0003 6 Z`
    (4)
    `M12.0003 2 C16.9708 2 21.0003 6.02944 21.0003 11 L21.0003 14 C21.0003 15.6979 20.7985 17.3699 20.4035 18.9903 L20.2647 19.5285 L18.3349 19.0032 C18.726 17.5662 18.9475 16.0808 18.9919 14.5684 L19.0003 14 L19.0003 11 C19.0003 7.13401 15.8662 4 12.0003 4 C10.4279 4 8.97663 4.51841 7.80805 5.39364 L6.38308 3.96769 C7.92267 2.73631 9.87547 2 12.0003 2 Z`
    (5)
    `M4.96794 5.38282 L6.39389 6.8078 C5.5635 7.91652 5.0543 9.27971 5.00431 10.7593 L4.99961 10.999 L5.00378 13 C5.00378 14.1195 4.73991 15.2026 4.24263 16.1772 L4.08648 16.4663 L2.34961 15.4747 C2.72889 14.8103 2.95077 14.0681 2.99539 13.2924 L3.00378 13 L3.00361 11 C3.00025 8.87522 3.73656 6.92242 4.96794 5.38282 Z`
  - **UploadCloudFillIconShape** 24×24 · eoFill (arrow hole) · cloud
    `M7 20.9811 C3.64378 20.7257 1 17.9216 1 14.5 C1 12.1716 2.22429 10.1291 4.06426 8.9812 C4.56469 5.044 7.92686 2 12 2 C16.0731 2 19.4353 5.044 19.9357 8.9812 C21.7757 10.1291 23 12.1716 23 14.5 C23 17.9216 20.3562 20.7257 17 20.9811 L17 21 L7 21 L7 20.9811 Z` +
    arrow `M13 13 L16 13 L12 8 L8 13 L11 13 L11 17 L13 17 L13 13 Z`
  - **Key2FillIconShape** 24×24 · eoFill (ring hole) · body
    `M10.313 11.5656 L18.253 3.62561 L20.3744 5.74693 L18.9602 7.16114 L21.0815 9.28246 L17.5459 12.818 L15.4246 10.6967 L12.4343 13.687 C13.4182 15.5719 13.1186 17.9524 11.5355 19.5355 C9.58291 21.4881 6.41709 21.4881 4.46447 19.5355 C2.51184 17.5829 2.51184 14.4171 4.46447 12.4644 C6.04755 10.8814 8.42809 10.5818 10.313 11.5656 Z` +
    hole
    `M9.41421 17.4142 C10.1953 16.6331 10.1953 15.3668 9.41421 14.5858 C8.63316 13.8047 7.36684 13.8047 6.58579 14.5858 C5.80474 15.3668 5.80474 16.6331 6.58579 17.4142 C7.36684 18.1952 8.63316 18.1952 9.41421 17.4142 Z`
  - **Spam2FillIconShape** 24×24 · eoFill (exclamation cutouts) · octagon
    `M15.936 2.50098 L21.501 8.06595 L21.501 15.936 L15.936 21.501 L8.06595 21.501 L2.50098 15.936 L2.50098 8.06595 L8.06595 2.50098 Z` +
    dot `M11.0002 15.0002 V17.0002 H13.0002 V15.0002 Z` + bar
    `M11.0002 7.00024 V13.0002 H13.0002 V7.00024 Z`
  - **SolidUserIconShape** 16.4983×21 · fill · body
    `M8.24914 10.5 C12.7571 10.5 16.4208 14.1157 16.4982 18.6055 C16.5033 18.9032 16.3313 19.1766 16.0607 19.3008 C13.6818 20.3923 11.0352 21 8.24914 21 C5.4628 21 2.81663 20.3915 0.437612 19.2998 C0.166942 19.1756 -0.005018 18.9032 0.000112 18.6055 C0.077479 14.1157 3.74114 10.5 8.24914 10.5 Z` +
    head
    `M8.24914 0 C10.7343 0 12.749 2.01482 12.7491 4.5 C12.7491 6.98527 10.7344 9 8.24914 9 C5.76385 9 3.74914 6.98528 3.74914 4.5 C3.74924 2.01481 5.76392 0 8.24914 0 Z`
  - **MiniLockClosedIconShape** 16.7998×21.5996 · eoFill (shackle hole) · outer
    `M8.39941 0 C11.3817 0 13.7997 2.41717 13.7998 5.39941 L13.7998 9.59961 L14.3994 9.59961 C15.7249 9.59961 16.7998 10.6745 16.7998 12 L16.7998 19.1992 C16.7998 20.5247 15.7249 21.5996 14.3994 21.5996 L2.39941 21.5996 C1.07411 21.5994 0 20.5246 0 19.1992 L0 12 C0 10.6746 1.07411 9.59982 2.39941 9.59961 L3 9.59961 L3 5.39941 C3.00011 2.4173 5.41732 0.000211 8.39941 0 Z` +
    shackle
    `M8.39941 1.7998 C6.41143 1.80002 4.79991 3.41141 4.7998 5.39941 L4.7998 9.59961 L12 9.59961 L12 5.39941 C11.9999 3.41128 10.3876 1.7998 8.39941 1.7998 Z`
  - **SolidBellIconShape** 18.1227×19.5 · eoFill · body
    `M9.06186 0 C12.7896 0.000188 15.8119 3.02219 15.8119 6.75 L15.8109 6.79883 L15.8109 7.5 C15.8109 9.62305 16.6125 11.5571 17.93 13.0195 C18.0965 13.2043 18.1604 13.4597 18.1009 13.7012 C18.0413 13.9427 17.8655 14.1394 17.6322 14.2256 C16.0883 14.7955 14.4719 15.2154 12.8011 15.4688 C12.808 15.5615 12.8119 15.6556 12.8119 15.75 C12.8118 17.8209 11.1327 19.4998 9.06186 19.5 C6.99086 19.5 5.31196 17.821 5.31186 15.75 C5.31186 15.6556 5.31474 15.5615 5.32162 15.4688 C3.65081 15.2155 2.03448 14.7955 0.49057 14.2256 C0.257208 14.1394 0.081415 13.9427 0.02182 13.7012 C-0.037699 13.4597 0.02626 13.2043 0.192719 13.0195 C1.51018 11.5571 2.31083 9.62302 2.31088 7.5 L2.31186 6.75 C2.31197 3.02217 5.334 0 9.06186 0 Z` +
    clapper
    `M11.3089 15.6494 C10.5685 15.7161 9.81834 15.75 9.06088 15.75 C8.30361 15.75 7.55408 15.7161 6.81381 15.6494 C6.81236 15.6827 6.81186 15.7163 6.81186 15.75 C6.81196 16.9926 7.81928 18 9.06186 18 C10.3043 17.9998 11.3118 16.9924 11.3119 15.75 C11.3119 15.7163 11.3104 15.6827 11.3089 15.6494 Z`
  - **SolidChatBubbleIconShape** 19.5×18.75 · fill, 3 dot circles cut · bubble
    `M9.75 0 C15.0718 0 19.4998 3.96959 19.5 9 C19.5 14.0306 15.0719 17.9999 9.75 18 C8.9168 18 8.10673 17.9038 7.33301 17.7217 C6.29436 18.3734 5.06523 18.75 3.75 18.75 C3.52652 18.75 3.30512 18.7391 3.08691 18.7178 C2.9074 18.7003 2.72929 18.676 2.55371 18.6445 C2.28966 18.5973 2.07031 18.4126 1.97949 18.1602 C1.88883 17.9079 1.9401 17.6265 2.11328 17.4219 C2.51656 16.9459 2.80205 16.3689 2.92773 15.7354 C2.95059 15.6201 2.90583 15.4182 2.67383 15.1924 C1.02473 13.5872 0 11.4086 0 9 C0.000229 3.96953 4.42813 0 9.75 0 Z` +
    three dots: circles r 1.125, cy 9, cx = 6.0, 9.75, 13.5.
  - **MiniInfoCircleIconShape** 19.2002×19.2002 · eoFill · circle
    `M9.60059 0 C14.9023 0.000211 19.2002 4.29878 19.2002 9.60059 C19.2 14.9022 14.9022 19.2 9.60059 19.2002 C4.29878 19.2002 0.000211 14.9023 0 9.60059 C0 4.29865 4.29865 0 9.60059 0 Z` +
    hook-i body
    `M8.40039 8.40039 C7.90347 8.40039 7.50021 8.80293 7.5 9.2998 C7.5 9.79686 7.90333 10.2002 8.40039 10.2002 L8.7041 10.2002 C8.89567 10.2004 9.03834 10.3784 8.99707 10.5654 L8.44629 13.0439 C8.15485 14.3554 9.1536 15.6006 10.4971 15.6006 L10.7998 15.6006 C11.2969 15.6006 11.7002 15.1973 11.7002 14.7002 C11.7002 14.2031 11.2969 13.7998 10.7998 13.7998 L10.4971 13.7998 C10.3051 13.7998 10.1625 13.6219 10.2041 13.4346 L10.7549 10.9561 C11.0462 9.64473 10.0473 8.40063 8.7041 8.40039 L8.40039 8.40039 Z` +
    dot
    `M9.60059 3.60059 C8.93797 3.60059 8.4006 4.13724 8.40039 4.7998 C8.40039 5.46255 8.93784 6 9.60059 6 C10.2631 5.99979 10.7998 5.46242 10.7998 4.7998 C10.7996 4.13737 10.263 3.6008 9.60059 3.60059 Z`
  - **XLogoIconShape** 24×24 · eoFill (diagonal negative space) · body
    `M2.04884 2.99998 C2.56264 3.0194 3.15765 3.00601 3.67534 3.00604 L6.61054 3.00648 L7.71207 3.00668 C7.87821 3.00701 8.30302 2.97093 8.40303 3.09686 C8.55282 3.28549 8.70297 3.49232 8.84801 3.68654 L9.65723 4.75478 L12.6829 8.75276 C13.0949 8.25987 13.5539 7.75459 13.9789 7.26891 L16.3849 4.52022 L17.22 3.56247 C17.3089 3.45961 17.6275 3.08207 17.7133 3.01931 C18.0051 3.00093 18.3536 3.00612 18.6492 3.00601 L20.044 3.00637 C20.2593 3.00657 20.5589 3.01712 20.7653 3.0043 C20.6321 3.18495 20.3648 3.47119 20.2121 3.64239 L19.5187 4.43343 L16.4472 7.94393 L14.7303 9.90476 C14.6071 10.0451 14.2046 10.5298 14.0876 10.6206 C14.2763 10.8475 14.4966 11.154 14.6768 11.3921 L15.8798 12.9852 L20.0457 18.4922 L21.3549 20.2225 C21.4662 20.3692 21.8405 20.8832 21.9511 20.9879 C21.6858 20.9691 21.2256 20.9837 20.9448 20.9843 L17.6066 20.9845 L16.5356 20.9847 C16.2893 20.9847 16.0329 20.9903 15.7882 20.9722 C15.7086 20.8881 15.5766 20.7044 15.5031 20.6084 L14.9583 19.8942 L13.1037 17.4696 L11.6707 15.5961 L11.2545 15.0554 C11.1721 14.9495 11.06 14.8162 10.9928 14.7047 C10.5467 15.2391 10.047 15.7859 9.58606 16.3127 L7.19988 19.0397 L6.15709 20.2308 C6.02005 20.3896 5.63328 20.8514 5.49177 20.9727 C5.25292 20.9925 4.92576 20.9842 4.68283 20.9842 L3.28032 20.9849 C2.99839 20.9856 2.68627 20.9804 2.40768 21 C3.01739 20.3387 3.61301 19.6337 4.20588 18.9552 L7.78715 14.8673 C8.37134 14.1997 8.97144 13.4872 9.56843 12.8355 C9.49962 12.7701 9.18462 12.3497 9.11427 12.2586 L7.98974 10.7872 L3.65727 5.12077 L2.50051 3.60831 C2.42919 3.5145 2.0689 3.07186 2.04884 2.99998 Z` +
    cutout
    `M16.6441 19.1485 C17.028 19.1624 17.4482 19.1136 17.8369 19.1337 C17.9771 19.141 18.1291 19.1222 18.2691 19.1405 L18.2805 19.1258 C18.22 19.0085 18.0862 18.8527 18.0021 18.7419 L17.5387 18.1266 L15.7169 15.7192 L9.62381 7.66426 L7.99536 5.51178 C7.87386 5.35274 7.75396 5.19247 7.63569 5.03102 C7.59357 4.97354 7.49078 4.82822 7.44983 4.78146 C7.40274 4.72767 7.04774 4.74686 6.96907 4.7477 C6.68086 4.7499 6.39263 4.75037 6.10441 4.74911 C5.98999 4.74926 5.74449 4.75868 5.64721 4.74546 C5.64594 4.75505 5.64469 4.76466 5.64342 4.77426 C5.84297 5.04811 6.12397 5.41173 6.3219 5.66973 L13.6522 15.2519 L15.6057 17.8034 L16.2299 18.6213 C16.3434 18.7717 16.519 19.0225 16.6441 19.1485 Z`
  - **BugFillIconShape** 24×24 · fill · body
    `M6.05636 8.30049 C6.11995 8.19854 6.18609 8.09835 6.25469 8 L17.7453 8 C17.8139 8.09835 17.88 8.19854 17.9436 8.30049 L19.9641 7.13397 L20.9641 8.86602 L18.7512 10.1436 C18.9134 10.7348 19 11.3573 19 12 L19 13 L22 13 L22 15 L19 15 C19 15.9534 18.8094 16.8623 18.4642 17.6907 L20.9641 19.134 L19.9641 20.866 L17.4383 19.4077 C16.3533 20.7447 14.7853 21.6737 13 21.9291 L13 14 L11 14 L11 21.9291 C9.21467 21.6737 7.64665 20.7447 6.56171 19.4077 L4.0359 20.866 L3.0359 19.134 L5.5358 17.6907 C5.19061 16.8623 5 15.9534 5 15 L2 15 L2 13 L5 13 L5 12 C5 11.3573 5.08661 10.7348 5.2488 10.1436 L3.0359 8.86602 L4.0359 7.13397 L6.05636 8.30049 Z` +
    head `M8 6 C8 3.79086 9.79086 2 12 2 C14.2091 2 16 3.79086 16 6 L8 6 Z`
  - **VipDiamondFillIconShape** 24×24 · fill ·
    `M4.87759 3.00275 L19.1319 3.00275 C19.4518 3.00275 19.7524 3.15583 19.9406 3.41457 L23.7634 8.67097 C23.9037 8.86385 23.8882 9.12895 23.7265 9.30419 L12.3721 21.6047 C12.1848 21.8076 11.8685 21.8203 11.6656 21.633 C11.6558 21.6239 11.6464 21.6145 11.6373 21.6047 L0.282992 9.30419 C0.121226 9.12895 0.10575 8.86385 0.246026 8.67097 L4.06886 3.41457 C4.25704 3.15583 4.55766 3.00275 4.87759 3.00275 Z`
  - **ShareBoxLineIconShape** 16×16 · fill · box
    `M6.66667 2 L6.66667 3.33333 L3.33333 3.33333 L3.33333 12.6667 L12.6667 12.6667 L12.6667 9.33333 L14 9.33333 L14 13.3333 C14 13.7015 13.7015 14 13.3333 14 L2.66667 14 C2.29848 14 2 13.7015 2 13.3333 L2 2.66667 C2 2.29848 2.29848 2 2.66667 2 L6.66667 2 Z` +
    arrow
    `M11.7239 3.33333 L8.66667 3.33333 L8.66667 2 L14 2 L14 7.33333 L12.6667 7.33333 L12.6667 4.27614 L8 8.9428 L7.0572 8 L11.7239 3.33333 Z`
  - **ChainLinkIconShape** 19.6569×19.6568 · fill · top-right arm
    `M16.1924 13.3639 L14.7782 11.9497 L16.1924 10.5355 C18.145 8.58293 18.145 5.41709 16.1924 3.46447 C14.2398 1.51184 11.0739 1.51184 9.12131 3.46447 L7.7071 4.87868 L6.29289 3.46447 L7.7071 2.05025 C10.4408 -0.683417 14.8729 -0.683417 17.6066 2.05025 C20.3403 4.78392 20.3403 9.21603 17.6066 11.9497 L16.1924 13.3639 Z` +
    bottom-left arm
    `M13.3639 16.1924 L11.9497 17.6066 C9.21611 20.3402 4.78392 20.3402 2.05025 17.6066 C-0.683417 14.8729 -0.683417 10.4407 2.05025 7.70711 L3.46446 6.29289 L4.87868 7.70711 L3.46446 9.12133 C1.51184 11.0739 1.51184 14.2397 3.46446 16.1924 C5.41708 18.145 8.58291 18.145 10.5355 16.1924 L11.9497 14.7781 L13.3639 16.1924 Z` +
    connector `M12.6568 5.58579 L14.0711 7 L7 14.071 L5.58578 12.6568 L12.6568 5.58579 Z`
  - **BankFillIconShape** 16.6667×16.6667 · eoFill (pediment window = hole) · base
    `M0 15 H16.6667 V16.6667 H0 Z`; 4 columns y 8.33333→14.1667, x-ranges [1.66667,3.33333]
    [5.83333,7.5] [9.16667,10.8333] [13.3333,15]; roof
    `M0 4.16667 L8.33333 0 L16.6667 4.16667 L16.6667 7.5 L0 7.5 Z`; window circle cx 8.33333 cy
    4.16667 r ≈0.8333.
  - **MailLineIconShape** 20×18 · eoFill · outer
    `M1 0 L19 0 C19.5523 0 20 0.44772 20 1 L20 17 C20 17.5523 19.5523 18 19 18 L1 18 C0.44772 18 0 17.5523 0 17 L0 1 C0 0.44772 0.44772 0 1 0 Z` +
    body cutout `M18 4.23792 L10.0718 11.338 L2 4.21594 L2 16 L18 16 L18 4.23792 Z` + flap V
    `M2.51146 2 L10.0619 8.662 L17.501 2 L2.51146 2 Z`
  - **ChevronRightIconShape** 4.74986×7.99986 · fill ·
    `M0.21967 0.21967 C0.512563 -0.073223 0.987324 -0.073223 1.28022 0.21967 L4.53022 3.46967 C4.82305 3.76257 4.82309 4.23734 4.53022 4.53022 L1.28022 7.78022 C0.987342 8.07309 0.512568 8.07305 0.21967 7.78022 C-0.073223 7.48732 -0.073223 7.01256 0.21967 6.71967 L2.9394 3.99994 L0.21967 1.28022 C-0.073223 0.987324 -0.073223 0.512563 0.21967 0.21967 Z`
  - **ShareForwardFillIconShape** 12×12 · fill ·
    `M6.5 7 L5.5 7 C3.77101 7 2.26977 7.9751 1.51619 9.40535 C1.50546 9.27165 1.5 9.13645 1.5 9 C1.5 6.2386 3.73858 4 6.5 4 L6.5 1.5 L11.5 5.5 L6.5 9.5 L6.5 7 Z`
    (mirror with scaleX(−1) for left-facing "You receive").
  - **ShareActionIconShape** 18.3179×18.3179 · fill · tray
    `M3.05298 14.5014 L15.2649 14.5014 L15.2649 10.6852 L16.7914 10.6852 L16.7914 15.2647 C16.7914 15.6862 16.4497 16.0279 16.0282 16.0279 L2.28974 16.0279 C1.86821 16.0279 1.52649 15.6862 1.52649 15.2647 L1.52649 10.6852 L3.05298 10.6852 L3.05298 14.5014 Z` +
    arrow
    `M12.3429 5.34249 L9.32824 2.32787 L10.4076 1.24847 L15.2649 6.10574 L10.4076 10.963 L9.32824 9.88365 L12.3429 6.86898 L3.81623 6.86898 L3.81623 5.34249 L12.3429 5.34249 Z`
  - **MicroDoubleCheckIconShape** 14×14 · fill · check 1
    `M7.55551 4.84156 C7.71641 4.60082 8.04199 4.53555 8.28305 4.69606 C8.5243 4.85689 8.58939 5.18332 8.42855 5.42457 L4.92855 10.6746 C4.84131 10.8053 4.70021 10.8905 4.54379 10.906 C4.38736 10.9215 4.23214 10.8657 4.12094 10.7546 L2.02035 8.65406 C1.81576 8.44904 1.81556 8.11678 2.02035 7.91188 C2.22538 7.70685 2.55849 7.70685 2.76352 7.91188 L4.41 9.55934 L7.55551 4.84156 Z` +
    check 2 (same geometry shifted +3.7335 x)
    `M11.289 4.84154 C11.4499 4.60081 11.7755 4.53549 12.0165 4.69604 C12.2578 4.85687 12.3229 5.1833 12.162 5.42455 L8.66202 10.6746 C8.5748 10.8053 8.43366 10.8905 8.27726 10.906 C8.12084 10.9215 7.96561 10.8657 7.8544 10.7546 L5.75382 8.65404 C5.54917 8.44901 5.54897 8.11677 5.75382 7.91186 C5.95884 7.70683 6.29196 7.70683 6.49698 7.91186 L8.14347 9.55932 L11.289 4.84154 Z`
  - **WithdrawTrayIconShape** 12×12 · fill · tray identical to DepositTray; arrow (up, out of tray)
    `M7 4.5 L7 7.5 L5 7.5 L5 4.5 L2.5 4.5 L6 1 L9.5 4.5 Z`
  - **UserSearchLineIconShape** 18.9497×21.9497 · eoFill (head + magnifier inner circles = holes) ·
    shoulder crescent `M8 13 L8 15 C4.68629 15 2 17.6863 2 21 L0 21 C0 16.5817 3.58172 13 8 13 Z` +
    head outer
    `M8 12 C4.685 12 2 9.315 2 6 C2 2.685 4.685 0 8 0 C11.315 0 14 2.685 14 6 C14 9.315 11.315 12 8 12 Z` +
    head inner
    `M8 10 C10.21 10 12 8.21 12 6 C12 3.79 10.21 2 8 2 C5.79 2 4 3.79 4 6 C4 8.21 5.79 10 8 10 Z` +
    magnifier outer/handle
    `M17.4462 19.032 L18.9497 20.5355 L17.5355 21.9497 L16.032 20.4462 C15.4365 20.7981 14.7418 21 14 21 C11.7909 21 10 19.2091 10 17 C10 14.7909 11.7909 13 14 13 C16.2091 13 18 14.7909 18 17 C18 17.7418 17.7981 18.4365 17.4462 19.032 Z` +
    magnifier inner
    `M14 19 C15.1046 19 16 18.1046 16 17 C16 15.8954 15.1046 15 14 15 C12.8954 15 12 15.8954 12 17 C12 18.1046 12.8954 19 14 19 Z`
  - **ContactsPersonShape** 80.41×80.41 · stroked (white, consumer sets width); shoulders path
    intentionally open at bottom · shoulders
    `M71.7309 80.4099 L71.7309 69.1306 C71.7309 66.693 71.1295 64.4944 69.9067 62.5267 C68.6839 60.5551 67.0269 59.0934 64.9199 58.1175 C60.1203 55.9029 55.8146 54.3097 51.9949 53.3339 C48.2229 52.366 44.3036 51.8801 40.2528 51.8721 C40.221 51.8721 40.205 51.8721 40.205 51.8721 C40.1891 51.8721 40.1732 51.8721 40.1572 51.8721 C36.1065 51.8801 32.1872 52.366 28.4152 53.3339 C24.5955 54.3097 20.2858 55.9029 15.4902 58.1175 C13.3832 59.0934 11.7262 60.5551 10.5034 62.5267 C9.28064 64.4984 8.6792 66.693 8.6792 69.1306 L8.6792 80.4099` +
    head = full circle cx 40.205 cy 30.1505 r 15.9322.
  - **InvoiceDocBodyShape** 89.3564×107.512 · fill white@10% (per doc) ·
    `M62.3411 0 L4.64917 0 C2.07804 0 0 1.75871 0 3.94989 L0 103.562 C0 105.753 2.07804 107.512 4.64917 107.512 L84.7065 107.512 C87.2776 107.512 89.3556 105.753 89.3556 103.562 L89.3556 22.1136 L62.3411 0 Z`
  - **InvoiceDocFoldShape** same 89.3564×107.512 box · fill purple→blue gradient (per doc) ·
    `M62.3418 0 L62.3418 19.144 C62.3418 20.7873 63.962 22.1136 65.9696 22.1136 L89.3563 22.1136 L62.3418 0 Z`
  - **InvoiceLinesShape** 71.9797×21.1809 · stroked white, round caps · three horizontal lines from
    x 71.545 to x 0.434693 at y = 20.7462, 10.5906, 0.434693.
  - **DollarSignShape** 40.7818×40.7818 · stroked white, round caps/joins · S-curve (open)
    `M15.0814 25.6573 C15.9251 27.6821 17.9258 29.0802 20.264 29.0802 C23.3736 29.0802 25.8805 27.7785 25.8805 24.669 C25.8805 24.669 26.0251 20.6193 19.9747 20.6193 C14.3342 20.6193 14.6475 16.2081 14.6475 16.2081 C14.6475 13.0986 17.1545 11.7005 20.264 11.7005 C22.6022 11.7005 24.6029 13.1227 25.4466 15.1234` +
    bottom tick `M20.2644 29.0812 L20.2644 31.3712` + top tick `M20.2644 9.41243 L20.2644 11.7024`.
- metrics: each shape scales uniformly per-axis to its frame (sx = w/viewBoxW, sy = h/viewBoxH —
  non-uniform frames stretch); ReceiveIconShape additionally re-origins to its natural bounds.
- colors: none intrinsic; consumers fill/stroke (e.g. BackArrowShape filled white at 13×11.25 in
  sheet headers; MicroDoubleCheck default #56E79D).
- typography: none.
- props/variants: TopRoundedRectangle(radius:); all others parameterless.
- states: none.
- notes: shapes documented as eoFill (Gift, Admin, Mail, UploadCloud, Key2, Spam2, MiniLock,
  SolidBell, MiniInfoCircle, XLogo, Bank, MailLine, UserSearchLine) must be rendered with
  `fill-rule="evenodd"` in SVG; the rest rely on subpath winding under nonzero. Sources: Streamline
  Remix + Figma traces (nodes noted in file comments).
