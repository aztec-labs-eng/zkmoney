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
    @State private var copiedFeedback: Bool = false

    var body: some View {
        ModalContainerView(isVisible: $viewModel.visible) { animateOut in
            ZStack {
                VStack(spacing: 0) {
                    navBar(animateOut: animateOut)
                        .padding(.horizontal, 16)

                    ScrollView(.vertical, showsIndicators: false) {
                        VStack(spacing: 24) {
                            heroSection
                            infoCards
                            qrToggleSection
                        }
                        .padding(.horizontal, 24)
                        .padding(.top, 8)
                        .padding(.bottom, 16)
                    }

                    bottomActions
                        .padding(.horizontal, 24)
                        .padding(.bottom, 16)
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

    // MARK: - Nav Bar

    private func navBar(animateOut: @escaping () -> Void) -> some View {
        HStack {
            Button(action: {
                animateOut()
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                    onBack?()
                }
            }) {
                BackArrowShape()
                    .fill(Color.white)
                    .frame(width: 13, height: 11.25)
            }
            .frame(width: 40, height: 40)
            .modifier(LiquidGlassCircleModifier(
                fallbackColor: Color.white.opacity(0.03),
                shadowColor: .black.opacity(0.1),
                shadowRadius: 5.5
            ))

            Spacer()

            Text("Onchain Deposit")
                .font(.system(size: 18, weight: .semibold))
                .foregroundColor(.white)

            Spacer()

            Color.clear
                .frame(width: 40, height: 40)
        }
        .padding(.vertical, 13)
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
                .font(.system(size: 13, weight: .regular))
                .foregroundColor(Color(hex: "#B4B4B4"))
                .multilineTextAlignment(.center)
                .lineSpacing(4)
                .padding(.top, 4)
                .frame(maxWidth: 260)

            warningBanner
                .padding(.top, 12)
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
                .font(.system(size: 14))
                .foregroundColor(Color(hex: "#F8E083"))
                .padding(.top, 2)

            Text("The current address only supports depositing \(viewModel.tokenSymbol) on Ethereum (ERC20), depositing other assets will result in loss.")
                .font(.system(size: 12, weight: .regular))
                .foregroundColor(Color(hex: "#B4B4B4"))
                .lineSpacing(4)

            Spacer(minLength: 0)
        }
        .padding(10)
        .background(Color(hex: "#F8E083").opacity(0.1))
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
                    .background(Color.white.opacity(0.08))
                    .clipShape(Circle())
            }

            infoCard(label: "Token", value: viewModel.tokenSymbol) {
                // USDC logo — match the hero placeholder for consistency
                ZStack {
                    Circle()
                        .fill(Color(hex: "#2775CA"))
                    Text("$")
                        .font(.system(size: 12, weight: .bold))
                        .foregroundColor(.white)
                }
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
                    .font(.system(size: 12, weight: .medium))
                    .foregroundColor(Color(hex: "#B4B4B4"))
                Text(value)
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundColor(.white)
            }
            Spacer(minLength: 0)
            trailing()
        }
        .padding(12)
        .background(Color.white.opacity(0.05))
        .clipShape(RoundedRectangle(cornerRadius: 12))
    }

    private var destinationAddressCard: some View {
        HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 12) {
                Text("Destination Address")
                    .font(.system(size: 12, weight: .medium))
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
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundColor(.white)
                        .frame(width: 24, height: 24)
                }
            }
            .buttonStyle(ScaleButtonStyle())
            .disabled(viewModel.isGenerating)
        }
        .padding(12)
        .background(Color.white.opacity(0.05))
        .clipShape(RoundedRectangle(cornerRadius: 12))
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
                        .font(.system(size: 14, weight: .bold))
                        .foregroundColor(Color(hex: "#FDFDFD"))
                    + Text(middle)
                        .font(.system(size: 14, weight: .regular))
                        .foregroundColor(Color(hex: "#B4B4B4"))
                    + Text(suffix)
                        .font(.system(size: 14, weight: .bold))
                        .foregroundColor(Color(hex: "#FDFDFD"))
                )
                .lineLimit(1)
                .truncationMode(.middle)
            } else {
                Text(address.isEmpty ? "Generating…" : address)
                    .font(.system(size: 14, weight: .regular))
                    .foregroundColor(Color(hex: "#B4B4B4"))
                    .lineLimit(1)
            }
        }
    }

    // MARK: - QR Toggle Section

    private var qrToggleSection: some View {
        VStack(spacing: 4) {
            Text("Copy the address or scan the QR code")
                .font(.system(size: 12, weight: .regular))
                .foregroundColor(Color(hex: "#B4B4B4"))

            Button(action: {
                guard !viewModel.depositAddress.isEmpty else { return }
                withAnimation(.easeOut(duration: 0.2)) {
                    showQR = true
                }
            }) {
                HStack(spacing: 10) {
                    Text("Show QR code")
                        .font(.system(size: 14, weight: .bold))
                        .foregroundColor(.white)
                    Image(systemName: "qrcode")
                        .font(.system(size: 16, weight: .semibold))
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

            // Gradient-bordered QR card. Tapping the card itself also
            // dismisses so the user doesn't have to aim at the backdrop.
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
        VStack(spacing: 4) {
            // White QR panel. `qrImage` returns an image with a true alpha
            // channel (opaque cells, transparent background), so SwiftUI's
            // `.mask` modifier colors the cells with the purple→cyan gradient.
            //
            // The QR payload is built in React as an EIP-681 URI so the
            // QR and the Share button stay in sync — both point at the same
            // string. The Swift side is just a renderer here.
            ZStack {
                Color.white

                if !viewModel.qrPayload.isEmpty,
                   let qr = Self.qrImage(for: viewModel.qrPayload) {
                    AppTheme.purpleCyanGradient
                        .mask(
                            Image(uiImage: qr)
                                .interpolation(.none)
                                .resizable()
                                .scaledToFit()
                        )
                        .padding(24)
                }
            }
            .aspectRatio(1, contentMode: .fit)
            .clipShape(RoundedRectangle(cornerRadius: 12))

            Text("Share your address through QR code")
                .font(.system(size: 12, weight: .bold))
                .foregroundColor(.white)
                .padding(.horizontal, 18)
                .padding(.top, 4)
                .padding(.bottom, 6)
        }
        .padding(1)
        .background(
            LinearGradient(
                colors: [Color(hex: "#A000FF"), Color(hex: "#0099FF")],
                startPoint: .leading,
                endPoint: .trailing
            )
        )
        .clipShape(RoundedRectangle(cornerRadius: 12))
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
            Button(action: {
                onCopyTap?()
                withAnimation(.easeInOut(duration: 0.15)) {
                    copiedFeedback = true
                }
                DispatchQueue.main.asyncAfter(deadline: .now() + 2) {
                    withAnimation(.easeInOut(duration: 0.15)) {
                        copiedFeedback = false
                    }
                }
            }) {
                HStack(spacing: 8) {
                    Image(systemName: copiedFeedback ? "checkmark" : "square.on.square")
                        .font(.system(size: 18, weight: .semibold))
                        .foregroundColor(.white)
                    Text(copiedFeedback ? "Copied" : "Copy address")
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundColor(.white)
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 14)
                .background(AppTheme.purpleCyanGradient)
                .clipShape(Capsule())
            }
            .buttonStyle(ScaleButtonStyle())
            .disabled(viewModel.depositAddress.isEmpty)
            .opacity(viewModel.depositAddress.isEmpty ? 0.5 : 1.0)

            Button(action: { onShareTap?() }) {
                HStack(spacing: 4) {
                    Text("Share address")
                        .font(.system(size: 14, weight: .medium))
                        .foregroundColor(.white)
                    Image(systemName: "arrow.up.right")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundColor(.white)
                }
            }
            .buttonStyle(ScaleButtonStyle())
            .disabled(viewModel.depositAddress.isEmpty)
            .opacity(viewModel.depositAddress.isEmpty ? 0.5 : 1.0)
        }
    }
}
