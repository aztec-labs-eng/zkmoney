import SwiftUI
import UIKit

/// "Share link to get paid" bottom sheet (Figma 7585-11952). Reused on Profile
/// and Contacts. Drawn as a custom *docked* overlay (dark scrim + slide-up card
/// + drag-to-dismiss) so the host screen mounted behind it shows through the
/// dimmed scrim — the same pattern as the Receive / Onchain-transfer sheets.
/// The "Scan instead" CTA presents the full-screen `QRScannerView`.
struct QRCodeView: View {
    /// Drives the present/dismiss animation. The Expo host stays mounted and
    /// toggles this so both the entrance and exit animations play.
    var visible: Bool
    let payload: String
    var displayLabel: String? = nil
    /// Called after the dismiss animation completes (scrim tap / drag-down /
    /// external hide) so React can flip its visibility state back to false.
    var onDismiss: () -> Void
    var onShare: () -> Void = {}
    var onCopy: () -> Void = {}
    var onScanResult: (String) -> Void = { _ in }

    @State private var scrimOpacity: Double = 0
    @State private var sheetOffset: CGFloat = UIScreen.main.bounds.height
    @State private var dragOffset: CGFloat = 0
    @State private var pendingDismissWork: DispatchWorkItem?
    @State private var showingScanner: Bool = false

    private var safeAreaBottom: CGFloat {
        guard let scene = UIApplication.shared.connectedScenes.first as? UIWindowScene,
              let window = scene.windows.first else { return 34 }
        return window.safeAreaInsets.bottom
    }

    var body: some View {
        ZStack {
            // Scrim dims the host (Profile / Contacts) mounted behind this overlay.
            Color(hex: "#030303")
                .opacity(scrimOpacity)
                .onTapGesture { animateDismiss() }

            VStack {
                Spacer()

                QRShareSheetContent(
                    payload: payload,
                    displayLabel: displayLabel,
                    onShare: onShare,
                    onCopy: onCopy,
                    onScanInstead: { showingScanner = true }
                )
                // Float above the bottom (rounded all corners, side + bottom
                // margins) like the Receive-funds / onboarding sheets, rather
                // than docking flush — Figma 7585-11952.
                .padding(.horizontal, 24)
                .padding(.bottom, safeAreaBottom + 24)
                .offset(y: sheetOffset + max(dragOffset, 0))
                .gesture(
                    DragGesture()
                        .onChanged { value in
                            if value.translation.height > 0 {
                                dragOffset = value.translation.height
                            }
                        }
                        .onEnded { value in
                            if value.translation.height > 100
                                || value.predictedEndTranslation.height > 200
                            {
                                animateDismiss()
                            } else {
                                withAnimation(.spring(response: 0.3, dampingFraction: 0.9)) {
                                    dragOffset = 0
                                }
                            }
                        }
                )
            }
        }
        .ignoresSafeArea()
        .allowsHitTesting(scrimOpacity > 0)
        .colorScheme(.dark)
        // VoiceOver: a two-finger "escape" scrub dismisses (the scrim tap and
        // drag-down are gesture-only and invisible to assistive tech).
        .accessibilityAction(.escape) { animateDismiss() }
        .onAppear { if visible { animateIn() } }
        .onChange(of: visible) { newValue in
            if newValue {
                animateIn()
            } else if scrimOpacity > 0 {
                animateDismiss()
            }
        }
        .fullScreenCover(isPresented: $showingScanner) {
            QRScannerView(
                onClose: { showingScanner = false },
                onScanResult: { scanned in
                    showingScanner = false
                    onScanResult(scanned)
                }
            )
        }
    }

    private func animateIn() {
        pendingDismissWork?.cancel()
        pendingDismissWork = nil
        withAnimation(.easeOut(duration: 0.3)) { scrimOpacity = 0.75 }
        withAnimation(.spring(response: 0.45, dampingFraction: 0.92)) { sheetOffset = 0 }
    }

    private func animateDismiss() {
        pendingDismissWork?.cancel()
        withAnimation(.easeIn(duration: 0.2)) { scrimOpacity = 0 }
        withAnimation(.spring(response: 0.3, dampingFraction: 0.95)) {
            sheetOffset = UIScreen.main.bounds.height
            dragOffset = 0
        }
        let work = DispatchWorkItem { onDismiss() }
        pendingDismissWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.35, execute: work)
    }
}

// MARK: - Sheet content

