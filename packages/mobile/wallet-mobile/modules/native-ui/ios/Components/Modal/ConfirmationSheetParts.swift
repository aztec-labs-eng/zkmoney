import SwiftUI

/// Shared building blocks for transaction-confirmation bottom sheets.

// MARK: - Shell

/// Standard confirmation sheet chrome: handle, header, body, and bottom action.
struct ConfirmationSheetShell<SheetContent: View, PrimaryAction: View>: View {
    let title: String
    var onClose: (() -> Void)?
    let accessibilityIdentifier: String
    let content: () -> SheetContent
    let primaryAction: () -> PrimaryAction

    init(
        title: String,
        onClose: (() -> Void)? = {},
        accessibilityIdentifier: String,
        @ViewBuilder content: @escaping () -> SheetContent,
        @ViewBuilder primaryAction: @escaping () -> PrimaryAction
    ) {
        self.title = title
        self.onClose = onClose
        self.accessibilityIdentifier = accessibilityIdentifier
        self.content = content
        self.primaryAction = primaryAction
    }

    var body: some View {
        VStack(spacing: 24) {
            SheetDragHandle(opacity: 0.35)
                .padding(.top, 16)

            ConfirmationSheetHeader(title: title, onClose: onClose)

            content()
                .padding(.top, 8)

            primaryAction()
        }
        .padding(.horizontal, 24)
        .padding(.bottom, 48)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .colorScheme(.dark)
        .accessibilityIdentifier(accessibilityIdentifier)
    }
}

// MARK: - Presentation

/// Fixed-height system sheet presentation used by native bottom sheets.
struct FixedHeightSheetPresentationModifier: ViewModifier {
    let height: CGFloat
    var interactiveDismissDisabled: Bool = false

    func body(content: Content) -> some View {
        if #available(iOS 16.4, *) {
            content
                .presentationDetents([.height(height)])
                .presentationDragIndicator(.hidden)
                .presentationCornerRadius(24)
                .presentationBackground(AppTheme.background)
                .interactiveDismissDisabled(interactiveDismissDisabled)
        } else if #available(iOS 16.0, *) {
            content
                .presentationDetents([.height(height)])
                .presentationDragIndicator(.hidden)
                .interactiveDismissDisabled(interactiveDismissDisabled)
        } else {
            content
                .interactiveDismissDisabled(interactiveDismissDisabled)
        }
    }
}

// MARK: - Header

/// Centered title + leading back button, sized for confirmation sheets. The
/// affordance dismisses the sheet (the param is still named `onClose`), but is
/// rendered as the app-wide back arrow so every sheet shares one navigation
/// affordance. Pass `onClose: nil` to hide it entirely (e.g. when the parent
/// flow is in a locked state that disallows dismissal).
struct ConfirmationSheetHeader: View {
    let title: String
    var onClose: (() -> Void)?

    init(title: String, onClose: (() -> Void)? = {}) {
        self.title = title
        self.onClose = onClose
    }

    var body: some View {
        ZStack {
            Text(title)
                .font(.appTitleSmall)
                .tracking(0.3)
                .foregroundColor(.white)

            if let onClose {
                HStack {
                    GlassCircleButton(action: onClose, accessibilityLabel: "Back") {
                        BackArrowShape()
                            .fill(Color.white)
                            .frame(width: 13, height: 11.25)
                    }
                    Spacer()
                }
            }
        }
    }
}

// MARK: - Section label

/// Small "From" / "To" caption used above party cards.
struct ConfirmationSheetSectionLabel: View {
    let text: String

    init(_ text: String) {
        self.text = text
    }

    var body: some View {
        Text(text)
            .font(.appCaptionMedium)
            .foregroundColor(AppTheme.secondaryText)
            .tracking(-0.132)
    }
}

// MARK: - Party card

