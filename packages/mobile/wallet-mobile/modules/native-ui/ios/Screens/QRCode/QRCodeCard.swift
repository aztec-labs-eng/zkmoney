import SwiftUI
import UIKit
import CoreImage
import CoreImage.CIFilterBuiltins

/// Convert a claim paylink (`https://claim.zk.money/<hash>#<key>`) to its
/// actionable `zkmoney://claim/<hash>#<key>` deeplink — used as the **QR
/// payload** so a scan opens the app directly, while the displayed link text
/// keeps the clean `claim.zk.money` form. Mirrors the TS `deeplinkPaylinkUrl`
/// (`src/utils/paylinkUrl.ts`) for the copy/share value.
///
/// TEMPORARY: this is a stopgap until the `claim.zk.money` universal link is
/// set up (AASA host file + verification); revert to returning `url` unchanged
/// once it's live so the https link is used everywhere again. A non-paylink URL
/// (or one missing the hash/key) is returned unchanged (safe no-op).
func paylinkDeeplink(_ url: String) -> String {
    guard let comps = URLComponents(string: url),
          comps.host?.lowercased() == "claim.zk.money" else { return url }
    let hash = comps.path.split(separator: "/").last.map(String.init) ?? ""
    let key = comps.fragment ?? ""
    guard !hash.isEmpty, !key.isEmpty else { return url }
    return "zkmoney://claim/\(hash)#\(key)"
}

struct QRCodeCard: View {
    let payload: String
    var displayLabel: String? = nil
    /// When false, render just the QR square without the link-icon + label
    /// footer (e.g. the Receive-via-link result screen shows the link above the
    /// QR instead). Defaults to true so existing callers are unaffected.
    var showLabel: Bool = true
    /// Optional copy affordance shown at the trailing edge of the label footer
    /// (Figma "Share link to get paid" sheet). Defaults to `nil` so the
    /// receive/send paylink callers are unaffected.
    var onCopy: (() -> Void)? = nil
    /// When true, render the Figma 7585-11952 "Share link to get paid" card:
    /// **white** QR modules on a lighter inner gradient panel, inset within a
    /// saturated gradient container whose bottom band carries the link footer.
    /// This is the standard "gradient background" QR look — every in-app QR card
    /// (paylink result screens, transaction-detail overlay, share/get-paid
    /// sheets) passes `invert: true`. The default (false) gradient-modules-on-
    /// white card is kept only for the preview/legacy fallback.
    var invert: Bool = false
    /// QR error-correction level ("L" | "M" | "Q" | "H"). Lower levels emit
    /// fewer, chunkier modules — the gradient (`invert`) callers all use "M" to
    /// match the Figma grid; the white default card keeps "H".
    var correctionLevel: String = "H"

    private let brandGradient = AppTheme.purpleCyanGradient

    var body: some View {
        if invert {
            shareCard
        } else {
            defaultCard
        }
    }

    // MARK: - Default card (white card, gradient modules)
    // Legacy white style — kept for the preview/fallback only; all in-app QR
    // cards now use the gradient `invert` shareCard below.

    private var defaultCard: some View {
        VStack(spacing: 4) {
            RoundedRectangle(cornerRadius: 12)
                .fill(.white)
                .aspectRatio(1, contentMode: .fit)
                .overlay(
                    maskedModules(
                        LinearGradient(
                            colors: [AppTheme.purpleAccent, AppTheme.cyanAccent],
                            startPoint: .topLeading,
                            endPoint: .bottomTrailing
                        )
                    )
                    .padding(38)
                )

            if showLabel {
                footerRow(textColor: AppTheme.primaryText, underline: false)
            }
        }
        .padding(1)
        .frame(maxWidth: 354)
        .background(
            RoundedRectangle(cornerRadius: 12)
                .fill(brandGradient)
        )
        .shadow(color: .black.opacity(0.05), radius: 22, x: 0, y: 0)
    }

    // MARK: - Share card (Figma 7585-11952)
    // Saturated gradient container; a lighter inner panel (the gradient +
    // ~20% white → periwinkle) holds the white modules with a small quiet
    // zone; the saturated container shows as a thin border around the panel
    // and as the distinct darker footer band below it.

