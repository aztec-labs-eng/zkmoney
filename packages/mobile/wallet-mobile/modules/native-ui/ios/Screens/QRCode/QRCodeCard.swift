import SwiftUI
import UIKit
import CoreImage
import CoreImage.CIFilterBuiltins

struct QRCodeCard: View {
    let payload: String
    var displayLabel: String? = nil

    private let brandGradient = LinearGradient(
        colors: [Color(hex: "#A000FF"), Color(hex: "#0099FF")],
        startPoint: .leading,
        endPoint: .trailing
    )

    var body: some View {
        VStack(spacing: 24) {
            Group {
                if let image = Self.makeQRImage(from: payload) {
                    LinearGradient(
                        colors: [Color(hex: "#A000FF"), Color(hex: "#0099FF")],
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
                } else {
                    Rectangle().fill(Color(hex: "#F0F0F0"))
                }
            }
            .frame(width: 227, height: 227)

            HStack(spacing: 4) {
                Image(systemName: "link")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundColor(.white)
                Text(displayLabel ?? payload)
                    .font(.system(size: 10, weight: .medium))
                    .tracking(-0.11)
                    .foregroundColor(Color(hex: "#FDFDFD"))
                    .lineLimit(1)
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 2)
            .background(Capsule().fill(brandGradient))
            .shadow(color: .black.opacity(0.1), radius: 5.5, x: 0, y: 0)
        }
        .padding(31)
        .frame(width: 289)
        .background(
            RoundedRectangle(cornerRadius: 10)
                .fill(.white)
        )
        .shadow(color: .black.opacity(0.05), radius: 22, x: 0, y: 0)
        .accessibilityLabel("QR payment code for \(displayLabel ?? payload)")
        .accessibilityIdentifier("qr-code-card")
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
