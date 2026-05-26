import SwiftUI

/// Background beams matching Figma "Enter App / Sign In" (node `488:7417`).
///
/// Each beam is a vertical light shaft anchored to the bottom of the screen,
/// brightest at its bottom-center and tapering up + outward. The Figma source
/// uses 8 SVG `<radialGradient>` ellipses with a tall-vertical matrix transform;
/// we mirror that with `EllipticalGradient` centered at each beam's bottom
/// edge, whose isolines are concentric ellipses inside the rect. The four
/// gradient profiles (A–D) differ only in stop locations, mirroring the Figma's
/// per-beam intensity falloff.
struct SplashBeamsBackground: View {
    private let stopColors: [Color] = [
        Color(hex: "#9907FF"),
        Color(hex: "#8718FF"),
        Color(hex: "#7529FF"),
        Color(hex: "#524BFF"),
        Color(hex: "#2E6DFE"),
        Color(hex: "#2958C5"),
        Color(hex: "#23438B"),
        Color(hex: "#20386E"),
        Color(hex: "#1E2D52"),
        Color(hex: "#1B2335"),
        AppTheme.background,
    ]

    private let profileA: [Double] = [0.26923, 0.39904, 0.52885, 0.65385, 0.77885, 0.83413, 0.88942, 0.91707, 0.94471, 0.97236, 1.0]
    private let profileB: [Double] = [0.1, 0.25, 0.4, 0.475, 0.55, 0.6125, 0.675, 0.70625, 0.7375, 0.76875, 0.8]
    private let profileC: [Double] = [0.1, 0.25, 0.4, 0.45, 0.5, 0.55, 0.6, 0.625, 0.65, 0.675, 0.7]
    private let profileD: [Double] = [0.05, 0.15, 0.3, 0.35, 0.4, 0.45, 0.5, 0.525, 0.55, 0.575, 0.6]

    private let beamWidth: CGFloat = 100.5
    private let beamHeight: CGFloat = 565.312

    /// Beam X offsets are expressed in the Figma frame's 402-wide design space
    /// (frame node `488:7417`). On a different device width the layout would
    /// otherwise drift; we rescale at render time by `geo.size.width / 402`.
    /// The outer two pairs (±251.25, ±351.75) sit beyond the visible canvas
    /// in the Figma frame — they're kept here for fidelity with the source
    /// design and will silently render off-screen, leaving the inner four
    /// pairs as the visible beams.
    private let designFrameWidth: CGFloat = 402

    private var beams: [(offsetX: CGFloat, offsets: [Double])] {
        [
            (-351.75, profileA),
            (-251.25, profileB),
            (-150.75, profileC),
            (-50.25, profileD),
            (50.25, profileD),
            (150.75, profileC),
            (251.25, profileB),
            (351.75, profileA),
        ]
    }

    private func stops(_ offsets: [Double]) -> [Gradient.Stop] {
        zip(stopColors, offsets).map { Gradient.Stop(color: $0, location: $1) }
    }

    var body: some View {
        GeometryReader { geo in
            let scale = geo.size.width / designFrameWidth
            let scaledHeight = beamHeight * scale
            let scaledWidth = beamWidth * scale

            ZStack {
                AppTheme.background
                    .ignoresSafeArea()

                ForEach(beams.indices, id: \.self) { i in
                    let beam = beams[i]
                    // Distinct tapered shaft per beam: `EllipticalGradient`
                    // inscribed in a 100-wide × 565-tall rect gives a long
                    // narrow ellipse fading horizontally at the rect's
                    // sides — recovering the shaft silhouettes the Figma
                    // shows above the bright base.
                    Rectangle()
                        .fill(
                            EllipticalGradient(
                                gradient: Gradient(stops: stops(beam.offsets)),
                                center: UnitPoint(x: 0.5, y: 1.0),
                                startRadiusFraction: 0,
                                endRadiusFraction: 1.0
                            )
                        )
                        .frame(width: scaledWidth, height: scaledHeight)
                        .position(
                            x: geo.size.width / 2 + beam.offsetX * scale,
                            y: geo.size.height - scaledHeight / 2
                        )
                }

                // Continuous purple base spanning the full canvas width
                // and fading up to transparent. Sits beneath the shafts
                // but above the solid `AppTheme.background`, filling the
                // dark gaps between the shaft rects at their shared rect
                // edges. Mirrors the Figma render's continuous bright
                // bottom row that the SVG produces by letting each beam's
                // matrix-stretched radial gradient bleed past its rect.
                LinearGradient(
                    stops: [
                        Gradient.Stop(color: Color(hex: "#9907FF").opacity(0.85), location: 0),
                        Gradient.Stop(color: Color(hex: "#524BFF").opacity(0.55), location: 0.25),
                        Gradient.Stop(color: Color(hex: "#2E6DFE").opacity(0.30), location: 0.50),
                        Gradient.Stop(color: Color.clear, location: 1.0),
                    ],
                    startPoint: .bottom,
                    endPoint: .top
                )
                .frame(height: scaledHeight * 0.55)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
                .blendMode(.screen)
                .allowsHitTesting(false)
            }
            .compositingGroup()
        }
        .ignoresSafeArea()
        .accessibilityHidden(true)
    }
}

// MARK: - Preview

#Preview {
    SplashBeamsBackground()
}
