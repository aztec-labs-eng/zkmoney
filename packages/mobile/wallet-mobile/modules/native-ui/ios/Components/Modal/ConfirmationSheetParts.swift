import SwiftUI

/// Shared building blocks for transaction-confirmation bottom sheets
/// (`PaymentLinkConfirmSheet`, future `ContactConfirmationSheet`, …). Each sheet
/// composes these in its own order — the goal is consistent typography /
/// spacing across confirmation surfaces, not a single fixed layout.

// MARK: - Header

/// Centered title + trailing close (×) button, sized for confirmation sheets.
/// Pass `onClose: nil` to hide the close button entirely (e.g. when the parent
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
                    Spacer()
                    Button(action: onClose) {
                        Image(systemName: "xmark")
                            .font(.appCaptionMedium)
                            .foregroundColor(.white)
                            .frame(width: 32, height: 32)
                            .background(Circle().fill(Color.white.opacity(0.05)))
                            .overlay(Circle().strokeBorder(AppTheme.divider, lineWidth: 1))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Close")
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
    /// The card surface (`AppTheme.sheetSurface` + 28pt corners + side/bottom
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
                            .clipShape(RoundedRectangle(cornerRadius: 28, style: .continuous))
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
