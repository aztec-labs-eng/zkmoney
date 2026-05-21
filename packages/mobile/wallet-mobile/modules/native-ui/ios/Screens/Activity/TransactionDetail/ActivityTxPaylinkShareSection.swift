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

    @State private var linkCopied: Bool = false
    @State private var copiedResetWork: DispatchWorkItem?

    var body: some View {
        VStack(spacing: 24) {
            VStack(spacing: 4) {
                Text("Share the QR code or link to get paid")
                    .font(.appCaption)
                    .foregroundColor(AppTheme.secondaryText)
                    .multilineTextAlignment(.center)

                Button(action: onShowQR) {
                    HStack(spacing: 10) {
                        HStack(spacing: 0) {
                            Text(claimURL)
                                .font(.appBodySemibold)
                                .foregroundColor(.white)
                            Text(claimURLSuffix)
                                .font(.appBodySemibold)
                                .foregroundColor(.white)
                        }
                        Image(systemName: "qrcode")
                            .font(.appBodyMedium)
                            .foregroundColor(.white)
                    }
                }
                .buttonStyle(ScaleButtonStyle())
                .accessibilityLabel("Show QR code for payment link")
                .accessibilityIdentifier("paylink-qr-button")
            }

            HStack(spacing: 8) {
                Button(action: {
                    onCopy()
                    withAnimation(.spring(response: 0.3, dampingFraction: 0.8)) {
                        linkCopied = true
                    }
                    copiedResetWork?.cancel()
                    let work = DispatchWorkItem {
                        withAnimation(.spring(response: 0.3, dampingFraction: 0.8)) {
                            linkCopied = false
                        }
                    }
                    copiedResetWork = work
                    DispatchQueue.main.asyncAfter(deadline: .now() + 2, execute: work)
                }) {
                    HStack(spacing: 6) {
                        Image(systemName: linkCopied ? "checkmark" : "doc.on.doc")
                            .font(.appBodyMedium)
                        Text(linkCopied ? "Copied!" : "Copy link")
                            .font(.appCardTitle)
                    }
                    .foregroundColor(.white)
                    .frame(maxWidth: .infinity)
                    .frame(height: 48)
                    .background(
                        Capsule()
                            .fill(linkCopied ? Color.green.opacity(0.2) : Color(hex: "#1A1A1A"))
                            .overlay(
                                Capsule().strokeBorder(Color(hex: "#2A2A2A"), lineWidth: 1)
                            )
                    )
                }
                .buttonStyle(ScaleButtonStyle())
                .accessibilityIdentifier("paylink-copy-button")
                .accessibilityLabel(linkCopied ? "Link copied to clipboard" : "Copy payment link")

                Button(action: onShare) {
                    HStack(spacing: 6) {
                        Text("Share")
                            .font(.appCardTitle)
                        Image(systemName: "square.and.arrow.up")
                            .font(.appBodyMedium)
                    }
                    .foregroundColor(.white)
                    .frame(maxWidth: .infinity)
                    .frame(height: 48)
                    .background(
                        Capsule()
                            .fill(AppTheme.purpleCyanGradient)
                    )
                }
                .buttonStyle(ScaleButtonStyle())
                .accessibilityIdentifier("paylink-share-button")
            }
        }
    }
}

// MARK: - Preview

#Preview {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        ActivityTxPaylinkShareSection(
            claimURL: "claim.zk.money/TqJhPA29zWKU5",
            claimURLSuffix: "(...)",
            onCopy: { print("copy") },
            onShare: { print("share") },
            onShowQR: { print("show_qr") }
        )
        .padding(24)
    }
}