/// Avatar + name + handle + trailing amount, in a 12pt-radius bordered card.
/// The avatar is a `@ViewBuilder` slot so callers pick the avatar treatment
/// (white-ringed, gradient-ringed, image, …).
struct ConfirmationSheetPartyCard<Avatar: View>: View {
    let name: String
    let handle: String
    let trailingText: String
    var nameBadge: String? = nil
    var trailingColor: Color = AppTheme.primaryText
    var trailingSubtitle: String? = nil
    var showsTrailingTokenIcon: Bool = false
    @ViewBuilder let avatar: () -> Avatar

    var body: some View {
        HStack(spacing: 8) {
            avatar()

            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 8) {
                    Text(name)
                        .font(.appCardTitle)
                        .tracking(0.3)
                        .foregroundStyle(AppTheme.titleTextGradient)

                    if let nameBadge {
                        Text(nameBadge)
                            .font(.appCaptionMedium)
                            .foregroundColor(Color(hex: "#72C3FF"))
                    }
                }
                Text(handle)
                    .font(.appCaptionMedium)
                    .foregroundColor(AppTheme.secondaryText)
            }

            Spacer(minLength: 8)

            VStack(alignment: .trailing, spacing: 0) {
                Text(trailingText)
                    .font(.appSectionHeadMedium)
                    .foregroundColor(trailingColor)

                if let trailingSubtitle {
                    HStack(spacing: 2) {
                        Text(trailingSubtitle)
                            .font(.appCaptionMedium)
                            .foregroundColor(AppTheme.secondaryText)

                        if showsTrailingTokenIcon {
                            Image("usdc-logo", bundle: NativeUIBundle.bundle)
                                .resizable()
                                .aspectRatio(contentMode: .fit)
                                .frame(width: 9.6, height: 9.6)
                                .clipShape(Circle())
                        }
                    }
                }
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity)
        .background(
            RoundedRectangle(cornerRadius: 12)
                .fill(Color.white.opacity(0.05))
                .overlay(
                    RoundedRectangle(cornerRadius: 12)
                        .strokeBorder(Color.white.opacity(0.1), lineWidth: 1)
                )
        )
    }
}

// MARK: - Detail row

/// 14pt `label : value` row used below the From/To block.
struct ConfirmationSheetDetailRow: View {
    let label: String
    let value: String

    var body: some View {
        HStack {
            Text(label)
                .font(.appBody)
                .foregroundColor(AppTheme.secondaryText)
            Spacer(minLength: 8)
            Text(value)
                .font(.appBodyMedium)
                .foregroundColor(.white)
                .multilineTextAlignment(.trailing)
        }
        .padding(.vertical, 4)
    }
}

// MARK: - Preview

#Preview("Header") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        ConfirmationSheetHeader(title: "Confirm send", onClose: { print("close_tapped") })
            .padding(20)
    }
}

#Preview("Section Label") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        VStack(alignment: .leading, spacing: 8) {
            ConfirmationSheetSectionLabel("From")
            ConfirmationSheetSectionLabel("To")
        }
        .padding(20)
    }
}

#Preview("Party Card") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        VStack(spacing: 12) {
            ConfirmationSheetPartyCard(
                name: "Honk",
                handle: "@honktheg00se",
                trailingText: "-$42.00",
                trailingSubtitle: "42.00",
                showsTrailingTokenIcon: true,
                avatar: {
                    GradientInitialAvatar(
                        name: "Honk",
                        colors: [AppTheme.purpleAccent, AppTheme.cyanAccent],
                        size: 40,
                        ringed: true
                    )
                }
            )
            ConfirmationSheetPartyCard(
                name: "Alice",
                handle: "@alice",
                trailingText: "+$42.00",
                nameBadge: "verified",
                trailingColor: AppTheme.accentGreen,
                trailingSubtitle: "42.00",
                showsTrailingTokenIcon: false,
                avatar: {
                    GradientInitialAvatar(
                        name: "Alice",
                        colors: [AppTheme.accentPink, AppTheme.accentGold],
                        size: 40
                    )
                }
            )
        }
        .padding(20)
    }
}

