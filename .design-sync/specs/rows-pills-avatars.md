## StoryRingAvatar
- purpose: Circular initial avatar with an outer "story" ring and optional top-right notification dot.
- anatomy: ZStack(alignment: .topTrailing) → outer stroked Circle (ring) with an overlaid inner filled gradient Circle containing a centered initial Text; conditional notification-dot Circle at top-trailing.
- metrics: `size` default 48; `ringWidth` default 2; `ringGap` default 2; outerSize = size + (ringWidth + ringGap) * 2 (default 56); inner circle = size × size; initial font size = size * 0.42 (semibold system); notification dot = max(6, size * 0.18) square (8.64 at size 48), dot stroke 1.5, dot offset x: 2, y: -2; whole view framed to outerSize.
- colors: ring = `unviewedRingColor` (default AppTheme.accentGold #EED04E) when `hasUnviewedStory`, else white; inner fill = LinearGradient #9907FF → #2E6DFE, topLeading → bottomTrailing (fixed, NOT per-contact); initial text white; notification dot fill default #F1F332, dot stroke AppTheme.surfaceDark #070707.
- typography: initial = system font, size * 0.42, weight .semibold, uppercased first character of `name`.
- props/variants: `name: String`, `size = 48`, `ringWidth = 2`, `ringGap = 2`, `hasUnviewedStory = true`, `showNotificationDot = false`, `notificationDotColor = #F1F332`, `unviewedRingColor = accentGold` (Home top bar overrides with #A000FF).
- states: ring color animates .easeInOut(duration: 0.25) on `hasUnviewedStory` change (animation-only; no pressed state — not a button).
- icons: none.
- notes: ring is `strokeBorder` (stroke drawn inward from outerSize); gap between ring and avatar comes from the size difference, not padding. Cross-file dep: AppTheme.

## StatusPill
- purpose: Flat status tag — small `[icon] [label]` pill with translucent white background, for prominent state indication (Successful / Unclaimed / You owe / Unverified).
- anatomy: HStack(spacing: 4) → optional SF Symbol Image then label Text; background RoundedRectangle.
- metrics: HStack spacing 4; padding horizontal 8, vertical 4; background corner radius 4 (RoundedRectangle, not capsule); no fixed height/width.
- colors: fill Color.white.opacity(0.1); `labelColor` default .white; `iconColor` default .white. Preview usages: check icon accentGreen #56E79D, clock icon accentGold #EED04E, "You owe" label+icon accentPink #FE708B.
- typography: icon font = .appCaptionMedium (Inter 12 medium); label = .appBodyMedium (Inter 14 medium).
- props/variants: `label: String`, `icon: String? = nil` (nil → label-only pill, e.g. "Unverified"), `labelColor`, `iconColor`.
- states: none (static).
- icons: caller-supplied SF Symbol; seen in previews: "checkmark.circle.fill", "clock.fill", "exclamationmark.circle.fill".
- notes: explicitly distinct from LiquidGlassPill (that is a Capsule with glass effect and 10pt labels; this is flat, 4pt-radius rect, 14pt label).

## ActivityListRow
- purpose: Activity-feed transaction row card: avatar + counterparty + timestamp on the left, amount + status badge on the right, optional action-button row beneath.
- anatomy: VStack(spacing: 12) → topRow, then actionRow if `transaction.actions` non-empty; all wrapped in padded rounded card. topRow = HStack(spacing: 8): avatar (44×44) | VStack(alignment: .leading, spacing: 4) [HStack(spacing: 8): counterparty Text + optional badge Text; timestamp line] | Spacer(minLength: 12) | VStack(alignment: .trailing, spacing: 4) [amount Text; optional StatusBadgeView]. actionRow = HStack(spacing: 12) of equal-width capsule buttons.
- metrics: card padding 12 all sides; card corner radius 12; card stroke 1 (strokeBorder); avatar frame 44×44; inner VStack spacings 4; name-row spacing 8; action buttons: height 38, maxWidth .infinity, internal HStack spacing 8, share icon 16×16; glyph icons inside avatar (link/wallet) 20×20.
- colors: card fill Color.white.opacity(0.05); card border Color.white.opacity(0.1); counterparty AppTheme.primaryText #FDFDFD; counterpartyBadge AppTheme.accentGold #EED04E; timestamp AppTheme.secondaryText #BFC2D7; amount = accentGreen #56E79D if string has "+" prefix else primaryText (sign-driven, no per-kind map); neutral action = Capsule fill white@10% + strokeBorder white@10% width 1; gradient action = Capsule fill AppTheme.purpleCyanGradient (#A000FF→#0099FF leading→trailing); action label white; brand-gradient avatars fill purpleCyanGradient; avatar glyphs white.
- typography: counterparty and amount = .appCardTitleMedium; counterpartyBadge = .appCaptionMedium (Inter 12 medium); timestamp = .appCaption (Inter 12); action title = .appBodySemibold (Inter 14 semibold); brandGradientIcon SF symbol font = .appSectionHead (18).
- props/variants: takes `HomeTransaction`. Avatar variants (HomeTransactionAvatar): `.brandGradient` plain gradient circle; `.brandGradientIcon(systemName)` gradient circle + white SF symbol; `.image(assetName)` bundle image, fill, circle-clipped; `.contact(name, colors)` → GradientInitialAvatar(size: 44); `.linkGlyph` gradient circle + white ChainLinkIconShape 20×20; `.walletGlyph` gradient circle + template asset "icon-wallet-line" 20×20 white. statusBadge mapping from `phaseLabel`: "Failed"→(Failed, .failed); "Cancelled"→(Cancelled, .cancelled); "Replaced"→(Replaced, .replaced); "Owes you"/"You owe"→(label, .request); "Pending"→(Pending, .pending); "Unclaimed"→(Unclaimed, .awaitingClaim); "Claimed"/"Complete"→nil (no badge); "Refunded"→(Refunded, .cancelled); "Expired"→(Expired, .failed); other labels fall through. Then: kind == .incomingRequest → ("You owe", .request); `pending == true` → ("Pending", .pending); else nil. Action style enum: .neutral, .gradient.
- states: action buttons use ScaleButtonStyle (pressed scale, cross-file); row itself not tappable here.
- icons: SF symbols via `.brandGradientIcon`; custom Shapes ChainLinkIconShape, ShareActionIconShape (share action leading glyph, when `action.icon == "share"`); asset image "icon-wallet-line".
- notes: cross-file deps: TimestampDisplay.rowLabel(for:), GradientInitialAvatar, ScaleButtonStyle, NativeUIBundle, custom icon Shapes, AppTheme.

## StatusBadgeView (in ActivityListRow.swift)
- purpose: Small colored pill under the row amount conveying status (Pending / Unclaimed / You owe / Failed / Cancelled / Replaced).
- anatomy: HStack(spacing: 4) → label Text, then ClockIconShape if style shows clock; Capsule background.
- metrics: HStack spacing 4; padding horizontal 8, vertical 2; clock icon 12×12; shadow radius 5.
- colors: fill = Capsule with `color.opacity(0.03)`; label + clock in `color`; color per style: .pending → #EE9B4E (orange, raw hex, not a token); .awaitingClaim / .request → accentGold #EED04E; .failed → accentPink #FE708B; .cancelled / .replaced → secondaryText #BFC2D7. Shadow .black.opacity(0.1), radius 5.
- typography: label = .appMicro (11).
- props/variants: `label: String`, `style: StatusBadgeStyle`; StatusBadgeStyle enum cases: pending, awaitingClaim, request (all with clock glyph); failed, cancelled, replaced (text-only).
- states: none.
- icons: ClockIconShape (custom Shape, cross-file) filled with FillStyle(eoFill: true).
- notes: fill is extremely subtle (3% of the status color).

## TwoPartyAmountCard
- purpose: Amount-entry card for send/request flows: role chip + optional balance on top, person (avatar/name/handle) + injected amount view below; corner style supports stacking two cards with a 4pt seam.
- anatomy: VStack(alignment: .leading, spacing: 12) → chipRow (HStack: LiquidGlassPill | Spacer | optional balance HStack(spacing: 2) of "Balance:" + value) → person row HStack(spacing: 8): GradientInitialAvatar | VStack(alignment: .leading, spacing: 0) [name; handle] | Spacer(minLength: 0) | amount() slot; person row frame height 40.
- metrics: outer padding 16; VStack spacing 12; person HStack spacing 8, height 40; avatar size 32; name/handle VStack spacing 0; balance inner spacing 2; corner radii (iOS 16+ UnevenRoundedRectangle, .continuous): .roundedTop = topLeading 12, topTrailing 12, bottomLeading 4, bottomTrailing 4; .roundedBottom = topLeading 4, topTrailing 4, bottomLeading 12, bottomTrailing 12; .allRounded = 12 all; pre-iOS-16 fallback RoundedRectangle 12 (allRounded) or 8 (stacked); shadow radius 22.4, x 0, y 0; stacked pairs separated by 4pt (preview VStack spacing 4). Chip params passed to LiquidGlassPill: labelTracking -0.11, shadowRadius 10.9. Balance tracking -0.132 on both texts. Name tracking 0.3.
- colors: card fill Color.white.opacity(0.1); shadow .black.opacity(0.05); name AppTheme.primaryText #FDFDFD; handle + balance AppTheme.secondaryText #BFC2D7.
- typography: name = .appCardTitle (Sen 16 semibold) with tracking 0.3; handle = .appCaptionMedium (12); balance = .appCaptionMedium; amount slot is caller-supplied (previews use .appCardTitle, primaryText).
- props/variants: `role: TwoPartyAmountChipRole`, `person: TwoPartyAmountPerson` (name, handle, avatarColors: [Color], ringed: Bool = false), `balance: Double? = nil` (nil hides row), `cornerStyle: CornerStyle = .allRounded` (.roundedTop / .roundedBottom / .allRounded), `amount: () -> Amount` ViewBuilder. TwoPartyAmountChipRole cases: .youSend label "You send" icon "arrowshape.right.fill"; .receive "Receive" "arrowshape.left.fill"; .send "Send" "arrowshape.right.fill"; .youRequest "You request" "arrowshape.left.fill".
- states: none.
- icons: chip SF symbols "arrowshape.right.fill" / "arrowshape.left.fill" (via LiquidGlassPill).
- notes: balance formatted as currency "$", 0 fraction digits when whole else 2. Cross-file deps: LiquidGlassPill, GradientInitialAvatar, AppTheme.

## TransactionKindChip
- purpose: Tiny liquid-glass capsule identifying transaction direction/kind (Received / You sent / Deposit / Withdrawal / You owe / Owes you / You send).
- anatomy: HStack(spacing: 4) of icon + label, order controlled by `iconLeading`; wrapped in LiquidGlassCapsuleModifier.
- metrics: HStack spacing 4; padding horizontal 8, vertical 2; SF symbol icon font size 9 weight .medium; custom tray icon shapes 12×12; shadow radius 4.
- colors: shadow .black.opacity(0.1). Neutral kinds: foreground .white, tint nil, tintOpacity 0, fallbackFill white@3%. Gold kinds: foreground accentGold #EED04E, tint accentGold, tintOpacity 0.18, fallbackFill gold@8%.
- typography: label = .appMicro (11).
- props/variants: `kind: HomeTransactionKind`. Full case table — .received: "Received", sfSymbol "arrowshape.turn.up.left.fill", iconLeading true, white/neutral. .deposit: "Deposit", DepositTrayIconShape, icon trailing, white/neutral. .sent: "You sent", "arrowshape.turn.up.right.fill", trailing, white/neutral. .withdraw: "Withdrawal", WithdrawTrayIconShape, trailing, white/neutral. .incomingRequest: "You owe", "clock.fill", trailing, gold tinted. .outgoingRequest: "Owes you", "clock.fill", trailing, gold tinted. .outgoingLink: "You send", "arrowshape.turn.up.right.fill", trailing, gold tinted. (Only .received has leading icon.)
- states: none.
- icons: SF "arrowshape.turn.up.left.fill", "arrowshape.turn.up.right.fill", "clock.fill"; custom Shapes DepositTrayIconShape, WithdrawTrayIconShape (cross-file).
- notes: relies on LiquidGlassCapsuleModifier (cross-file — iOS 26 glass effect with capsule fallback fill + optional tint overlay + shadow).

## LiquidGlassPill
- purpose: Base liquid-glass capsule primitive `[icon] [label]` / `[label] [icon]` used by TransactionKindChip, chat bubbles, and amount cards.
- anatomy: HStack(spacing: 4) → iconSlot + labelView (order via `iconLeading`); LiquidGlassCapsuleModifier wrapper.
- metrics: defaults — labelFontSize 10, iconFontSize 9, horizontalPadding 8, verticalPadding 2, labelTracking 0, shadowRadius 4; HStack spacing 4.
- colors: defaults — foreground .white; tint nil, tintOpacity 0; fallbackFill white@3%; shadowColor black@10%. Gold variant example: foreground/tint accentGold, tintOpacity 0.18, fallbackFill gold@8%.
- typography: label = system font size `labelFontSize` weight .medium with `labelTracking`; icon = system size `iconFontSize` weight .medium.
- props/variants: `label: String`, `icon: String` (SF Symbol), `customIcon: AnyView? = nil` (takes precedence over `icon`; used for Figma-traced Shapes), `iconLeading = false`, `foreground = .white`, `tint: Color? = nil`, `tintOpacity = 0`, `fallbackFill = white@3%`, `labelFontSize = 10`, `labelTracking = 0`, `iconFontSize = 9`, `horizontalPadding = 8`, `verticalPadding = 2`, `shadowColor = black@10%`, `shadowRadius = 4`.
- states: none.
- icons: caller-supplied SF Symbol or custom AnyView.
- notes: LiquidGlassCapsuleModifier is a cross-file dep (glass effect on iOS 26, capsule with `fallbackColor` fill otherwise, optional tint overlay at `tintOpacity`, drop shadow).

## AmountChip / AmountChipRow
- purpose: Quick-fill amount button ("$10", "$25", …) in a row above the keyboard on amount-entry surfaces.
- anatomy: AmountChip = Button → Text label, maxWidth .infinity, vertical padding, capsule background (glass modifier or flat capsule). AmountChipRow = HStack(spacing: 8) of chips (ForEach over values).
- metrics: label vertical padding 12; maxWidth .infinity (chips share row width equally); row spacing 8.
- colors: text AppTheme.secondaryText #BFC2D7; glass variant fallbackFill Color.white.opacity(0.05); flat variant Capsule fill Color.white.opacity(0.06).
- typography: `.scaledSen(14, weight: .semibold, relativeTo: .body)` — Sen SemiBold 14, Dynamic-Type-scaled.
- props/variants: AmountChip: `value: Int` (renders "$\(value)"), `glass: Bool = true` (true → LiquidGlassCapsuleModifier; false → flat solid capsule for non-aurora surfaces), `action: () -> Void`. AmountChipRow: `values: [Int]`, `glass = true`, `onSelect: (Int) -> Void`.
- states: pressed → ScaleButtonStyle (cross-file).
- icons: none.
- notes: glass variant uses default modifier shadow; flat variant has no shadow.

## RoundedCornersShape
- purpose: Utility Shape rounding only selected corners (UIBezierPath byRoundingCorners wrapper).
- anatomy: single Shape; path = UIBezierPath(roundedRect:byRoundingCorners:cornerRadii:).
- metrics: `radius: CGFloat` applied as equal width/height corner radii.
- colors: none (shape only).
- typography: none.
- props/variants: `radius: CGFloat`, `corners: UIRectCorner` (any combination of .topLeft/.topRight/.bottomLeft/.bottomRight).
- states: none.
- icons: none.
- notes: CSS equivalent is per-corner border-radius.

## TransactionModels (HomeTransactionKind / HomeTransactionAvatar / TransactionRowAction / HomeTransaction)
- purpose: Data model driving ActivityListRow and TransactionKindChip appearance.
- anatomy: pure model file, no views.
- metrics: n/a.
- colors: `.contact` avatar carries `colors: [Color]` (from React via ContactStorage lookups).
- typography: n/a.
- props/variants: **HomeTransactionKind** (String raw): received, sent, deposit, withdraw, incomingRequest, outgoingRequest, outgoingLink — chip appearance per kind specced under TransactionKindChip; row status implications under ActivityListRow (`.incomingRequest` forces "You owe" badge). **HomeTransactionAvatar**: .brandGradient; .brandGradientIcon(systemName: String); .image(assetName: String); .contact(name: String, colors: [Color]); .linkGlyph (paylink rows, chain-link glyph); .walletGlyph (bridge rows, wallet glyph). **TransactionRowAction**: title: String; style: .neutral | .gradient; icon: String? = nil (only "share" today); onTap closure. **HomeTransaction**: id, counterparty, counterpartyBadge: String? (gold text next to name), timestamp: Date, amount: String (signed, built React-side; "+" prefix → green), kind, avatar (default .brandGradient), pending: Bool = false, phaseLabel: String? (values seen: Failed/Cancelled/Replaced/Owes you/You owe/Pending/Unclaimed/Claimed/Complete/Refunded/Expired plus bridge sublines), actions: [TransactionRowAction] = [], legKind: String = "send" ("send"|"cancel", routing only), canShowCancel: Bool = false (computed React-side).
- states: n/a.
- icons: n/a (glyph rendering lives in ActivityListRow).
- notes: appearance mapping is entirely in ActivityListRow/TransactionKindChip.

## SearchResultRow
- purpose: Tappable search-result row (title + subtitle) with a placeholder dot avatar, dark translucent card chrome.
- anatomy: Button → HStack(spacing: 14): ZStack avatar (outer circle + small inner dot) | VStack(alignment: .leading, spacing: 2) [title; subtitle] | Spacer.
- metrics: HStack spacing 14; avatar outer circle 40×40, inner dot 12×12; text VStack spacing 2; padding vertical 14, horizontal 14; corner radius 16 (stroke overlay + clip); stroke width 1.
- colors: avatar outer fill Color.white.opacity(0.1); inner dot AppTheme.cardGradientStart at opacity 0.6 (cross-file token, not in the provided list); row background Color.black.opacity(0.45); border Color.white.opacity(0.12); title .white; subtitle .white.opacity(0.6).
- typography: title = system 15 semibold; subtitle = .appBodySmall (Inter 13).
- props/variants: `title: String`, `subtitle: String`, `onTap: () -> Void`.
- states: Button with .plain button style (no scale effect).
- icons: none.
- notes: unusual in using black@45% background instead of the white@5% card token.

## SettingsRow (+ PencilIcon / ExternalLinkIcon / WarningDot / SeverityDots)
- purpose: The single settings/profile row: optional leading icon circle, label, spacer, arbitrary trailing view.
- anatomy: Button → HStack(spacing: 12): customIcon (AnyView) or IconCircle(systemName:) (cross-file) or nothing | label Text | Spacer | trailing() ViewBuilder; contentShape Rectangle.
- metrics: HStack spacing 12; minHeight 44; labelSize default 16.
- colors: label AppTheme.primaryText #FDFDFD, or .white.opacity(0.4) when `disabled`.
- typography: label = `.inter(labelSize, weight: .medium)` (Inter medium, default 16).
- props/variants: `icon: String? = nil` (nil drops the icon circle), `customIcon: AnyView? = nil` (precedence over icon; wrap in IconCircleChrome), `label: String`, `labelSize: CGFloat = 16`, `disabled: Bool = false` (dims label, blocks tap), `onTap: (() -> Void)? = nil`, `trailing` ViewBuilder (RowChevron, Toggle, value Text, pill, etc.).
- states: disabled dims label to white@40% and disables button; PlainButtonStyle (no visual press effect); accessibility children combined.
- icons: SF symbol via IconCircle (cross-file). Helper glyphs in this file — **PencilIcon**: SF "pencil", system 13 semibold, secondaryText #BFC2D7. **ExternalLinkIcon**: ShareBoxLineIconShape (custom, traced from Figma 16×16 viewBox) filled white@70%, frame 16×16. **WarningDot**: Spam2FillIconShape filled #E6657E, 24×24. **SeverityDots**: HStack(spacing: 3) of 3 Capsules, each 3×12, fill #FF6B6B, trailing padding 6.
- notes: cross-file deps: IconCircle, IconCircleChrome, RowChevron, ShareBoxLineIconShape, Spam2FillIconShape, `.inter` font helper.

## ContactRowView
- purpose: Contact list row: gradient initial avatar, bold @handle (or L1 label) with gradient text, muted subtitle, trailing chevron.
- anatomy: HStack(spacing: 12): GradientInitialAvatar | VStack(alignment: .leading, spacing: 2) [TitleGradientText title; subtitle Text] | Spacer | ChevronRightIconShape.
- metrics: HStack spacing 12; avatar size 44; text VStack spacing 2; chevron frame 7×12; row vertical padding 4; contentShape Rectangle (full-width hit area).
- colors: title = TitleGradientText (cross-file; applies AppTheme.titleTextGradient white→#CACACA); subtitle secondaryText #BFC2D7; chevron fill white@50%; avatar colors = `avatarColors` or AvatarPalette.colors(forKey: tag.contactColorKey).
- typography: title font = system 16 medium (passed into TitleGradientText); subtitle = .appCaption (Inter 12).
- props/variants: `tag: String` (any handle form or truncated L1 address); `name: String? = nil` (L1 wallet label); `isL1: Bool = false`; `avatarColors: [Color]? = nil`. Derived: L2 → title = `tag.asAtHandle` ("@cyphergirl"), subtitle "zk.money", initial from handle sans "@". L1 with real label (isUserWalletLabel) → title = name, subtitle = tag (address), initial from name. L1 without label → title = tag (raw truncated address), subtitle "Ethereum wallet", initial from tag.
- states: none in this view (tap handled by parent via contentShape).
- icons: ChevronRightIconShape (custom Shape, cross-file).
- notes: deterministic per-tag avatar gradient keeps identity consistent with chat header (see AvatarPalette).

## PaymentMethodRow file (ChevronRight / ListRow / MethodIcon / DimMethodIcon / DimMethodIconChrome / ComingSoonPill / PaymentCard)
- purpose: Building blocks for payment-method picker rows: leading icon + title/subtitle + trailing chrome, plus card wrapper and "Coming soon" treatment.
- anatomy: **ChevronRight**: single SF "chevron.right" Image. **ListRow**: HStack(spacing: 12): leading() | VStack(alignment: .leading, spacing: 4) [title; subtitle] | Spacer(minLength: 8) | trailing() inline when `floatingTrailing == false`; when true, trailing() renders as `.overlay(alignment: .topTrailing)` instead (badge floats top-right, subtitle gets full width). **MethodIcon**: ZStack content in 44×44 circle. **DimMethodIcon/DimMethodIconChrome**: 44×44 ZStack with liquid-glass circle. **ComingSoonPill**: Text in gradient Capsule. **PaymentCard**: content with padding, then `.cardContainer()` (cross-file — white@5% fill, 12pt radius per doc comment).
- metrics: ListRow HStack spacing 12, text VStack spacing 4, Spacer minLength 8; MethodIcon 44×44, shadow radius 8.6 x 0 y 0; DimMethodIcon frame 44×44, default SF size 18 weight .medium, glass shadow radius 8.6; ComingSoonPill padding horizontal 6, vertical 2; PaymentCard: `.padding(.vertical, 4)` + `.padding(12)` then cardContainer (doc: white@5%, 12pt corner radius, 12pt padding, 4pt vertical inset).
- colors: ChevronRight white@50%; ListRow title = AppTheme.titleTextGradient (foregroundStyle) when enabled, #565656 when disabled; subtitle secondaryText #BFC2D7 enabled, #565656 disabled; MethodIcon circle fill Color.white.opacity(0.2), shadow black@10%; DimMethodIconChrome fallbackColor white@3%, shadow black@10%, dim icon color #565656; ComingSoonPill fill AppTheme.purpleCyanGradient (#A000FF→#0099FF), text white.
- typography: ChevronRight font .appCaptionMedium (12 medium); ListRow title .appCardTitleMedium; subtitle .appCaption (12); ComingSoonPill .appCaptionMedium; MethodIcon preview content SF at system 18 semibold white.
- props/variants: ListRow: `title`, `subtitle`, `disabled = false` (dims title/subtitle to #565656 and drops the title gradient), `floatingTrailing = false` (badge floats top-trailing), `leading`/`trailing` ViewBuilders. DimMethodIcon: `systemName`, `size = 18`. Others prop-free.
- states: none (rows here are not Buttons; tap handled by parents).
- icons: SF "chevron.right"; previews use "at", "message.fill"; DimMethodIconChrome hosts custom Shapes.
- notes: cross-file deps: LiquidGlassCircleModifier, `.cardContainer()`, AppTheme.titleTextGradient/purpleCyanGradient.

## AvatarHeaderView
- purpose: Profile-header block: 100pt gradient avatar with optional name/tag content and optional edit-avatar overlay button.
- anatomy: HStack(spacing: 16): avatarStack (ZStack .bottomTrailing: bordered gradient circle + person icon; optional edit button) | optional nameAndTagStack (VStack .leading spacing 8: either claimed stack or claim-CTA button) | Spacer(minLength: 0). Claimed stack: HStack(spacing: 4) ["Private Money" + gold seal icon]; HStack(spacing: 4) [tag pill + optional QR button].
- metrics: avatar 100×100, white strokeBorder 2, person icon system 42 medium; edit button circle 32×32, offset x 4 y 4, shadow radius 8; name/tag VStack spacing 8; title HStack spacing 4; tag pill padding horizontal 8 vertical 4, corner radius 4; QR button padding 6, corner radius 5; claim CTA padding horizontal 16 vertical 8, Capsule.
- colors: avatar fill LinearGradient #7B3FFF → AppTheme.cyanAccent (cross-file token), topLeading→bottomTrailing; avatar border .white; person icon white@90%; edit button fill .white, its "photo" icon AppTheme.background #181818, shadow black@5%; "Private Money" .white; seal icon accentGold #EED04E; tag pill text .white on white@10%; QR icon .white on white@10%; claim CTA text .white on purpleCyanGradient.
- typography: "Private Money" system 26 semibold; seal icon font .appTitleSmall (20); "@tag" and QR icon .appCardTitleMedium; edit "photo" icon .appBodySemibold (14 semibold); claim CTA .appCardTitle (Sen 16 semibold).
- props/variants: `tag: String?` (nil/empty → "Claim your @tag" CTA instead of name+pill); `showNameAndTag: Bool` (false → avatar only); `showEditButton: Bool` (camera/photo overlay); `onTagAction: (() -> Void)?` (QR tap when claimed, claim tap when not; nil hides QR button and disables CTA); `onEditAvatarTap: (() -> Void)?`.
- states: edit, QR, and claim buttons use ScaleButtonStyle; claim CTA `.disabled` when onTagAction nil.
- icons: SF "person.fill", "photo", "checkmark.seal.fill", "qrcode".
- notes: avatar uses strokeBorder + background fill + clipShape(Circle()); accessibility labels "Profile avatar", "Edit avatar", "Show payment QR".

## GradientInitialAvatar
- purpose: General-purpose gradient circle avatar with centered uppercase initial; optional white "story" ring (current user).
- anatomy: ZStack: optional white strokeBorder ring Circle; gradient-filled Circle (padded inward when ringed) overlaid with initial Text; framed size×size.
- metrics: `size` required; ringWidth = size * 0.039; ringInset = ringed ? max(2, size * 0.05) : 0; inner circle padded by ringInset; fontSize = (size - ringInset * 2) * 0.42; used at sizes 32 (amount cards), 44 (rows), 64/80/96 (heroes/previews).
- colors: ring .white; fill LinearGradient(`colors`, topLeading→bottomTrailing); initial .white.
- typography: initial = system fontSize semibold, first character uppercased, "?" fallback for empty name.
- props/variants: `name: String`, `colors: [Color]`, `size: CGFloat`, `ringed: Bool = false`.
- states: none.
- icons: none.
- notes: unlike StoryRingAvatar, ring is white-only and gradient is caller-supplied; the gap between ring and disc comes from `padding(ringInset)` (so visible gap = ringInset − ringWidth).

## TxRaceTerminalPill
- purpose: Terminal-state banner for a cancel race (send screen + activity detail sheets): tinted rounded rect with icon, message, optional underlined trailing link.
- anatomy: HStack(alignment: .top, spacing: 8): SF icon | VStack(alignment: .leading, spacing: 4) [message Text; optional trailing link Button] | Spacer(minLength: 0); RoundedRectangle background.
- metrics: HStack spacing 8; inner VStack spacing 4; icon system 18 semibold; padding horizontal 12, vertical 10; corner radius 12; background fill opacity 0.15 of tint.
- colors: background = tint@15%; icon = tint; message = primaryText #FDFDFD; link text = accentAmber #F5A524 ("View tx"/"Retry") or accentPink #FE708B ("View details"), underlined. Tints per case below.
- typography: message = .appBody (Inter 14); links = .appCaptionMedium (12), `.underline()`.
- props/variants: `kind: TxRaceTerminalKind`, `onViewTx`, `onViewDetails`, `onRetry` (all optional; absent → link hidden), `originalStillPending: Bool = false` (gates Retry on submitRejectedOther). Full case table — **.cancelledLocal**: icon "checkmark.circle.fill", tint accentGreen #56E79D, "Cancelling… your inputs are kept". **.minedAsReplacement(kind:flow:)**: "checkmark.seal.fill", accentGreen, title per flow: .send "Payment cancelled" / .withdraw "Withdrawal cancelled" / .paylinkCreate "Paylink cancelled". **.minedAsOriginal(kind:flow:viewTxLink:)**: "exclamationmark.circle.fill", accentAmber #F5A524, text per flow: "Payment went through. Cancellation didn't make it in time." / "Withdrawal went through. …" / "Paylink was created. …"; trailing "View tx" amber underlined link (shown when onViewTx set; `.help(url)` when URL present). **.alreadyMinedSkip(kind:flow:)**: "info.circle.fill", accentAmber, "Payment was already sent." / "Withdrawal was already submitted." / "Paylink was already created.". **.bothFailed**: "exclamationmark.octagon.fill", accentPink #FE708B, "Something went wrong. Neither your payment nor the cancellation completed. No funds were moved." + "View details" pink underlined link. **.submitError(reason:)** — .submitRejectedOther ("submit-rejected-other"): "exclamationmark.triangle.fill", accentAmber, "Cancellation couldn't be submitted (network error). The payment may still go through." + "Retry" amber link only if originalStillPending && onRetry; .submitRejectedDuplicateNullifierUnknown ("submit-rejected-duplicate-nullifier-unknown"): "hourglass", accentBlueGrey #7AA8C7, "Cancellation conflicted with another tx. Checking outcome…"; .originalTxExpired ("original-tx-expired"): "xmark.octagon.fill", accentPink, "This payment expired before it could be processed. No funds moved."; nil reason: "exclamationmark.triangle.fill", accentPink, "Cancellation failed (network error).". **.stillPending**: "clock.fill", tint secondaryText #BFC2D7, "Still pending — check Activity later".
- states: link buttons .plain style; accessibility identifiers "tx-race-view-tx", "tx-race-view-details", "tx-race-retry".
- icons: SF "checkmark.circle.fill", "checkmark.seal.fill", "exclamationmark.circle.fill", "info.circle.fill", "exclamationmark.octagon.fill", "exclamationmark.triangle.fill", "hourglass", "xmark.octagon.fill", "clock.fill".
- notes: ActivityTxLegKind / ActivityTxFlowKind are cross-file types (flow cases used: .send, .withdraw, .paylinkCreate); static copy helpers `cancelledTitle(for:)`, `minedAsOriginalText(for:)`, `alreadyMinedText(for:)` are reusable outside the view.

## PaymentContact (+ ContactPayloadDTO, handle helpers, AvatarPalette)
- purpose: Contact identity model + deterministic avatar-gradient palette shared across contact surfaces.
- anatomy: model file; no views.
- metrics: n/a.
- colors: **AvatarPalette.pairs** (8 gradient pairs, index = deterministic hash of lowercased key): 0 #A000FF→#FE708B (purple→coral); 1 #A000FF→#0099FF (purple→cyan); 2 #0099FF→#56E79D (cyan→mint); 3 #FF7A00→#FE708B (orange→coral); 4 #EED04E→#FF7A00 (gold→orange); 5 #56E79D→#0099FF (mint→cyan); 6 #FE708B→#A000FF (coral→purple); 7 #9907FF→#2E6DFE (deep purple→deep blue). Hash: JS-style `h = (h << 5) - h + charCode` over UTF-16 units of lowercased key with 32-bit wrap; index = abs(h) % 8 — must be replicated exactly in JS (matches `src/utils/avatarColors.ts`).
- typography: n/a.
- props/variants: PaymentContact: id, name, tag, address?, addressKind ("ethereum-l1" → isL1Address), provenance?, avatarColors: [Color]. Derived: displayHandle = address (L1) or tag; hasUserLabel = L1 && isUserWalletLabel(name); handleName = label, else bold portion of splitContactHandle; handleSuffix = "" for L1 else domain suffix (".zk.money"). ContactPayloadDTO bridges from TS with `avatarColorHex: [String]`, addressKind default "aztec-l2". Helpers: `splitContactHandle` splits at first "."; `l1PlaceholderName = "External Wallet"`; `isUserWalletLabel` = trimmed non-empty and ≠ placeholder; `String.asAtHandle` → "@handle" (strips leading @, cuts at first dot, re-prefixes); `String.contactColorKey` → bare lowercased handle key.
- states: n/a.
- icons: n/a.
- notes: same tag must produce the same gradient on every surface/device — port the hash bit-exactly.

## ContactOption
- purpose: Minimal saved-contact payload for contact pickers (New Payment, Contacts).
- anatomy: model struct only.
- metrics: n/a.
- colors: none carried — rows derive gradients via AvatarPalette from `tag`.
- typography: n/a.
- props/variants: id: String, name: String, tag: String, address: String?, addressKind: String?.
- states: n/a.
- icons: n/a.
- notes: Identifiable + Hashable; decoding lives in bridge modules.

## ContactChatMessage (+ ContactChatMessageDTO)
- purpose: One chat-history row model; `role` selects the bubble treatment in ContactChatBubble (specced by another agent).
- anatomy: model file only.
- metrics: n/a.
- colors: appearance hints from doc comments — declinedRequest: left-aligned, strikethrough amount, "Rejected" pill; withdrawal: right-aligned gradient bubble; deposit: left-aligned white-10% bubble.
- typography: n/a.
- props/variants: fields: id, dateLabel (e.g. "03 February", drives date separators — consecutive equal labels group), timeLabel (e.g. "11:15" or "Pending"), amount (e.g. "+$25.23" / "-$23.57"), role. **Role** cases: incomingReceive(status), outgoingSend(status), outgoingRequest, incomingRequest, declinedRequest, withdrawal(status), deposit(status). **Status** cases: confirmed, pending, failed, cancelled. Wire strings (DTO role → Role): "received-confirmed|pending|failed|cancelled" → incomingReceive; "sent-…" → outgoingSend; "request-out" → outgoingRequest; "request-in" → incomingRequest; "request-declined" → declinedRequest; "withdrawal-…" → withdrawal; "deposit-…" → deposit; unknown → nil (row dropped).
- states: n/a.
- icons: n/a.
- notes: a fulfilled outgoing request maps to incomingReceive, not a separate role.
