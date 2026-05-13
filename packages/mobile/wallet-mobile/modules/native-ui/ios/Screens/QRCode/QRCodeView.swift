import SwiftUI

struct QRCodeView: View {
    let userName: String
    let userHandle: String
    let payload: String
    var displayLabel: String? = nil
    var onBack: () -> Void
    var onHelp: () -> Void = {}
    var onShare: () -> Void = {}
    var onScan: () -> Void = {}
    var onScanResult: (String) -> Void = { _ in }

    @State private var showingScanner: Bool = false

    private let nameGradient = LinearGradient(
        colors: [.white, Color(hex: "#DEDEDE")],
        startPoint: .leading,
        endPoint: .trailing
    )

    var body: some View {
        ZStack(alignment: .top) {
            AuroraBackground()

            VStack(spacing: 16) {
                VStack(spacing: 12) {
                    StoryRingAvatar(
                        name: userName,
                        size: 74,
                        ringWidth: 3,
                        ringGap: 3,
                        hasUnviewedStory: true
                    )

                    VStack(spacing: 0) {
                        Text(userName)
                            .font(.system(size: 26, weight: .semibold))
                            .foregroundStyle(nameGradient)
                        Text(userHandle)
                            .font(.appBodyMedium)
                            .foregroundColor(Color(hex: "#BAB7C0"))
                    }
                }

                QRCodeCard(payload: payload, displayLabel: displayLabel)

                HomeQuickActionsRow(actions: [
                    HomeQuickAction(title: "Share", assetName: "qr-action-share", action: onShare),
                    HomeQuickAction(title: "Scan", assetName: "qr-action-scan", action: {
                        showingScanner = true
                        onScan()
                    }),
                ])
                .frame(maxWidth: 290)
            }
            .padding(.horizontal, 24)
            .padding(.top, 76)

            topNav
        }
        .colorScheme(.dark)
        .fullScreenCover(isPresented: $showingScanner) {
            QRScannerView(
                onClose: { showingScanner = false },
                onScanResult: { payload in
                    onScanResult(payload)
                    showingScanner = false
                }
            )
        }
    }

    private var topNav: some View {
        HStack {
            GlassCircleButton(action: onBack, accessibilityLabel: "Back") {
                Image(systemName: "arrow.left")
                    .font(.appCardTitle)
                    .foregroundColor(.white)
            }
            .accessibilityIdentifier("qr-back")

            Spacer()

            Button(action: onHelp) {
                Image(systemName: "questionmark")
                    .font(.appCardTitle)
                    .foregroundColor(.white)
                    .frame(width: 40, height: 40)
                    .background(
                        Circle()
                            .fill(
                                LinearGradient(
                                    colors: [
                                        AppTheme.purpleAccent.opacity(0.15),
                                        AppTheme.cyanAccent.opacity(0.15),
                                    ],
                                    startPoint: .leading,
                                    endPoint: .trailing
                                )
                            )
                    )
                    .overlay(Circle().strokeBorder(Color.white.opacity(0.1), lineWidth: 1))
                    .shadow(color: .black.opacity(0.1), radius: 5.5, x: 0, y: 0)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Help")
            .accessibilityIdentifier("qr-help")
        }
        .padding(.horizontal, 16)
        .padding(.top, 60)
    }
}

// MARK: - Preview

#Preview {
    QRCodeView(
        userName: "Honk",
        userHandle: "@honktheg00se",
        payload: "https://obsidion.app/pay/honktheg00se",
        displayLabel: "obsidion.app/honktheg00se",
        onBack: { print("back") },
        onHelp: { print("help") },
        onShare: { print("share") },
        onScan: { print("scan") },
        onScanResult: { result in print("result_\(result)") }
    )
}
