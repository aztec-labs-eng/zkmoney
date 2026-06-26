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
