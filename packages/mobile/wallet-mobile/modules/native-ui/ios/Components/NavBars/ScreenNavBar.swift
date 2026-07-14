import SwiftUI

/// Standard nav bar used by full-screen and modal SwiftUI screens, plus tab roots.
/// Layout: optional leading glass-circle button (back arrow or close icon) + title
/// (with optional subtitle) + optional trailing slot.
///
/// `titleAlignment` controls whether the title sits truly centered against the
/// frame (default — uses a ZStack overlay so leading/trailing widths don't push
/// the title off-center), or aligned next to the leading button.
///
/// Pass `onLeading: nil` (or use the no-leading initializer) for tab roots that
/// don't need a back/close button — useful for the Profile tab header etc.
struct ScreenNavBar<Trailing: View>: View {
    enum LeadingIcon {
        case back
        case close
    }

    enum TitleAlignment {
        case center
        case leading
    }

    let title: String
    let subtitle: String?
    let leadingIcon: LeadingIcon
    let titleAlignment: TitleAlignment
    let onLeading: (() -> Void)?
    @ViewBuilder let trailing: () -> Trailing

    init(
        title: String,
        subtitle: String? = nil,
        leadingIcon: LeadingIcon = .back,
        titleAlignment: TitleAlignment = .center,
        onLeading: (() -> Void)?,
        @ViewBuilder trailing: @escaping () -> Trailing
    ) {
        self.title = title
        self.subtitle = subtitle
        self.leadingIcon = leadingIcon
        self.titleAlignment = titleAlignment
        self.onLeading = onLeading
        self.trailing = trailing
    }

    var body: some View {
        Group {
            switch titleAlignment {
            case .center:
                ZStack {
                    // Leading + trailing live in their own HStack so their widths
                    // don't influence the title's position.
                    HStack(spacing: 0) {
                        leadingButton
                        Spacer(minLength: 0)
                        trailing()
                    }

                    // Title overlaid, centered against the full frame.
                    titleStack
                }
                // Always reserve the leading-button slot height so the navbar
                // (and the title's vertical position) stays constant whether or
                // not a leading button is shown.
                .frame(minHeight: 40)
            case .leading:
                HStack(spacing: 12) {
                    leadingButton
                    titleStack
                    Spacer(minLength: 0)
                    trailing()
                }
                .frame(minHeight: 40)
            }
        }
        .padding(.vertical, 13)
    }

    @ViewBuilder
    private var leadingButton: some View {
        if let onLeading {
            GlassCircleButton(action: onLeading, accessibilityLabel: leadingAccessibilityLabel) {
                leadingIconView
            }
        }
    }

    private var titleStack: some View {
        VStack(alignment: titleAlignment == .leading ? .leading : .center, spacing: 2) {
            Text(title)
                .font(.appSectionHead)
                .foregroundColor(.white)
                .tracking(0.3)
                .multilineTextAlignment(titleAlignment == .leading ? .leading : .center)

            if let subtitle {
                Text(subtitle)
                    .font(.appCaptionMedium)
                    .foregroundColor(AppTheme.secondaryText)
            }
        }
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
                .font(.appBodySemibold)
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

// Convenience initializer for the common case with no trailing slot.
extension ScreenNavBar where Trailing == EmptyView {
    init(
        title: String,
        subtitle: String? = nil,
        leadingIcon: LeadingIcon = .back,
        titleAlignment: TitleAlignment = .center,
        onLeading: (() -> Void)?
    ) {
        self.init(
            title: title,
            subtitle: subtitle,
            leadingIcon: leadingIcon,
            titleAlignment: titleAlignment,
            onLeading: onLeading,
            trailing: { EmptyView() }
        )
    }
}

// MARK: - Preview

#Preview("Centered + back") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        VStack {
            ScreenNavBar(
                title: "Settings",
                onLeading: { print("back") }
            )
            Spacer()
        }
        .padding(.horizontal, 16)
    }
}

#Preview("Centered + subtitle + close") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        VStack {
            ScreenNavBar(
                title: "Send",
                subtitle: "to honktheg00se",
                leadingIcon: .close,
                onLeading: { print("close") }
            )
            Spacer()
        }
        .padding(.horizontal, 16)
    }
}

#Preview("Leading-aligned, no leading button") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        VStack {
            ScreenNavBar(
                title: "Profile",
                titleAlignment: .leading,
                onLeading: nil
            )
            Spacer()
        }
        .padding(.horizontal, 16)
    }
}