#Preview("Detail Row") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        VStack(spacing: 0) {
            ConfirmationSheetDetailRow(label: "Network fee", value: "$0.04")
            ConfirmationSheetDetailRow(label: "Total", value: "$42.04")
            ConfirmationSheetDetailRow(label: "Memo", value: "Lunch — thanks!")
        }
        .padding(20)
    }
}

// MARK: - Sheet surface (shared chrome for every sheet)

/// The single, homogeneous bottom-sheet surface used across the app — matching
/// the Receive-funds and onboarding sheets: a slim drag handle floating 8pt from
/// the top, a `#212121` card with 24pt rounded corners, and a soft drop shadow.
///
/// Wrap a custom-overlay sheet's content in this so every sheet shares one
/// surface. The content supplies its own internal padding; the top padding must
/// be ≥ ~20pt so the title clears the floating handle (24pt is the standard).
/// The handle is an overlay, so it never pushes the content down.
///
/// `corners` chooses how the card is clipped, matching the sheet's positioning:
/// - `.all` (default) — all four corners rounded, for sheets that *float* above
///   the bottom with a margin (Receive, onboarding).
/// - `.top` — only the top corners rounded, the bottom edge square, for sheets
///   that *dock* flush to the bottom of the screen (AddContact, AddressEntry,
///   OnchainTransfer). This keeps the bottom edge clean against the screen edge
///   instead of showing rounded notches over the scrim.
///
/// System `.sheet`-presented surfaces (which draw their own card) instead match
/// this look via the `appSheetPresentation()` modifier (`presentationBackground(AppTheme.sheetSurface)`
/// + `presentationCornerRadius(24)`) and render their own `SheetDragHandle`.
struct SheetSurface<Content: View>: View {
    enum Corners { case all, top }

    var corners: Corners = .all
    @ViewBuilder var content: () -> Content

    var body: some View {
        let card = content()
            .frame(maxWidth: .infinity)
            .overlay(alignment: .top) {
                Capsule()
                    .fill(Color.white.opacity(0.3))
                    .frame(width: 64, height: 4)
                    .padding(.top, 8)
            }
            .background(AppTheme.sheetSurface)

        Group {
            switch corners {
            case .all:
                card.clipShape(RoundedRectangle(cornerRadius: 24))
            case .top:
                card.clipShape(TopRoundedRectangle(radius: 24))
            }
        }
        .shadow(color: .black.opacity(0.25), radius: 8, x: 0, y: 4)
    }
}

#Preview("Sheet surface") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        VStack {
            Spacer()
            SheetSurface {
                VStack(spacing: 16) {
                    Text("Sheet title")
                        .font(.scaledSen(24, weight: .bold, relativeTo: .title2))
                        .foregroundColor(.white)
                    Text("Shared chrome — slim handle, #212121, 24pt corners.")
                        .font(.scaledSen(14, relativeTo: .body))
                        .foregroundColor(AppTheme.secondaryText)
                        .multilineTextAlignment(.center)
                }
                .padding(24)
            }
            .padding(.horizontal, 24)
            .padding(.bottom, 24)
        }
    }
    .colorScheme(.dark)
}

// MARK: - System .sheet presentation (matches SheetSurface)

extension View {
    /// Homogeneous styling for SwiftUI `.sheet`-presented surfaces so they match
    /// the `SheetSurface` look: an `AppTheme.sheetSurface` background and 24pt corners, with the
    /// system drag indicator hidden (these sheets render their own
    /// `SheetDragHandle`). Detents and dismiss-lock are per-sheet.
    ///
    /// NOTE: these surfaces *dock* flush to the bottom. A floating system sheet
    /// is not achievable on iOS 26 — the OS keeps a Liquid-Glass platter behind
    /// every `.sheet` that `presentationBackground(.clear)` only reveals (it
    /// composites in front of, not instead of, the glass). Sheets that must
    /// float are drawn as custom overlays instead (see `SheetSurface` + the
    /// confirm modal in `ContactAmountFlowContentView`).
    ///
    /// - Parameters:
    ///   - detentHeight: fixed sheet height; `nil` → `.large`. (CGFloat rather
    ///     than `PresentationDetent` so the signature stays available on iOS 15.)
    ///   - interactiveDismissDisabled: lock swipe-to-dismiss (e.g. while proving).
    @ViewBuilder
    func appSheetPresentation(
        detentHeight: CGFloat? = nil,
        interactiveDismissDisabled: Bool = false
    ) -> some View {
        if #available(iOS 16.4, *) {
            self
                .presentationDetents(detentHeight.map { [.height($0)] } ?? [.large])
                .presentationDragIndicator(.hidden)
                .presentationCornerRadius(24)
                .presentationBackground(AppTheme.sheetSurface)
                .interactiveDismissDisabled(interactiveDismissDisabled)
        } else if #available(iOS 16.0, *) {
            self
                .presentationDetents(detentHeight.map { [.height($0)] } ?? [.large])
                .presentationDragIndicator(.hidden)
                .interactiveDismissDisabled(interactiveDismissDisabled)
        } else {
            self
                .interactiveDismissDisabled(interactiveDismissDisabled)
        }
    }
}