    private var shareCard: some View {
        // Mirrors the default card's layout (content VStack + `.background`
        // gradient that *sizes to the content*) — NOT a ZStack with a greedy
        // RoundedRectangle sibling, which would stretch the card to fill all
        // offered height. The card hugs its content: square panel + footer band.
        VStack(spacing: 6) {
            // Lighter panel: a translucent-white rounded rect over the card's
            // saturated gradient → the periwinkle panel; the saturated gradient
            // shows through everywhere else (hairline rim + footer band). CIFilter
            // bakes in its own ~1-module quiet zone, so this padding stays small —
            // the modules fill ~78% of the width, matching the Figma.
            RoundedRectangle(cornerRadius: 15)
                .fill(Color.white.opacity(0.20))
                .aspectRatio(1, contentMode: .fit)
                .overlay(maskedModules(Color.white).padding(20))

            if showLabel {
                footerRow(textColor: .white, underline: true)
            }
        }
        .padding(3)
        .frame(maxWidth: 354)
        .background(
            RoundedRectangle(cornerRadius: 18).fill(brandGradient)
        )
        .shadow(color: .black.opacity(0.05), radius: 22, x: 0, y: 0)
    }

    // MARK: - Footer (link + optional copy)

    @ViewBuilder
    private func footerRow(textColor: Color, underline: Bool) -> some View {
        let label = Text(displayLabel ?? payload)
            .font(.appCaptionMedium)
            .tracking(-0.13)
            .foregroundColor(textColor)

        HStack(spacing: 4) {
            Image(systemName: "link")
                .font(.system(size: 10, weight: .semibold))
                .foregroundColor(textColor)
            (underline ? label.underline() : label)
                .lineLimit(1)

            if let onCopy {
                CopyFeedbackButton(action: onCopy) { copied in
                    Group {
                        if copied {
                            Image(systemName: "checkmark")
                                .resizable()
                                .scaledToFit()
                                .foregroundColor(.green)
                        } else {
                            Image("icon-file-copy-line", bundle: NativeUIBundle.bundle)
                                .renderingMode(.template)
                                .resizable()
                                .scaledToFit()
                                .foregroundColor(textColor)
                        }
                    }
                    .frame(width: 14, height: 14)
                    .accessibilityLabel(copied ? "Link copied to clipboard" : "Copy link")
                    .accessibilityIdentifier("qr-card-copy")
                }
            }
        }
        .padding(.horizontal, 18)
        .padding(.top, 4)
        .padding(.bottom, 6)
    }

    // MARK: - QR rendering

    @ViewBuilder
    private func maskedModules<S: ShapeStyle>(_ fill: S) -> some View {
        if let image = Self.makeQRImage(from: payload, correctionLevel: correctionLevel) {
            Rectangle()
                .fill(fill)
                .mask(
                    Image(uiImage: image)
                        .interpolation(.none)
                        .resizable()
                        .aspectRatio(contentMode: .fit)
                        .luminanceToAlpha()
                )
        }
    }

    private static func makeQRImage(from string: String, correctionLevel: String = "H") -> UIImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(string.utf8)
        filter.correctionLevel = correctionLevel
        guard let output = filter.outputImage else { return nil }

        let inverter = CIFilter.colorInvert()
        inverter.inputImage = output
        guard let inverted = inverter.outputImage else { return nil }

        let scaled = inverted.transformed(by: CGAffineTransform(scaleX: 8, y: 8))
        let context = CIContext()
        guard let cgImage = context.createCGImage(scaled, from: scaled.extent) else { return nil }
        return UIImage(cgImage: cgImage)
    }
}

// MARK: - Preview

#Preview("Default") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        QRCodeCard(
            payload: "https://obsidion.app/pay/honktheg00se",
            displayLabel: "obsidion.app/honktheg00se"
        )
        .padding(20)
    }
}

#Preview("Share (invert)") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        QRCodeCard(
            payload: "https://honktheg00se.zk.money",
            displayLabel: "honktheg00se.zk.money",
            onCopy: {},
            invert: true,
            correctionLevel: "M"
        )
        .padding(20)
    }
}
