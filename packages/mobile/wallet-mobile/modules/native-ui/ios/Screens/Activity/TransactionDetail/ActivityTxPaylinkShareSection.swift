import SwiftUI

/// URL pill + Copy/Share buttons block, rendered in the paylink detail sheet
/// when the transaction is awaiting claim. Tapping the URL pill opens the QR
/// overlay; Copy and Share fire callbacks.
struct ActivityTxPaylinkShareSection: View {
    let claimURL: String
    let claimURLSuffix: String
    var onCopy: () -> Void = {}
    var onShare: () -> Void = {}
    var onShowQR: () -> Void = {}

    var body: some View {
        VStack(spacing: 24) {
            VStack(spacing: 4) {
                Text("Share the QR code or link to get paid")
                    .font(.system(size: 12))
                    .foregroundColor(Color(hex: "#BFC2D7"))
                    .multilineTextAlignment(.center)

                Button(action: onShowQR) {
                    HStack(spacing: 10) {
                        HStack(spacing: 0) {
                            Text(claimURL)
                                .font(.system(size: 14, weight: .bold))
                                .foregroundColor(.white)
                            Text(claimURLSuffix)
                                .font(.system(size: 14, weight: .bold))
                                .foregroundColor(.white)
                        }
                        Image(systemName: "qrcode")
                            .font(.system(size: 14, weight: .medium))
                            .foregroundColor(.white)
                    }
                }
                .buttonStyle(ScaleButtonStyle())
                .accessibilityLabel("Show QR code for payment link")
                .accessibilityIdentifier("paylink-qr-button")
            }

            HStack(spacing: 8) {
                Button(action: onCopy) {
                    HStack(spacing: 6) {
                        Image(systemName: "doc.on.doc")
                            .font(.system(size: 14, weight: .medium))
                        Text("Copy link")
                            .font(.system(size: 16, weight: .semibold))
                    }
                    .foregroundColor(.white)
                    .frame(maxWidth: .infinity)
                    .frame(height: 48)
                    .background(
                        Capsule()
                            .fill(Color(hex: "#1A1A1A"))
                            .overlay(
                                Capsule().strokeBorder(Color(hex: "#2A2A2A"), lineWidth: 1)
                            )
                    )
                }
                .buttonStyle(ScaleButtonStyle())
                .accessibilityIdentifier("paylink-copy-button")

                Button(action: onShare) {
                    HStack(spacing: 6) {
                        Text("Share")
                            .font(.system(size: 16, weight: .semibold))
                        Image(systemName: "square.and.arrow.up")
                            .font(.system(size: 14, weight: .medium))
                    }
                    .foregroundColor(.white)
                    .frame(maxWidth: .infinity)
                    .frame(height: 48)
                    .background(
                        Capsule()
                            .fill(LinearGradient(
                                colors: [Color(hex: "#A000FF"), Color(hex: "#0099FF")],
                                startPoint: .leading,
                                endPoint: .trailing
                            ))
                    )
                }
                .buttonStyle(ScaleButtonStyle())
                .accessibilityIdentifier("paylink-share-button")
            }
        }
    }
}
