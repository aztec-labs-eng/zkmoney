import SwiftUI

// Shared building blocks used across payment-method picker screens
// (PaymentLinkSheet, NewPayment overlays). Each row follows the same
// `leading icon + title/subtitle + trailing` shape.

struct ChevronRight: View {
    var body: some View {
        Image(systemName: "chevron.right")
            .font(.appCaptionMedium)
            .foregroundColor(Color.white.opacity(0.5))
    }
}

/// Generic title/subtitle row used across the payments + contacts screens.
/// `disabled` dims the title/subtitle to match the "Coming soon" cards.
struct ListRow<Leading: View, Trailing: View>: View {
    let title: String
    let subtitle: String
    var disabled: Bool = false
    /// When true, the trailing view floats at the top-right corner as an
    /// overlay (used by "Coming soon" badges) instead of sitting inline and
    /// vertically centered. This frees the title/subtitle to use the full row
    /// width — the subtitle flows on its own line below the title rather than
    /// wrapping beside the badge — matching Figma 3784:1605.
    var floatingTrailing: Bool = false
    @ViewBuilder let leading: () -> Leading
    @ViewBuilder let trailing: () -> Trailing

    var body: some View {
        HStack(spacing: 12) {
            leading()

            VStack(alignment: .leading, spacing: 4) {
                Group {
                    if disabled {
                        Text(title)
                            .foregroundColor(Color(hex: "#565656"))
                    } else {
                        Text(title)
                            .foregroundStyle(AppTheme.titleTextGradient)
                    }
                }
                .font(.appCardTitleMedium)

                Text(subtitle)
                    .font(.appCaption)
                    .foregroundColor(disabled ? Color(hex: "#565656") : AppTheme.secondaryText)
            }

            Spacer(minLength: 8)

            if !floatingTrailing {
                trailing()
            }
        }
        .overlay(alignment: .topTrailing) {
            if floatingTrailing {
                trailing()
            }
        }
    }
}

/// 44pt prominent icon used by active payment-method rows.
struct MethodIcon<Content: View>: View {
    @ViewBuilder var content: () -> Content
    var body: some View {
        ZStack { content() }
            .frame(width: 44, height: 44)
            .background(
                Circle()
                    .fill(Color.white.opacity(0.2))
                    .shadow(color: .black.opacity(0.1), radius: 8.6, x: 0, y: 0)
            )
    }
}

/// 44pt dim icon used by the "Coming soon" cards.
struct DimMethodIcon: View {
    let systemName: String
    var size: CGFloat = 18
    var body: some View {
        DimMethodIconChrome {
            Image(systemName: systemName)
                .font(.system(size: size, weight: .medium))
                .foregroundColor(Color(hex: "#565656"))
        }
    }
}

/// Same chrome as `DimMethodIcon`, but hosting a custom SwiftUI icon
/// (e.g. a `Shape` traced from Figma) instead of an SF Symbol. Uses the
/// shared liquid-glass circle treatment with a dimmer fallback color so the
/// row still reads as disabled.
struct DimMethodIconChrome<Icon: View>: View {
    @ViewBuilder var icon: () -> Icon
    var body: some View {
        ZStack {
            icon()
        }
        .frame(width: 44, height: 44)
        .modifier(LiquidGlassCircleModifier(
            fallbackColor: Color.white.opacity(0.03),
            shadowColor: .black.opacity(0.1),
            shadowRadius: 8.6
        ))
    }
}

/// Purple→cyan gradient pill used as the trailing chip on "Coming soon" rows.
struct ComingSoonPill: View {
    var body: some View {
        Text("Coming soon")
            .font(.appCaptionMedium)
            .foregroundColor(.white)
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(
                Capsule().fill(AppTheme.purpleCyanGradient)
            )
    }
}

/// Wraps a row in the standard semi-transparent card chrome (white at 5%
/// opacity, 12pt corner radius, 12pt padding, 4pt vertical inset).
struct PaymentCard<Content: View>: View {
    @ViewBuilder var content: () -> Content
    var body: some View {
        content()
            .padding(.vertical, 4)
            .padding(12)
            .cardContainer()
    }
}

// MARK: - Preview

#Preview("Active row") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        PaymentCard {
            ListRow(
                title: "Send by handle",
                subtitle: "Pay any zk.money tag instantly",
                leading: {
                    MethodIcon {
                        Image(systemName: "at")
                            .font(.system(size: 18, weight: .semibold))
                            .foregroundColor(.white)
                    }
                },
                trailing: { ChevronRight() }
            )
        }
        .padding(20)
    }
}

#Preview("Coming soon row") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        PaymentCard {
            ListRow(
                title: "Pay by SMS",
                subtitle: "Send to a phone number",
                disabled: true,
                floatingTrailing: true,
                leading: { DimMethodIcon(systemName: "message.fill") },
                trailing: { ComingSoonPill() }
            )
        }
        .padding(20)
    }
}
