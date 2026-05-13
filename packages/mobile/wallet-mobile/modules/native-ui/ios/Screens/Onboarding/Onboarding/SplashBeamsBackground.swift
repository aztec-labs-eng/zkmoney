import SwiftUI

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
            ZStack {
                AppTheme.background
                    .ignoresSafeArea()

                ForEach(beams.indices, id: \.self) { i in
                    let beam = beams[i]
                    Rectangle()
                        .fill(
                            LinearGradient(
                                stops: stops(beam.offsets),
                                startPoint: .bottom,
                                endPoint: .top
                            )
                        )
                        .frame(width: beamWidth, height: beamHeight)
                        .position(
                            x: geo.size.width / 2 + beam.offsetX,
                            y: geo.size.height - beamHeight / 2
                        )
                }
            }
        }
        .ignoresSafeArea()
        .accessibilityHidden(true)
    }
}

// MARK: - Preview

#Preview {
    SplashBeamsBackground()
}
