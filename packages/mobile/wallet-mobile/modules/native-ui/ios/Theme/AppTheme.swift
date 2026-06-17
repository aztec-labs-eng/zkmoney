import SwiftUI

enum AppTheme {
    // MARK: - Colors (matching constants/theme.ts + Figma)

    static let background = Color(hex: "#181818")

    /// The single, homogeneous bottom-sheet surface color (the Receive-sheet
    /// look). Used by `SheetSurface`, the `appSheetPresentation()` modifier, and
    /// the content backgrounds of system `.sheet`-presented sheets so every
    /// sheet shares one surface. Slightly lighter than `background` (#181818).
    static let sheetSurface = Color(hex: "#212121")

    static let cardGradientStart = Color(hex: "#A000FF")
    static let cardGradientEnd = Color(hex: "#0099FF")
    static let cardGradientOpacity: Double = 0.1
    static let secondaryText = Color(hex: "#BFC2D7")
    static let tabBarActiveBackground = Color.white.opacity(0.2)
    static let inactiveTabText = Color(hex: "#C7CDEA")
    static let progressTrackBackground = Color(hex: "#0F100F")
    static let cardImagePlaceholder = Color(hex: "#0F100F")

    // Search bar background from Figma: rgba(255,255,255,0.03)
    static let searchBarBackground = Color.white.opacity(0.03)

    // Action button backgrounds from Figma
    static let addFundsButtonBackground = Color.white.opacity(0.2)
    static let sendFundsButtonBackground = Color.white.opacity(0.03)

    // MARK: - Semantic colors

    /// Off-white used for primary text on dark surfaces.
    static let primaryText = Color(hex: "#FDFDFD")

    /// Warning / "awaiting" accent (e.g. awaiting-claim pill, you-owe pill).
    static let accentGold = Color(hex: "#EED04E")

    /// Success accent (e.g. successful-tx pill).
    static let accentGreen = Color(hex: "#56E79D")

    /// Destructive accent (e.g. delete / cancel buttons, error text).
    static let accentPink = Color(hex: "#FE708B")

    /// Translucent pink fill used as a destructive-button or error-banner background.
    static let pinkSurface = Color(hex: "#E6657E").opacity(0.1)

    /// Amber accent — used by `TxRaceTerminalPill` for the
    /// `mined-as-original` (cancel) and `already-mined-skip` (cancel) cases
    /// where the payment went through despite the user's cancellation attempt.
    /// Picked distinct from `accentGold` (warning/awaiting) by leaning warmer.
    static let accentAmber = Color(hex: "#F5A524")

    /// Cool blue/grey accent — used by `TxRaceTerminalPill` for the
    /// `mined-as-original` / `already-mined-skip` (speedup) cases where the
    /// race was redundant but caused no harm (informational, not warning).
    static let accentBlueGrey = Color(hex: "#7AA8C7")

    /// Deep near-black used as a card / modal base. Aliases the radial-stop `#070908`.
    static let surfaceDark = Color(hex: "#070707")

    /// Hairline divider (1pt) on dark surfaces.
    static let divider = Color.white.opacity(0.08)

    /// Translucent fill used as the resting surface for cards / row groups
    /// over the dark background. Paired with a 12pt corner radius via
    /// `.cardContainer()` (see `Components/Effects/CardContainer.swift`).
    static let cardSurface = Color.white.opacity(0.05)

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

    // Same stops as `backgroundGradient` but anchored at the bottom — used by
    // launch / onboarding screens where the brand sits centered above a purple
    // glow rising from the foot of the canvas.
    static let launchBackgroundGradient = LinearGradient(
        stops: backgroundGradientStops,
        startPoint: .top,
        endPoint: .bottom
    )

    // MARK: - Radial background (from Figma)
    // Radial gradient centered at bottom, purple glow fading to dark

    static let backgroundGradientStops: [Gradient.Stop] = [
        .init(color: surfaceDark, location: 0),
        .init(color: surfaceDark, location: 0.35),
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
