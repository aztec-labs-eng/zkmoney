import SwiftUI

enum AppTheme {
    // MARK: - Colors (matching constants/theme.ts + Figma)

    static let background = Color(hex: "#181818")
    static let cardGradientStart = Color(hex: "#A000FF")
    static let cardGradientEnd = Color(hex: "#0099FF")
    static let cardGradientOpacity: Double = 0.1
    static let secondaryText = Color(hex: "#C2BFBF")
    static let tabBarActiveBackground = Color.white.opacity(0.2)
    static let inactiveTabText = Color(hex: "#C7CDEA")
    static let progressTrackBackground = Color(hex: "#0F100F")
    static let cardImagePlaceholder = Color(hex: "#0F100F")

    // Search bar background from Figma: rgba(255,255,255,0.03)
    static let searchBarBackground = Color.white.opacity(0.03)

    // Action button backgrounds from Figma
    static let addFundsButtonBackground = Color.white.opacity(0.2)
    static let sendFundsButtonBackground = Color.white.opacity(0.03)

    // White-to-gray gradient for icons (from Figma)
    static let iconGradient = LinearGradient(
        stops: [
            .init(color: .white, location: 0),
            .init(color: Color(hex: "#CACACA"), location: 0.712),
        ],
        startPoint: .bottom,
        endPoint: .top
    )

    // MARK: - Gradients

    static let purpleCyanGradient = LinearGradient(
        colors: [cardGradientStart, cardGradientEnd],
        startPoint: .leading,
        endPoint: .trailing
    )

    // White-to-gray title gradient from Figma
    // linear-gradient(~7deg, rgb(255, 255, 255) 30.549%, rgb(202, 202, 202) 69.527%)
    static let titleTextGradient = LinearGradient(
        stops: [
            .init(color: .white, location: 0.305),
            .init(color: Color(hex: "#CACACA"), location: 0.695),
        ],
        startPoint: .bottomLeading,
        endPoint: .topTrailing
    )

    // Card title gradient from Figma (slightly different angle ~35deg)
    static let cardTitleGradient = LinearGradient(
        stops: [
            .init(color: .white, location: 0.305),
            .init(color: Color(hex: "#CACACA"), location: 0.695),
        ],
        startPoint: .bottomLeading,
        endPoint: .topTrailing
    )

    // Accent colors used by AccountCreation and other screens
    static let purpleAccent = cardGradientStart
    static let cyanAccent = cardGradientEnd

    // Full-screen background gradient (linear approximation of radial)
    static let backgroundGradient = LinearGradient(
        stops: backgroundGradientStops,
        startPoint: .bottom,
        endPoint: .top
    )

    // MARK: - Radial background (from Figma)
    // Radial gradient centered at bottom, purple glow fading to dark

    static let backgroundGradientStops: [Gradient.Stop] = [
        .init(color: Color(hex: "#070908"), location: 0),
        .init(color: Color(hex: "#070908"), location: 0.35),
        .init(color: Color(hex: "#0D0B17"), location: 0.55),
        .init(color: Color(hex: "#1A1046"), location: 0.75),
        .init(color: Color(hex: "#2E1865"), location: 0.9),
        .init(color: Color(hex: "#3B1D84"), location: 1),
    ]
}

// MARK: - Color hex extension

extension Color {
    init(hex: String) {
        let hex = hex.trimmingCharacters(in: CharacterSet(charactersIn: "#"))
        let scanner = Scanner(string: hex)
        var rgbValue: UInt64 = 0
        scanner.scanHexInt64(&rgbValue)

        let r = Double((rgbValue & 0xFF0000) >> 16) / 255.0
        let g = Double((rgbValue & 0x00FF00) >> 8) / 255.0
        let b = Double(rgbValue & 0x0000FF) / 255.0

        self.init(red: r, green: g, blue: b)
    }
}
