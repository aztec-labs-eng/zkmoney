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
    let label: String
    var labelSize: CGFloat = 16
    var disabled: Bool = false
    var onTap: (() -> Void)? = nil
    @ViewBuilder var trailing: () -> Trailing

    var body: some View {
        Button(action: { if !disabled { onTap?() } }) {
            HStack(spacing: 12) {
                if let icon = icon {
                    IconCircle(systemName: icon)
                }
                Text(label)
                    .font(.sen(labelSize, weight: .medium))
                    .foregroundColor(disabled ? .white.opacity(0.4) : Color(hex: "#FDFDFD"))
                Spacer()
                trailing()
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(PlainButtonStyle())
        .disabled(disabled || onTap == nil)
        .accessibilityElement(children: .combine)
    }
}

// MARK: - Reusable trailing glyphs / components

/// Editable pencil glyph — used on Account & Privacy rows like "zkmoney tag".
struct PencilIcon: View {
    var body: some View {
        Image(systemName: "pencil")
            .font(.system(size: 13, weight: .semibold))
            .foregroundColor(Color(hex: "#BFC2D7"))
    }
}

/// External-link glyph — used on "Follow us on X", "Rate us on App Store" rows.
struct ExternalLinkIcon: View {
    var body: some View {
        Image(systemName: "arrow.up.right.square")
            .font(.system(size: 15, weight: .medium))
            .foregroundColor(.white.opacity(0.7))
    }
}

/// Red warning dot with an exclamation mark — used on Security rows that
/// need user attention (e.g. unclaimed secret key).
struct WarningDot: View {
    var body: some View {
        Circle()
            .fill(Color(hex: "#E6657E"))
            .frame(width: 18, height: 18)
            .overlay(
                Image(systemName: "exclamationmark")
                    .font(.system(size: 11, weight: .bold))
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