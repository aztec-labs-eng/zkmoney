import SwiftUI

/// Full-screen background used on the Profile, Account & Privacy, and Security
/// & Privacy screens. Direct translation of the Figma "gradient 2" SVG asset —
/// three overlapping blurred colored blobs stacked and rotated 180° so the
/// purple reads as upper-left, indigo upper-middle, and cyan lower-left. The
/// right half of the screen falls to the `#070707` base because no blob
/// reaches that far. Colors, opacities, and blur radius match the Figma SVG.
struct ProfileBackgroundView: View {
    var body: some View {
        GeometryReader { geo in
            ZStack {
                AppTheme.surfaceDark

                // Cyan — lower band
                Ellipse()
                    .fill(Color(hex: "#0396FF"))
                    .opacity(0.25)
                    .frame(width: 440, height: 540)
                    .blur(radius: 104)
                    .position(x: geo.size.width * 0.05, y: geo.size.height * 0.58)

                // Indigo — middle
                Ellipse()
                    .fill(Color(hex: "#5349FF"))
                    .opacity(0.40)
                    .frame(width: 440, height: 540)
                    .blur(radius: 104)
                    .position(x: geo.size.width * 0.0, y: geo.size.height * 0.28)

                // Purple — top-left, the dominant accent
                Ellipse()
                    .fill(Color(hex: "#9907FF"))
                    .opacity(0.50)
                    .frame(width: 440, height: 540)
                    .blur(radius: 104)
                    .position(x: geo.size.width * -0.05, y: geo.size.height * 0.05)
            }
            .clipped()
        }
    }
}

/// Reusable card wrapper: a `cardContainer()`-styled VStack of rows used on
/// profile/security screens. Defaults mirror the Figma spec —
/// `px-[16px] py-[12px]` interior padding and `gap-[16px]` between rows.
/// Pass any number of row views as children.
///
/// Usage:
/// ```
/// GlassRowCard {
///     ProfileSectionRow(...)
///     ProfileSectionRow(...)
/// }
/// ```
struct GlassRowCard<Content: View>: View {
    var rowSpacing: CGFloat = 16
    var horizontalPadding: CGFloat = 20
    var verticalPadding: CGFloat = 16
    var cornerRadius: CGFloat = 12
    @ViewBuilder var content: () -> Content

    var body: some View {
        VStack(spacing: rowSpacing) {
            content()
        }
        .padding(.horizontal, horizontalPadding)
        .padding(.vertical, verticalPadding)
        .cardContainer(cornerRadius: cornerRadius)
    }
}

/// Same as `GlassRowCard` but with a small Inter-medium section title above
/// (e.g. "Authentication methods", "Profile", "Privacy", "Socials"). The
/// title uses the Figma's `#BFC2D7` text color.
struct TitledGlassRowCard<Content: View>: View {
    let title: String
    var rowSpacing: CGFloat = 16
    var horizontalPadding: CGFloat = 20
    var verticalPadding: CGFloat = 16
    var cornerRadius: CGFloat = 12
    @ViewBuilder var content: () -> Content

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title)
                .font(.inter(12, weight: .medium))
                .foregroundColor(AppTheme.secondaryText)
                .padding(.leading, 4)
            GlassRowCard(
                rowSpacing: rowSpacing,
                horizontalPadding: horizontalPadding,
                verticalPadding: verticalPadding,
                cornerRadius: cornerRadius,
                content: content
            )
        }
    }
}

// MARK: - Preview

#Preview("Background only") {
    ProfileBackgroundView()
        .ignoresSafeArea()
}

#Preview("With cards") {
    ZStack {
        ProfileBackgroundView()
            .ignoresSafeArea()
        VStack(spacing: 20) {
            GlassRowCard {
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
                    trailing: { RowChevron() }
                )
            }
            TitledGlassRowCard(title: "Socials") {
                SettingsRow(
                    icon: "link",
                    label: "Follow us on X",
                    onTap: { print("tap_x") },
                    trailing: { ExternalLinkIcon() }
                )
            }
        }
        .padding(20)
    }
}
