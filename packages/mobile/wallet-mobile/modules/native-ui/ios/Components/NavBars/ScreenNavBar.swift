import SwiftUI

/// Standard nav bar used by full-screen and modal SwiftUI screens.
/// Layout: leading glass-circle button (back arrow or close icon) + centered title
/// (with optional subtitle) + optional trailing slot.
///
/// The trailing slot defaults to a 40x40 spacer to keep the title visually centered.
struct ScreenNavBar<Trailing: View>: View {
    enum LeadingIcon {
        case back
        case close
    }

    let title: String
    let subtitle: String?
    let leadingIcon: LeadingIcon
    let onLeading: () -> Void
    @ViewBuilder let trailing: () -> Trailing

    init(
        title: String,
        subtitle: String? = nil,
        leadingIcon: LeadingIcon = .back,
        onLeading: @escaping () -> Void,
        @ViewBuilder trailing: @escaping () -> Trailing
    ) {
        self.title = title
        self.subtitle = subtitle
        self.leadingIcon = leadingIcon
        self.onLeading = onLeading
        self.trailing = trailing
    }

    var body: some View {
        HStack {
            GlassCircleButton(action: onLeading, accessibilityLabel: leadingAccessibilityLabel) {
                leadingIconView
            }

            Spacer()

            VStack(spacing: 2) {
                Text(title)
                    .font(.system(size: 18, weight: .semibold))
                    .foregroundColor(.white)
                    .tracking(0.3)

                if let subtitle {
                    Text(subtitle)
                        .font(.system(size: 12, weight: .medium))
                        .foregroundColor(AppTheme.secondaryText)
                }
            }

            Spacer()

            trailing()
        }
        .padding(.vertical, 13)
    }

    @ViewBuilder
    private var leadingIconView: some View {
        switch leadingIcon {
        case .back:
            BackArrowShape()
                .fill(Color.white)
                .frame(width: 13, height: 11.25)
        case .close:
            Image(systemName: "xmark")
                .font(.system(size: 14, weight: .semibold))
                .foregroundColor(.white)
        }
    }

    private var leadingAccessibilityLabel: String {
        switch leadingIcon {
        case .back: return "Back"
        case .close: return "Close"
        }
    }
}

// Convenience initializer for the common case (no trailing slot — render a 40x40 spacer
// to keep the title centered).
extension ScreenNavBar where Trailing == Color {
    init(
        title: String,
        subtitle: String? = nil,
        leadingIcon: LeadingIcon = .back,
        onLeading: @escaping () -> Void
    ) {
        self.init(
            title: title,
            subtitle: subtitle,
            leadingIcon: leadingIcon,
            onLeading: onLeading,
            trailing: { Color.clear }
        )
    }
}
