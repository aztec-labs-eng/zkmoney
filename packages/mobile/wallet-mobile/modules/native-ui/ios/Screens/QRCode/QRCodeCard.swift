import SwiftUI
import UIKit
import CoreImage
import CoreImage.CIFilterBuiltins

struct QRCodeCard: View {
    let payload: String
    var displayLabel: String? = nil
    /// When false, render just the QR square without the link-icon + label
    /// footer (e.g. the Receive-via-link result screen shows the link above the
    /// QR instead). Defaults to true so existing callers are unaffected.
    var showLabel: Bool = true

    private let brandGradient = AppTheme.purpleCyanGradient

    var body: some View {
        VStack(spacing: 4) {
            RoundedRectangle(cornerRadius: 12)
                .fill(.white)
                .aspectRatio(1, contentMode: .fit)
                .overlay(
                    Group {
                        if let image = Self.makeQRImage(from: payload) {
                            LinearGradient(
                                colors: [AppTheme.purpleAccent, AppTheme.cyanAccent],
                                startPoint: .topLeading,
                                endPoint: .bottomTrailing
                            )
                            .mask(
                                Image(uiImage: image)
                                    .interpolation(.none)
                                    .resizable()
                                    .aspectRatio(contentMode: .fit)
                                    .luminanceToAlpha()
                            )
                        }
                    }
                    .padding(38)
                )

            if showLabel {
                HStack(spacing: 4) {
                    Image(systemName: "link")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundColor(.white)
                    Text(displayLabel ?? payload)
                        .font(.appCaptionMedium)
                        .tracking(-0.13)
                        .foregroundColor(AppTheme.primaryText)
                        .lineLimit(1)
                }
                .padding(.horizontal, 18)
                .padding(.top, 4)
                .padding(.bottom, 6)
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

    private static func makeQRImage(from string: String) -> UIImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(string.utf8)
        filter.correctionLevel = "H"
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

#Preview {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        QRCodeCard(
            payload: "https://obsidion.app/pay/honktheg00se",
            displayLabel: "obsidion.app/honktheg00se"
        )
        .padding(20)
    }
}