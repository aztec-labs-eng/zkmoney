import SwiftUI
import CoreImage.CIFilterBuiltins

/// Manual Transfer screen — shown when the user taps "Transfer manually" on
/// the Connect Wallet screen. Displays the CREATE2 stealth deposit address
/// so the user can send USDC from any external wallet (MetaMask in-browser,
/// hardware wallet, CEX withdrawal, etc.) without going through WalletConnect.
///
/// Matches Figma node 842:6212 — "Onchain Deposit / Add funds USDC".
struct ManualTransferContentView: View {
    @ObservedObject var viewModel: ManualTransferViewModel
    var onCopyTap: (() -> Void)?
    var onShareTap: (() -> Void)?
    var onRefreshTap: (() -> Void)?
    var onBack: (() -> Void)?

    @State private var showQR: Bool = false

    var body: some View {
        ModalContainerView(isVisible: $viewModel.visible) { animateOut in
            ZStack {
                ZStack(alignment: .top) {
                    ScrollView(.vertical, showsIndicators: false) {
                        VStack(spacing: 24) {
                            heroSection
                            infoCards
                            qrToggleSection
                        }
                        .padding(.horizontal, 24)
                        .padding(.top, 100)
                        .padding(.bottom, 16)
                    }
                    .safeAreaInset(edge: .bottom, spacing: 0) {
                        bottomActions
                            .padding(.horizontal, 24)
                            .padding(.bottom, 16)
                    }

                    ScreenNavBar(title: "Onchain Deposit", onLeading: dismissBack(animateOut: animateOut))
                        .padding(.horizontal, 16)
                        .background(alignment: .top) {
                            ModalTopBarBackdrop(maskFadeStart: 0.5)
                                .ignoresSafeArea(edges: .top)
                                .allowsHitTesting(false)
                        }
                }

                // QR modal overlay — dimmed backdrop + gradient-bordered QR card.
                // Tapping anywhere outside (or inside) the card dismisses the
                // overlay. Matches Figma node 2377:4593.
                if showQR {
                    qrModalOverlay
                        .transition(.opacity)
                }
            }
        }
    }

    /// Protocol fee deducted from the deposit before it lands on L2.
    private var feeText: String {
        let formatter = NumberFormatter()
        formatter.numberStyle = .currency
        formatter.currencySymbol = "$"
        formatter.minimumFractionDigits = 2
        formatter.maximumFractionDigits = 2
        return formatter.string(from: NSNumber(value: viewModel.depositFeeUsd)) ?? "$0.00"
    }

