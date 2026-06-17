import SwiftUI

// MARK: - Wrapper view that observes the ViewModel

/// Frame-2 "Receive funds" sheet. A floating rounded card that animates up from
/// the bottom and floats above the tab bar over a dark scrim; drag down to
/// dismiss. Uses the same base-modal chrome as the onboarding sheets (capsule
/// handle, #212121 card, 24pt corners). Despite the legacy "AddFundsSheet" name,
/// this is the Receive-options modal (Figma frame 7302:7255).
struct AddFundsSheetWrapperView: View {
    @ObservedObject var viewModel: AddFundsSheetViewModel
    var onDismiss: (() -> Void)?
    var onSelectZkUser: (() -> Void)?
    var onConnectWalletTap: (() -> Void)?
    var onSelectPaymentLink: (() -> Void)?

    @State private var scrimOpacity: Double = 0
    @State private var sheetOffset: CGFloat = UIScreen.main.bounds.height
    @State private var dragOffset: CGFloat = 0
    @State private var pendingDismissWork: DispatchWorkItem?

    private var safeAreaBottom: CGFloat {
        guard let scene = UIApplication.shared.connectedScenes.first as? UIWindowScene,
              let window = scene.windows.first else { return 34 }
        return window.safeAreaInsets.bottom
    }

    var body: some View {
        ZStack(alignment: .bottom) {
            // Dark scrim (frame-2 overlay: #030303 @ 75%).
            Color(hex: "#030303")
                .opacity(scrimOpacity)
                .onTapGesture { animateDismiss() }

            AddFundsSheetContentView(
                onSelectZkUser: { onSelectZkUser?(); animateDismiss() },
                onConnectWalletTap: { onConnectWalletTap?(); animateDismiss() },
                onSelectPaymentLink: { onSelectPaymentLink?(); animateDismiss() }
            )
            .padding(.horizontal, 24)
            // Float the card above the bottom tab bar (pill + margin + safe area).
            .padding(.bottom, safeAreaBottom + 96)
            .offset(y: sheetOffset + max(dragOffset, 0))
            .gesture(
                DragGesture()
                    .onChanged { value in
                        if value.translation.height > 0 { dragOffset = value.translation.height }
                    }
                    .onEnded { value in
                        if value.translation.height > 100
                            || value.predictedEndTranslation.height > 200 {
                            animateDismiss()
                        } else {
                            withAnimation(.spring(response: 0.3, dampingFraction: 0.9)) {
                                dragOffset = 0
                            }
                        }
                    }
            )
        }
        .ignoresSafeArea()
        .allowsHitTesting(scrimOpacity > 0)
        // VoiceOver: a two-finger "escape" scrub dismisses (the scrim tap and
        // drag-down are gesture-only and invisible to assistive tech).
        .accessibilityAction(.escape) { animateDismiss() }
        .onChange(of: viewModel.visible) { newValue in
            if newValue {
                animateIn()
            } else if scrimOpacity > 0 {
                animateDismiss()
            }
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
        let work = DispatchWorkItem { [self] in onDismiss?() }
        pendingDismissWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.35, execute: work)
    }
}

// MARK: - Sheet Content

struct AddFundsSheetContentView: View {
    var onSelectZkUser: (() -> Void)?
    var onConnectWalletTap: (() -> Void)?
    var onSelectPaymentLink: (() -> Void)?

    var body: some View {
        VStack(spacing: 24) {
            // Drag handle
            Capsule()
                .fill(Color.white.opacity(0.3))
                .frame(width: 64, height: 4)
                .padding(.top, 4)

            // Frame-2 title: white→#DEDEDE near-horizontal gradient + 0.3
            // tracking. Kept local rather than via the shared TitleGradientText
            // (white→#CACACA, diagonal, no tracking) so the shared token stays
            // untouched. `.tracking` is applied to the Text directly (iOS 15-safe).
            Text("Receive funds")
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

            VStack(spacing: 8) {
                ReceiveOptionRow(
                    title: "From a zk.money user",
                    subtitle: "Share your @tag and let anyone on zk.money send to you privately.",
                    action: onSelectZkUser
                ) {
                    Image("icon-at-line", bundle: NativeUIBundle.bundle)
                        .renderingMode(.template)
                        .resizable()
                        .scaledToFit()
                        .foregroundColor(.white)
                        .frame(width: 24, height: 24)
                }

                ReceiveOptionRow(
                    title: "From an Ethereum address",
                    subtitle: "Receive from MetaMask, Coinbase, or any Ethereum wallet.",
                    action: onConnectWalletTap
                ) {
                    Image("icon-wallet-line", bundle: NativeUIBundle.bundle)
                        .renderingMode(.template)
                        .resizable()
                        .scaledToFit()
                        .foregroundColor(.white)
                        .frame(width: 24, height: 24)
                }

                ReceiveOptionRow(
                    title: "Via payment link",
                    subtitle: "Generate a shareable link. Anyone can pay you, no app needed.",
                    action: onSelectPaymentLink
                ) {
                    ChainLinkIconShape()
                        .fill(Color.white)
                        .frame(width: 20, height: 20)
                }
            }
        }
        .padding(24)
        .frame(maxWidth: .infinity)
        .background(Color(hex: "#212121"))
        .clipShape(RoundedRectangle(cornerRadius: 24))
        .shadow(color: .black.opacity(0.25), radius: 8, x: 0, y: 4)
        .accessibilityAddTraits(.isModal)
    }
}

// MARK: - Row

private struct ReceiveOptionRow<Icon: View>: View {
    let title: String
    let subtitle: String
    var action: (() -> Void)?
    @ViewBuilder var icon: () -> Icon

    var body: some View {
        Button(action: { action?() }) {
            HStack(spacing: 8) {
                ZStack { icon() }
                    .frame(width: 48, height: 48)
                    .background(AppTheme.purpleCyanGradient)
                    .clipShape(Circle())
                    .shadow(color: .black.opacity(0.1), radius: 8.5, x: 0, y: 0)

                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                        .font(.scaledSen(14, weight: .semibold, relativeTo: .body))
                        .foregroundColor(AppTheme.primaryText)
                        .multilineTextAlignment(.leading)
                    Text(subtitle)
                        .font(.scaledSen(12, weight: .regular, relativeTo: .caption))
                        .foregroundColor(AppTheme.secondaryText)
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                ChevronRightIconShape()
                    .fill(AppTheme.secondaryText)
                    .frame(width: 16, height: 16)
            }
            .padding(12)
            .frame(maxWidth: .infinity)
            .background(Color.white.opacity(0.05))
            .clipShape(RoundedRectangle(cornerRadius: 12))
        }
        .buttonStyle(ScaleButtonStyle())
        // Collapse the row to one VoiceOver element (the gradient icon is
        // decorative); announce the title and read the subtitle as a hint.
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(title)
        .accessibilityHint(subtitle)
        .accessibilityAddTraits(.isButton)
    }
}

// MARK: - Preview

#Preview {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        VStack {
            Spacer()
            AddFundsSheetContentView(
                onSelectZkUser: { print("zk_user") },
                onConnectWalletTap: { print("eth_address") },
                onSelectPaymentLink: { print("payment_link") }
            )
            .padding(.horizontal, 24)
            .padding(.bottom, 96)
        }
    }
    .colorScheme(.dark)
}