// MARK: - Floating sheet (custom overlay)

extension View {
    /// Presents `content` as a *floating* bottom card over a dimmed scrim, with
    /// swipe-down-to-dismiss — the app's floating-sheet pattern. Use this rather
    /// than a system `.sheet` + `appSheetPresentation` when the sheet must float
    /// (inset card, rounded on all sides) like the onboarding sheets: iOS 26
    /// keeps a Liquid-Glass platter behind every `.sheet` that a clear
    /// `presentationBackground` only reveals, so floating has to be drawn by us.
    ///
    /// The card surface (`AppTheme.sheetSurface` + 24pt corners + side/bottom
    /// margins) is drawn here, so `content` must NOT paint its own full-bleed
    /// background and should hug its height (no `maxHeight: .infinity`) so the
    /// card sizes to its content.
    ///
    /// The host must be (effectively) full-screen — the scrim is drawn as an
    /// overlay sized to the host.
    ///
    /// - Parameters:
    ///   - isPresented: drives presentation; the scrim tap and a downward drag
    ///     past threshold set it back to `false`.
    ///   - dismissible: when `false` the scrim tap and drag are inert (e.g.
    ///     while a step must not be torn off). Defaults to `true`.
    func floatingSheet<SheetContent: View>(
        isPresented: Binding<Bool>,
        dismissible: Bool = true,
        @ViewBuilder content: @escaping () -> SheetContent
    ) -> some View {
        modifier(
            FloatingSheetModifier(
                isPresented: isPresented,
                dismissible: dismissible,
                sheetContent: content
            )
        )
    }
}

private struct FloatingSheetModifier<SheetContent: View>: ViewModifier {
    @Binding var isPresented: Bool
    var dismissible: Bool
    @ViewBuilder var sheetContent: () -> SheetContent

    /// Live downward drag of the card; reset to 0 whenever the sheet (re)appears.
    @State private var dragOffset: CGFloat = 0

    func body(content: Content) -> some View {
        content.overlay {
            ZStack {
                if isPresented {
                    // Scrim dims a little less as the card is dragged down, for
                    // the "pulling it off" feel.
                    Color.black.opacity(0.6 * (1 - min(dragOffset / 500, 0.6)))
                        .ignoresSafeArea()
                        .transition(.opacity)
                        .onTapGesture { if dismissible { isPresented = false } }

                    VStack(spacing: 0) {
                        Spacer(minLength: 0)
                        sheetContent()
                            .frame(maxWidth: .infinity)
                            .background(AppTheme.sheetSurface)
                            .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
                            .padding(.horizontal, 12)
                            .padding(.bottom, 12)
                            .offset(y: dragOffset)
                            .gesture(dragGesture)
                    }
                    .transition(.move(edge: .bottom).combined(with: .opacity))
                }
            }
            .colorScheme(.dark)
            .animation(.easeOut(duration: 0.25), value: isPresented)
            // Reset the swipe offset whenever the sheet (re)appears so a fresh
            // present always starts seated; on dismiss the offset is left where
            // the finger released it and the removal transition carries the card
            // the rest of the way down.
            .onChange(of: isPresented) { shown in if shown { dragOffset = 0 } }
        }
    }

