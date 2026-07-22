import SwiftUI

/// Underlined claim link + Copy/Share buttons, rendered in the paylink detail
/// sheet (Figma 8233-7531). Tapping the link copies it; the dedicated Copy and
/// Share buttons fire their callbacks. Uses the exact Figma glyphs
/// (`icon-file-copy-line` / `icon-share-forward-2-line`), matching the sibling
/// "money via link" screens.
struct ActivityTxPaylinkShareSection: View {
    let claimURL: String
    let claimURLSuffix: String
    var onCopy: () -> Void = {}
    var onShare: () -> Void = {}

    var body: some View {
        VStack(spacing: 16) {
            Button(action: onCopy) {
                HStack(spacing: 4) {
                    Text(claimURL + claimURLSuffix)
                        .font(.scaledSen(16, weight: .medium))
                        .tracking(-0.176)
                        .foregroundColor(.white)
                        .underline()
                        .lineLimit(1)
                        .truncationMode(.middle)
                    Image("icon-file-copy-line", bundle: NativeUIBundle.bundle)
                        .renderingMode(.template)
                        .resizable()
                        .scaledToFit()
                        .frame(width: 16, height: 16)
                        .foregroundColor(.white)
                }
            }
            .buttonStyle(ScaleButtonStyle())
            .accessibilityLabel("Copy payment link")
            .accessibilityIdentifier("paylink-link")

            HStack(spacing: 12) {
                CopyFeedbackButton(action: onCopy) { copied in
                    HStack(spacing: 6) {
                        if copied {
                            Image(systemName: "checkmark")
                                .font(.system(size: 16, weight: .semibold))
                                .foregroundColor(.white)
                        } else {
                            Image("icon-file-copy-line", bundle: NativeUIBundle.bundle)
                                .renderingMode(.template)
                                .resizable()
                                .scaledToFit()
                                .frame(width: 18, height: 18)
                                .foregroundColor(.white)
                        }
                        Text(copied ? "Copied!" : "Copy link")
                            .font(.scaledSen(14, weight: .semibold))
                            .foregroundColor(.white)
                    }
                    .frame(maxWidth: .infinity)
                    .frame(height: 38)
                    .background(Color.white.opacity(0.1))
                    .clipShape(Capsule())
                    .overlay(Capsule().strokeBorder(Color.white.opacity(0.1), lineWidth: 1))
                    .accessibilityLabel(copied ? "Link copied to clipboard" : "Copy payment link")
                }
                .accessibilityIdentifier("paylink-copy-button")

                Button(action: onShare) {
                    HStack(spacing: 6) {
                        Image("icon-share-forward-2-line", bundle: NativeUIBundle.bundle)
                            .renderingMode(.template)
                            .resizable()
                            .scaledToFit()
                            .frame(width: 18, height: 18)
                            .foregroundColor(.white)
                        Text("Share")
                            .font(.scaledSen(14, weight: .semibold))
                            .foregroundColor(.white)
                    }
                    .frame(maxWidth: .infinity)
                    .frame(height: 38)
                    .background(AppTheme.purpleCyanGradient)
                    .clipShape(Capsule())
                }
                .buttonStyle(ScaleButtonStyle())
                .accessibilityIdentifier("paylink-share-button")
            }
        }
    }
}

// MARK: - Preview

#Preview("Default") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        ActivityTxPaylinkShareSection(
            claimURL: "paylink.zk.money/claim#TqJhPA29zWKU5",
            claimURLSuffix: "(...)",
            onCopy: { print("copy") },
            onShare: { print("share") }
        )
        .padding(24)
    }
}