    private func dismissBack(animateOut: @escaping () -> Void) -> () -> Void {
        return {
            animateOut()
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                onBack?()
            }
        }
    }

    // MARK: - Hero Section

    private var heroSection: some View {
        VStack(spacing: 4) {
            // USDC icon — use SF Symbol as a fallback since we don't have a
            // bundled asset for USDC. If a logo URL is passed through the
            // ViewModel we honor it.
            if let url = viewModel.tokenLogoUrl, let imageURL = URL(string: url) {
                AsyncImage(url: imageURL) { phase in
                    switch phase {
                    case .success(let image):
                        image
                            .resizable()
                            .aspectRatio(contentMode: .fit)
                    default:
                        tokenIconPlaceholder
                    }
                }
                .frame(width: 64, height: 64)
                .clipShape(Circle())
            } else {
                tokenIconPlaceholder
                    .frame(width: 64, height: 64)
            }

            Text("Add funds \(viewModel.tokenSymbol)")
                .font(.system(size: 28, weight: .semibold))
                .foregroundStyle(AppTheme.titleTextGradient)
                .multilineTextAlignment(.center)
                .padding(.top, 4)

            Text("Send \(viewModel.tokenSymbol) on Ethereum to this address to activate your link.")
                .font(.appBodySmall)
                .foregroundColor(Color(hex: "#B4B4B4"))
                .multilineTextAlignment(.center)
                .lineSpacing(4)
                .padding(.top, 4)
                .frame(maxWidth: 260)

            warningBanner
                .padding(.top, 12)

            if !viewModel.validityNote.isEmpty {
                validityBanner
                    .padding(.top, 4)
            }
        }
    }

    private var tokenIconPlaceholder: some View {
        ZStack {
            Circle()
                .fill(Color(hex: "#2775CA"))  // USDC brand blue
            Text("$")
                .font(.system(size: 28, weight: .bold))
                .foregroundColor(.white)
        }
    }

    private var warningBanner: some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.appBody)
                .foregroundColor(Color(hex: "#F8E083"))
                .padding(.top, 2)

            Text("The current address only supports depositing \(viewModel.tokenSymbol) on Ethereum (ERC20), depositing other assets will result in loss.")
                .font(.appCaption)
                .foregroundColor(Color(hex: "#B4B4B4"))
                .lineSpacing(4)

            Spacer(minLength: 0)
        }
        .padding(10)
        .background(Color(hex: "#F8E083").opacity(0.1))
        .clipShape(RoundedRectangle(cornerRadius: 8))
    }

    /// Address-lifetime caveat (single-use, short validity). Rendered only
    /// when the React side supplies a note — the legacy stealth addresses
    /// have no expiry and pass none.
    private var validityBanner: some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: "clock.fill")
                .font(.appBody)
                .foregroundColor(Color(hex: "#8FB8F8"))
                .padding(.top, 2)

            Text(viewModel.validityNote)
                .font(.appCaption)
                .foregroundColor(Color(hex: "#B4B4B4"))
                .lineSpacing(4)

            Spacer(minLength: 0)
        }
        .padding(10)
        .background(Color(hex: "#8FB8F8").opacity(0.1))
        .clipShape(RoundedRectangle(cornerRadius: 8))
    }

    // MARK: - Info Cards

    private var infoCards: some View {
        VStack(spacing: 8) {
            infoCard(label: "Network", value: viewModel.networkName) {
                Image(systemName: "diamond.fill")
                    .font(.system(size: 16))
                    .foregroundColor(.white)
                    .frame(width: 24, height: 24)
                    .background(AppTheme.divider)
                    .clipShape(Circle())
            }

            infoCard(label: "Token", value: viewModel.tokenSymbol) {
                // USDC logo — match the hero placeholder for consistency
                ZStack {
                    Circle()
                        .fill(Color(hex: "#2775CA"))
                    Text("$")
                        .font(.appCaptionMedium)
                        .foregroundColor(.white)
                }
                .frame(width: 24, height: 24)
            }

            infoCard(label: "Fee", value: feeText) {
                Image(systemName: "minus.circle")
                    .font(.system(size: 16))
                    .foregroundColor(.white)
                    .frame(width: 24, height: 24)
            }

            destinationAddressCard
        }
    }

    private func infoCard<Trailing: View>(
        label: String,
        value: String,
        @ViewBuilder trailing: () -> Trailing
    ) -> some View {
        HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 12) {
                Text(label)
                    .font(.appCaptionMedium)
                    .foregroundColor(Color(hex: "#B4B4B4"))
                Text(value)
                    .font(.appBodySemibold)
                    .foregroundColor(.white)
            }
            Spacer(minLength: 0)
            trailing()
        }
        .padding(12)
        .cardContainer()
    }

    private var destinationAddressCard: some View {
        HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 12) {
                Text("Destination Address")
                    .font(.appCaptionMedium)
                    .foregroundColor(Color(hex: "#B4B4B4"))
                addressText
            }
            Spacer(minLength: 0)
            Button(action: { onRefreshTap?() }) {
                if viewModel.isGenerating {
                    ProgressView()
                        .tint(.white)
                        .scaleEffect(0.7)
                        .frame(width: 24, height: 24)
                } else {
                    Image(systemName: "arrow.triangle.2.circlepath")
                        .font(.appCardTitle)
                        .foregroundColor(.white)
                        .frame(width: 24, height: 24)
                }
            }
            .buttonStyle(ScaleButtonStyle())
            .disabled(viewModel.isGenerating)
        }
        .padding(12)
        .cardContainer()
    }

    /// Renders the deposit address with bold first-6 and last-4 hex chars and
    /// a dimmed middle, matching the Figma styling.
    private var addressText: some View {
        let address = viewModel.depositAddress
        let prefixLen = 6
        let suffixLen = 4
        let showTruncated = address.count > prefixLen + suffixLen

        return Group {
            if showTruncated {
                let prefix = String(address.prefix(prefixLen))
                let suffix = String(address.suffix(suffixLen))
                let middle = String(address.dropFirst(prefixLen).dropLast(suffixLen))
                (
                    Text(prefix)
                        .font(.appBodySemibold)
                        .foregroundColor(AppTheme.primaryText)
                    + Text(middle)
                        .font(.appBody)
                        .foregroundColor(Color(hex: "#B4B4B4"))
                    + Text(suffix)
                        .font(.appBodySemibold)
                        .foregroundColor(AppTheme.primaryText)
                )
                .lineLimit(1)
                .truncationMode(.middle)
            } else {
                Text(address.isEmpty ? "Generating…" : address)
                    .font(.appBody)
                    .foregroundColor(Color(hex: "#B4B4B4"))
                    .lineLimit(1)
            }
        }
    }

    // MARK: - QR Toggle Section

    private var qrToggleSection: some View {
        VStack(spacing: 4) {
            Text("Copy the address or scan the QR code")
                .font(.appCaption)
                .foregroundColor(Color(hex: "#B4B4B4"))

            Button(action: {
                guard !viewModel.depositAddress.isEmpty else { return }
                withAnimation(.easeOut(duration: 0.2)) {
                    showQR = true
                }
            }) {
                HStack(spacing: 10) {
                    Text("Show QR code")
                        .font(.appBodySemibold)
                        .foregroundColor(.white)
                    Image(systemName: "qrcode")
                        .font(.appCardTitle)
                        .foregroundColor(.white)
                }
            }
            .buttonStyle(ScaleButtonStyle())
            .disabled(viewModel.depositAddress.isEmpty)
            .opacity(viewModel.depositAddress.isEmpty ? 0.5 : 1.0)
        }
    }

    // MARK: - QR Modal Overlay

    private var qrModalOverlay: some View {
        ZStack {
            // Dimmed backdrop. Tap anywhere to dismiss.
            Color(hex: "#030303")
                .opacity(0.85)
                .ignoresSafeArea()
                .onTapGesture {
                    withAnimation(.easeIn(duration: 0.15)) {
                        showQR = false
                    }
                }

            // Gradient QR card (white modules on a gradient panel). Tapping the
            // card itself also dismisses so the user doesn't have to aim at the
            // backdrop.
            qrCard
                .onTapGesture {
                    withAnimation(.easeIn(duration: 0.15)) {
                        showQR = false
                    }
                }
                .padding(.horizontal, 24)
        }
    }

    private var qrCard: some View {
        // Mirrors `QRCodeCard`'s gradient `invert` style (Figma 7585-11952):
        // **white** QR modules on a lighter translucent-white panel, inset
        // within a saturated gradient container whose bottom band carries the
        // caption — the same "gradient background" QR look used across the
        // paylink result / share sheets. Kept inline (not `QRCodeCard`) because
        // the footer here is a descriptive caption, not a tappable link, and
        // the payload is built in React as an EIP-681 URI so the QR and the
        // Share button stay in sync — both point at the same string.
        //
        // `qrImage` returns an image with a true alpha channel (opaque cells,
        // transparent background), so SwiftUI's `.mask` modifier paints the
        // cells white over the lighter panel.
        VStack(spacing: 6) {
            RoundedRectangle(cornerRadius: 15)
                .fill(Color.white.opacity(0.20))
                .aspectRatio(1, contentMode: .fit)
                .overlay(
                    Group {
                        if !viewModel.qrPayload.isEmpty,
                           let qr = Self.qrImage(for: viewModel.qrPayload) {
                            Color.white
                                .mask(
                                    Image(uiImage: qr)
                                        .interpolation(.none)
                                        .resizable()
                                        .scaledToFit()
                                )
                                .padding(20)
                        }
                    }
                )

            Text("Share your address through QR code")
                .font(.appCaptionMedium)
                .foregroundColor(.white)
                .padding(.horizontal, 18)
                .padding(.top, 4)
                .padding(.bottom, 6)
        }
        .padding(3)
        .frame(maxWidth: 354)
        .background(
            RoundedRectangle(cornerRadius: 18).fill(AppTheme.purpleCyanGradient)
        )
        .shadow(color: .black.opacity(0.05), radius: 22, x: 0, y: 0)
    }

    /// Native Core Image QR code generation.
    ///
    /// `CIQRCodeGenerator` outputs a black-on-white bitmap. To use it as a
    /// SwiftUI `.mask` source we need opaque cells on a transparent
    /// background, which means a three-filter pipeline:
    ///   1. `CIQRCodeGenerator`  → black cells on white
    ///   2. `CIColorInvert`      → white cells on black (luminance flipped)
    ///   3. `CIMaskToAlpha`      → luminance → alpha: white becomes opaque,
    ///                             black becomes transparent
    ///
    /// The result: opaque QR cells on a transparent background. A
    /// `LinearGradient` view rendered behind this image (via SwiftUI's
    /// `.mask` modifier) shows through exactly where the cells are.
    static func qrImage(for string: String) -> UIImage? {
        let context = CIContext()

        let generator = CIFilter.qrCodeGenerator()
        generator.message = Data(string.utf8)
        generator.correctionLevel = "M"
        guard let rawOutput = generator.outputImage else { return nil }

        let invert = CIFilter.colorInvert()
        invert.inputImage = rawOutput
        guard let inverted = invert.outputImage else { return nil }

        let maskToAlpha = CIFilter.maskToAlpha()
        maskToAlpha.inputImage = inverted
        guard let alphaOnly = maskToAlpha.outputImage else { return nil }

        // Scale 10× before rasterization so the cells are crisp on
        // high-density displays. `.interpolation(.none)` on the Image view
        // keeps edges sharp at whatever final render size SwiftUI picks.
        let scaled = alphaOnly.transformed(by: CGAffineTransform(scaleX: 10, y: 10))
        guard let cgImage = context.createCGImage(scaled, from: scaled.extent)
        else { return nil }
        return UIImage(cgImage: cgImage)
    }

    // MARK: - Bottom Actions

    private var bottomActions: some View {
        VStack(spacing: 16) {
            CopyFeedbackButton(action: { onCopyTap?() }) { copied in
                HStack(spacing: 8) {
                    Image(systemName: copied ? "checkmark" : "square.on.square")
                        .font(.appSectionHead)
                        .foregroundColor(.white)
                    Text(copied ? "Copied!" : "Copy address")
                        .font(.appCardTitle)
                        .foregroundColor(.white)
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 14)
                .background(AppTheme.purpleCyanGradient)
                .clipShape(Capsule())
            }
            .disabled(viewModel.depositAddress.isEmpty)
            .opacity(viewModel.depositAddress.isEmpty ? 0.5 : 1.0)

            Button(action: { onShareTap?() }) {
                HStack(spacing: 4) {
                    Text("Share address")
                        .font(.appBodyMedium)
                        .foregroundColor(.white)
                    Image(systemName: "arrow.up.right")
                        .font(.appBodySemibold)
                        .foregroundColor(.white)
                }
            }
            .buttonStyle(ScaleButtonStyle())
            .disabled(viewModel.depositAddress.isEmpty)
            .opacity(viewModel.depositAddress.isEmpty ? 0.5 : 1.0)
        }
    }
}

// MARK: - Preview

#Preview("With Address") {
    let vm = ManualTransferViewModel()
    vm.visible = true
    vm.depositAddress = "0x742d35Cc6634C0532925a3b844Bc9e7595f0bEb0"
    vm.tokenSymbol = "USDC"
    vm.networkName = "Ethereum (ERC20)"
    vm.qrPayload = "ethereum:0x742d35Cc6634C0532925a3b844Bc9e7595f0bEb0"
    return ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        ManualTransferContentView(
            viewModel: vm,
            onCopyTap: { print("copy") },
            onShareTap: { print("share") },
            onRefreshTap: { print("refresh") },
            onBack: { print("back") }
        )
    }
}

#Preview("Generating") {
    let vm = ManualTransferViewModel()
    vm.visible = true
    vm.depositAddress = ""
    vm.tokenSymbol = "USDC"
    vm.networkName = "Ethereum (ERC20)"
    vm.isGenerating = true
    return ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        ManualTransferContentView(
            viewModel: vm,
            onCopyTap: { print("copy") },
            onShareTap: { print("share") },
            onRefreshTap: { print("refresh") },
            onBack: { print("back") }
        )
    }
}