    private var dragGesture: some Gesture {
        DragGesture()
            .onChanged { value in
                guard dismissible else { return }
                dragOffset = max(0, value.translation.height)
            }
            .onEnded { value in
                guard dismissible else { return }
                if value.translation.height > 140
                    || value.predictedEndTranslation.height > 320 {
                    isPresented = false
                } else {
                    withAnimation(.spring(response: 0.3, dampingFraction: 0.85)) {
                        dragOffset = 0
                    }
                }
            }
    }
}

// MARK: - Scrollable sheet body (cap + scroll + drag-to-dismiss handoff)

/// A scrollable body for a floating sheet. Drop it INSIDE a `SheetSurface`:
///
///     SheetSurface {
///         ScrollableSheetBody(dragOffset: $dragOffset, isDismissing: isDismissing,
///                             onDismiss: animateDismiss, topAccessory: { closeButton }) {
///             content
///         }
///     }
///
/// It handles the three things a tall floating sheet needs:
///   * **Hug-up-to-cap** — sizes to its content up to a height cap
///     (screen − safe areas − `capBottomMargin`); beyond the cap it caps and
///     scrolls. Below the cap there's no dead space and no scrolling.
///   * **Scroll ↔ drag-to-dismiss handoff** — the inner scroll and the sheet
///     drag share the *same* UIKit pan (via `SheetScrollDismissBridge`, which
///     introspects the backing `UIScrollView`), so there is no SwiftUI
///     gesture-vs-scroll arbitration (the cause of the scroll swallowing the
///     drag). With `bounces = false`, once the content is at the top a further
///     pull-down drives the sheet (jump-free, via a translation anchor) and
///     dismisses past a threshold; mid-content it scrolls normally.
///   * **Scroll-triggered blur** — a subtle blurred top strip that the content
///     scrolls *under*; its opacity tracks the real `contentOffset.y` (read via
///     KVO), so it's invisible at the top and fades in only once the user
///     scrolls, keeping an optional hovering `topAccessory` (e.g. a close
///     button) legible over whatever is behind it.
///
/// The host owns the scrim, the slide-up (`sheetOffset`), and `animateDismiss`;
/// this view only writes `dragOffset` (a >= 0 sheet-drag offset the host adds to
/// its `.offset(y:)`) and calls `onDismiss` past the threshold.
struct ScrollableSheetBody<Content: View, TopAccessory: View>: View {
    @Binding var dragOffset: CGFloat
    var isDismissing: Bool = false
    /// Top space reserved for the hovering accessory; content starts below it and
    /// scrolls under the blur. Also the blur strip's height.
    var topInset: CGFloat = 64
    /// Subtracted (with the safe areas) from the screen height to get the cap.
    var capBottomMargin: CGFloat = 32
    let onDismiss: () -> Void
    @ViewBuilder var topAccessory: () -> TopAccessory
    @ViewBuilder var content: () -> Content

    @State private var contentHeight: CGFloat = 0
    /// Live `contentOffset.y` (>= 0) of the backing scroll view, via KVO.
    @State private var scrollOffsetY: CGFloat = 0

    var body: some View {
        let cap = capHeight
        let viewport = contentHeight > 0 ? min(contentHeight, cap) : cap
        return ScrollView(.vertical, showsIndicators: false) {
            content()
                .padding(.top, topInset)
                .background(
                    GeometryReader { proxy in
                        Color.clear.preference(key: SSBContentHeightKey.self, value: proxy.size.height)
                    }
                )
                // Introspects the backing UIScrollView to coordinate scroll +
                // drag-to-dismiss in one pan and report the scroll offset.
                .background(
                    SheetScrollDismissBridge(
                        dragOffset: $dragOffset,
                        scrollOffsetY: $scrollOffsetY,
                        isDismissing: isDismissing,
                        onDismiss: onDismiss
                    )
                )
        }
        .frame(height: viewport)
        .scrollDismissesKeyboardCompat(.immediately)
        .onPreferenceChange(SSBContentHeightKey.self) { if $0 > 0 { contentHeight = $0 } }
        .overlay(alignment: .top) { topBlur }
    }