private struct QRShareSheetContent: View {
    let payload: String
    var displayLabel: String? = nil
    var onShare: () -> Void
    var onCopy: () -> Void
    var onScanInstead: () -> Void

    var body: some View {
        SheetSurface {
            VStack(spacing: 0) {
                // Clear the floating drag handle (overlaid 8pt from the top).
                Color.clear.frame(height: 25)

                VStack(spacing: 20) {
                    VStack(spacing: 8) {
                        Text("Share link to get paid")
                            .font(.scaledSen(24, weight: .bold, relativeTo: .title2))
                            .tracking(0.3)
                            .foregroundStyle(
                                LinearGradient(
                                    colors: [.white, Color(hex: "#DEDEDE")],
                                    startPoint: .leading,
                                    endPoint: .trailing
                                )
                            )
                            .multilineTextAlignment(.center)

                        Text("Scan to get paid by anyone, even if they are not on zk.money")
                            .font(.scaledSen(14, relativeTo: .body))
                            .foregroundColor(AppTheme.secondaryText)
                            .multilineTextAlignment(.center)
                            .fixedSize(horizontal: false, vertical: true)
                    }

                    QRCodeCard(payload: payload, displayLabel: displayLabel, onCopy: onCopy, invert: true, correctionLevel: "M")

                    shareCopyRow

                    scanInsteadButton
                }
                .padding(.horizontal, 24)
                .padding(.top, 4)
                .padding(.bottom, 24)
            }
        }
        .accessibilityAddTraits(.isModal)
    }

    /// Mirrors the Share / Copy-link row on the paylink result screen
    /// (`PaymentLinkSuccessStep`): glass "Share" + gradient "Copy link".
    private var shareCopyRow: some View {
        HStack(spacing: 8) {
            Button(action: onShare) {
                HStack(spacing: 4) {
                    Image("icon-share-forward-2-line", bundle: NativeUIBundle.bundle)
                        .renderingMode(.template)
                        .resizable()
                        .scaledToFit()
                        .frame(width: 24, height: 24)
                        .foregroundColor(.white)
                    Text("Share")
                        .font(.scaledSen(18, weight: .semibold))
                        .foregroundColor(.white)
                }
                .frame(maxWidth: .infinity)
                .frame(height: 56)
                .background(Color.white.opacity(0.1))
                .clipShape(Capsule())
                .overlay(Capsule().strokeBorder(Color.white.opacity(0.1), lineWidth: 1))
            }
            .buttonStyle(ScaleButtonStyle())
            .accessibilityLabel("Share link")

            CopyFeedbackButton(action: onCopy) { copied in
                HStack(spacing: 4) {
                    if copied {
                        Image(systemName: "checkmark")
                            .font(.system(size: 20, weight: .semibold))
                            .foregroundColor(.white)
                    } else {
                        Image("icon-file-copy-line", bundle: NativeUIBundle.bundle)
                            .renderingMode(.template)
                            .resizable()
                            .scaledToFit()
                            .frame(width: 24, height: 24)
                            .foregroundColor(.white)
                    }
                    Text(copied ? "Copied!" : "Copy link")
                        .font(.scaledSen(18, weight: .semibold))
                        .foregroundColor(.white)
                }
                .frame(maxWidth: .infinity)
                .frame(height: 56)
                .background(AppTheme.purpleCyanGradient)
                .clipShape(Capsule())
                .accessibilityLabel(copied ? "Link copied to clipboard" : "Copy link")
            }
        }
    }

    /// "Paying someone? Scan instead →" — opens the full-screen QR scanner.
    private var scanInsteadButton: some View {
        Button(action: onScanInstead) {
            HStack(spacing: 6) {
                (
                    Text("Paying someone? ")
                        .foregroundColor(AppTheme.secondaryText)
                    + Text("Scan instead")
                        .foregroundColor(.white)
                        .fontWeight(.semibold)
                )
                .font(.scaledSen(14, relativeTo: .body))

                Image(systemName: "arrow.right")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundColor(.white)
            }
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Paying someone? Scan instead")
        .accessibilityAddTraits(.isButton)
    }
}

// MARK: - Preview

#Preview("Share sheet") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        VStack {
            Spacer()
            QRShareSheetContent(
                payload: "https://honktheg00se.zk.money",
                displayLabel: "honktheg00se.zk.money",
                onShare: { print("share") },
                onCopy: { print("copy") },
                onScanInstead: { print("scan_instead") }
            )
            .padding(.horizontal, 24)
            .padding(.bottom, 40)
        }
    }
    .colorScheme(.dark)
}
