import SwiftUI

/// Shared full-screen background: dark `#070707` base with a purple→cyan
/// radial glow centered just past one edge, fading back to the base color.
/// Default `anchor: .top` matches the V2 onboarding / error-state framing;
/// `anchor: .bottom` flips the glow under the foot of the canvas for the
/// boot loading screen.
struct RadialPurpleBackground: View {
    enum Anchor {
        case top
        case bottom
    }

    var anchor: Anchor = .top

    var body: some View {
        ZStack {
            AppTheme.surfaceDark
                .ignoresSafeArea()

            RadialGradient(
                gradient: Gradient(stops: [
                    .init(color: AppTheme.cardGradientStart, location: 0.0),
                    .init(color: AppTheme.cardGradientStart, location: 0.4),
                    .init(color: AppTheme.cardGradientEnd, location: 0.65),
                    .init(color: AppTheme.surfaceDark.opacity(0.5), location: 0.85),
                    .init(color: AppTheme.surfaceDark, location: 1.0),
                ]),
                center: UnitPoint(x: 0.5, y: anchor == .top ? -0.2 : 1.2),
                startRadius: 0,
                endRadius: UIScreen.main.bounds.height * 0.8
            )
            .ignoresSafeArea()
        }
    }
}

// MARK: - Preview

#Preview("Top anchor") {
    RadialPurpleBackground()
}

#Preview("Bottom anchor") {
    RadialPurpleBackground(anchor: .bottom)
}

// MARK: - Purple→Blue gradient background

/// Violet→blue→dark background, a 1:1 reproduction of Figma node 5781-976: a
/// large elliptical-gradient blob (715×808), blurred and rotated −15°, anchored
/// so its center sits at ~44% across and right at the top edge of the screen, so
/// the colour fills the upper third and fades into the `#070707` base below.
/// Shared by the claim-tag step and the V2 passkey-verify screen. Sized relative
/// to the 402pt design width so it holds across device widths.
struct PurpleBlueGradientBackground: View {
    var body: some View {
        GeometryReader { geo in
            ZStack {
                AppTheme.surfaceDark

                Rectangle()
                    .foregroundColor(.clear)
                    .frame(width: 715.30133, height: 857.58875)
                    .background(
                        EllipticalGradient(
                            stops: [
                                Gradient.Stop(color: Color(red: 0.6, green: 0.03, blue: 1), location: 0.27),
                                Gradient.Stop(color: Color(red: 0.53, green: 0.09, blue: 1), location: 0.40),
                                Gradient.Stop(color: Color(red: 0.46, green: 0.16, blue: 1), location: 0.53),
                                Gradient.Stop(color: Color(red: 0.18, green: 0.43, blue: 1), location: 0.78),
                                Gradient.Stop(color: Color(red: 0.09, green: 0.09, blue: 0.09), location: 1.00),
                            ],
                            center: UnitPoint(x: 0.5, y: 0.5)
                        )
                    )
                    .cornerRadius(807.58875)
                    .blur(radius: 65)
                    .rotationEffect(Angle(degrees: -75))
                    .position(
                        x: geo.size.width * 0.3,
                        y: geo.size.width * 0.2,
                    )
            }
            .frame(width: geo.size.width, height: geo.size.height)
        }
        .ignoresSafeArea()
    }
}

#Preview("Purple→Blue gradient") {
    PurpleBlueGradientBackground()
}