    private var topBlur: some View {
        ZStack(alignment: .topLeading) {
            Rectangle()
                .fill(.ultraThinMaterial)
                .mask(
                    LinearGradient(
                        stops: [
                            .init(color: .black, location: 0.0),
                            .init(color: .black, location: 0.6),
                            .init(color: .clear, location: 1.0),
                        ],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                )
                .frame(height: topInset)
                // Invisible at the top; fades in only once the user scrolls.
                .opacity(blurOpacity)
                .allowsHitTesting(false)

            topAccessory()
        }
        .frame(maxWidth: .infinity, alignment: .topLeading)
    }

    private var capHeight: CGFloat {
        max(200, UIScreen.main.bounds.height - safeAreaTop - safeAreaBottom - capBottomMargin)
    }

    /// 0 at the top → no blur; ramps to 1 over the first 16pt of scroll.
    private var blurOpacity: Double { Double(min(1, max(0, scrollOffsetY / 16))) }

    private var safeAreaTop: CGFloat { ScrollableSheetBodyGeometry.safeArea(\.top, fallback: 47) }
    private var safeAreaBottom: CGFloat { ScrollableSheetBodyGeometry.safeArea(\.bottom, fallback: 34) }
}

private enum ScrollableSheetBodyGeometry {
    static func safeArea(_ kp: KeyPath<UIEdgeInsets, CGFloat>, fallback: CGFloat) -> CGFloat {
        guard let scene = UIApplication.shared.connectedScenes.first as? UIWindowScene,
              let window = scene.windows.first else { return fallback }
        return window.safeAreaInsets[keyPath: kp]
    }
}

// MARK: - UIScrollView bridge (scroll + drag-to-dismiss in one pan)

/// Placed in the scroll content's background: finds the enclosing `UIScrollView`,
/// disables its bounce, and drives drag-to-dismiss off the scroll view's OWN pan
/// recognizer (so there's no SwiftUI gesture competing with the scroll). Reports
/// the sheet-drag offset and the live `contentOffset.y` (for the blur) back to
/// SwiftUI. iOS 15.1-safe.
private struct SheetScrollDismissBridge: UIViewRepresentable {
    @Binding var dragOffset: CGFloat
    @Binding var scrollOffsetY: CGFloat
    var isDismissing: Bool
    var dismissDistance: CGFloat = 100
    /// Projected-end-translation threshold (matching the per-sheet DragGesture
    /// this bridge replaced, which dismissed on `predictedEndTranslation > 200`).
    var dismissProjection: CGFloat = 200
    var onDismiss: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> ProbeView {
        let v = ProbeView()
        v.isUserInteractionEnabled = false
        v.backgroundColor = .clear
        v.onEnterWindow = { [weak coord = context.coordinator] probe in
            coord?.attach(near: probe)
        }
        return v
    }

    func updateUIView(_ uiView: ProbeView, context: Context) {
        context.coordinator.parent = self
    }

    final class ProbeView: UIView {
        var onEnterWindow: ((UIView) -> Void)?
        override func didMoveToWindow() {
            super.didMoveToWindow()
            guard window != nil else { return }
            // Defer so the scroll-view hierarchy is fully assembled.
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                self.onEnterWindow?(self)
            }
        }
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var parent: SheetScrollDismissBridge
        private weak var scrollView: UIScrollView?
        private var offsetObservation: NSKeyValueObservation?
        private var dismissPan: UIPanGestureRecognizer?
        private enum Phase { case idle, scrolling, dragging }
        private var phase: Phase = .idle
        private var anchor: CGFloat = 0

        init(_ parent: SheetScrollDismissBridge) { self.parent = parent }
        deinit { offsetObservation?.invalidate() }

