import SwiftUI

/// The single row component used on Profile, Account & Privacy, and
/// Security & Privacy screens. Structure:
///
///   [IconCircle (optional)]  Label  <spacer>  [trailing @ViewBuilder]
///
/// `icon: nil` drops the leading icon circle entirely (e.g. Account & Privacy
/// rows like "zkmoney tag" / "Email" / "Language" have no icon).
///
/// The `trailing` slot takes anything — a `RowChevron`, a `Toggle`, a value
/// `Text`, a pill, or any combination. This replaces the enum-based trailing
/// in the old `ProfileSectionRow` and `SecurityItemRow`, so call sites are
/// explicit about what they render.
struct SettingsRow<Trailing: View>: View {
    var icon: String? = nil
    /// Optional custom leading view (type-erased). When set, takes precedence
    /// over `icon`. Use this for rows whose Figma icon doesn't have a matching
    /// SF Symbol — wrap your shape in `IconCircleChrome { ... }`.
    var customIcon: AnyView? = nil
    let label: String
    var labelSize: CGFloat = 16
    var disabled: Bool = false
    var onTap: (() -> Void)? = nil
    @ViewBuilder var trailing: () -> Trailing

    var body: some View {
        Button(action: { if !disabled { onTap?() } }) {
            HStack(spacing: 12) {
                if let customIcon = customIcon {
                    customIcon
                } else if let icon = icon {
                    IconCircle(systemName: icon)
                }
                Text(label)
                    .font(.sen(labelSize, weight: .medium))
                    .foregroundColor(disabled ? .white.opacity(0.4) : AppTheme.primaryText)
                Spacer()
                trailing()
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(PlainButtonStyle())
        .disabled(disabled)
        .accessibilityElement(children: .combine)
    }
}

// MARK: - Reusable trailing glyphs / components

/// Editable pencil glyph — used on Account & Privacy rows like "zkmoney tag".
struct PencilIcon: View {
    var body: some View {
        Image(systemName: "pencil")
            .font(.system(size: 13, weight: .semibold))
            .foregroundColor(AppTheme.secondaryText)
    }
}

/// External-link glyph — used on "Follow us on X", "Rate us on App Store" rows.
/// Traced from Figma `Share-Box-Line Streamline Remix` (16x16 viewBox).
struct ExternalLinkIcon: View {
    var body: some View {
        ShareBoxLineIconShape()
            .fill(Color.white.opacity(0.7))
            .frame(width: 16, height: 16)
    }
}

/// Red warning dot with an exclamation mark — used on Security rows that
/// need user attention (e.g. unclaimed secret key).
struct WarningDot: View {
    var body: some View {
        Circle()
            .fill(AppTheme.accentPink)
            .frame(width: 18, height: 18)
            .overlay(
                Image(systemName: "exclamationmark")
                    .font(.appMicro)
                    .foregroundColor(.white)
            )
            .accessibilityLabel("Needs attention")
    }
}

/// Three small red capsules — used on the Profile tab "Security" row when
/// the account has outstanding security issues.
struct SeverityDots: View {
    var body: some View {
        HStack(spacing: 3) {
            ForEach(0..<3) { _ in
                Capsule()
                    .fill(Color(hex: "#FF6B6B"))
                    .frame(width: 3, height: 12)
            }
        }
        .padding(.trailing, 6)
    }
}

// MARK: - Preview

#Preview("With icon + chevron") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        VStack(spacing: 0) {
            SettingsRow(
                icon: "person.crop.circle",
                label: "Account & Privacy",
                onTap: { print("tap_account") },
                trailing: { RowChevron() }
            )
            SettingsRow(
                icon: "lock.shield",
                label: "Security",
                onTap: { print("tap_security") },
                trailing: { SeverityDots() }
            )
            SettingsRow(
                icon: "bell.fill",
                label: "Notifications",
                disabled: true,
                onTap: { print("tap_notifications") },
                trailing: { RowChevron() }
            )
        }
        .padding(20)
    }
}

#Preview("No icon, value text") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        VStack(spacing: 0) {
            SettingsRow(
                label: "zk.money tag",
                onTap: { print("tap_tag") },
                trailing: {
                    HStack(spacing: 6) {
                        Text("@honktheg00se").font(.appBodyMedium).foregroundColor(AppTheme.secondaryText)
                        PencilIcon()
                    }
                }
            )
            SettingsRow(
                label: "Email",
                onTap: { print("tap_email") },
                trailing: { ExternalLinkIcon() }
            )
        }
        .padding(20)
    }
}