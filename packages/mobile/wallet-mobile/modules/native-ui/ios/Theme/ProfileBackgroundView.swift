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
                Color(hex: "#070707")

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

/// Rounded translucent panel used for row cards on profile/security screens.
/// Matches the style used in `NewPaymentContentView.recentContactsSection` —
/// flat white @ 0.05 fill + 12pt corner radius. Kept deliberately simple so
/// the liquid-glass effect is carried by the icon circles inside the card,
/// not the card itself.
struct ProfileGlassCard: ViewModifier {
    var cornerRadius: CGFloat = 12

    func body(content: Content) -> some View {
        content
            .background(Color.white.opacity(0.05))
            .clipShape(RoundedRectangle(cornerRadius: cornerRadius))
    }
}

extension View {
    func profileGlassCard(cornerRadius: CGFloat = 12) -> some View {
        modifier(ProfileGlassCard(cornerRadius: cornerRadius))
    }
}

/// Reusable card wrapper: a `ProfileGlassCard` containing a VStack of rows.
/// Defaults mirror the Figma spec — `px-[16px] py-[12px]` interior padding
/// and `gap-[16px]` between rows. Pass any number of row views as children.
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
        .profileGlassCard(cornerRadius: cornerRadius)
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
                .foregroundColor(Color(hex: "#BFC2D7"))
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