        func attach(near probe: UIView) {
            guard scrollView == nil else { return }
            var candidate: UIView? = probe.superview
            while let cur = candidate, !(cur is UIScrollView) { candidate = cur.superview }
            guard let sv = candidate as? UIScrollView else { return }
            scrollView = sv
            // No rubber-band: lets the at-top pull drive the sheet (not a bounce),
            // so there's no double-move and the at-top edge is crisp.
            sv.bounces = false
            sv.alwaysBounceVertical = false
            // Drive drag-to-dismiss off our OWN pan (recognizing simultaneously
            // with the scroll's pan) rather than the scroll view's pan: the scroll
            // view's pan is INERT when the content fits (bounce off + nothing to
            // scroll), so it can't dismiss a short sheet. Ours always fires; the
            // handler gates on `contentOffset.y` so it only drives the sheet at
            // the top and leaves mid-content scrolling to the scroll view.
            let pan = UIPanGestureRecognizer(target: self, action: #selector(handlePan(_:)))
            pan.delegate = self
            sv.addGestureRecognizer(pan)
            dismissPan = pan
            offsetObservation = sv.observe(\.contentOffset, options: [.new]) { [weak self] scroll, _ in
                guard let self else { return }
                let y = max(0, scroll.contentOffset.y)
                if abs(self.parent.scrollOffsetY - y) > 0.5 {
                    self.parent.scrollOffsetY = y
                }
            }
        }

        // Coexist with the scroll view's own pan (and any inner gestures).
        func gestureRecognizer(
            _ gestureRecognizer: UIGestureRecognizer,
            shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer
        ) -> Bool {
            true
        }

        @objc private func handlePan(_ pan: UIPanGestureRecognizer) {
            guard let sv = scrollView, !parent.isDismissing else { return }
            let ty = pan.translation(in: sv).y
            switch pan.state {
            case .began:
                phase = .idle
            case .changed:
                if phase == .dragging {
                    let off = ty - anchor
                    if off <= 0 {
                        parent.dragOffset = 0
                        phase = .scrolling  // pushed back up → hand back to scroll
                    } else {
                        parent.dragOffset = off
                    }
                } else if sv.contentOffset.y <= 0 && ty > 0 {
                    // At the top (or non-scrolling) and pulling down → the sheet
                    // takes over. Anchor at the current translation so it starts
                    // from 0 (jump-free). With bounce off the content stays put,
                    // so no pinning is needed.
                    phase = .dragging
                    anchor = ty
                    parent.dragOffset = 0
                } else {
                    phase = .scrolling
                }
            case .ended, .cancelled, .failed:
                if phase == .dragging {
                    let dist = ty - anchor
                    let vy = pan.velocity(in: sv).y
                    // Project the flick's end the way SwiftUI's
                    // `predictedEndTranslation` does (UIScrollView deceleration
                    // rate 0.998 → ≈0.5 × velocity), so a normal medium flick
                    // dismisses instead of needing a hard fling or a full drag.
                    let projectedEnd = dist + vy * 0.5
                    if dist > parent.dismissDistance || projectedEnd > parent.dismissProjection {
                        parent.onDismiss()
                    } else {
                        withAnimation(.spring(response: 0.3, dampingFraction: 0.9)) {
                            parent.dragOffset = 0
                        }
                    }
                }
                phase = .idle
                anchor = 0
            default:
                break
            }
        }
    }
}

extension ScrollableSheetBody where TopAccessory == EmptyView {
    init(
        dragOffset: Binding<CGFloat>,
        isDismissing: Bool = false,
        topInset: CGFloat = 64,
        capBottomMargin: CGFloat = 32,
        onDismiss: @escaping () -> Void,
        @ViewBuilder content: @escaping () -> Content
    ) {
        self.init(
            dragOffset: dragOffset,
            isDismissing: isDismissing,
            topInset: topInset,
            capBottomMargin: capBottomMargin,
            onDismiss: onDismiss,
            topAccessory: { EmptyView() },
            content: content
        )
    }
}

private struct SSBContentHeightKey: PreferenceKey {
    static var defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
        value = max(value, nextValue())
    }
}
