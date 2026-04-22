import SwiftUI
import CoreImage.CIFilterBuiltins

// MARK: - Send Funds Link Content View

struct SendFundsLinkContentView: View {
    @ObservedObject var viewModel: SendFundsLinkViewModel
    var onBack: (() -> Void)?
    var onSendTap: ((String, Int, Bool, String, String) -> Void)?
    var onCopyLink: (() -> Void)?
    var onShareLink: (() -> Void)?
    var onCancelPaylink: (() -> Void)?
    var onDone: (() -> Void)?

    @State private var amountText: String = "0"
    @State private var selectedExpiration: Int = 7
    @State private var showExpirationPicker: Bool = false
    @State private var protectionEnabled: Bool = false
    @State private var selectedValidationType: String = "email"
    @State private var validationInputText: String = ""
    @State private var linkCopied: Bool = false
    @State private var showQRCode: Bool = false
    @FocusState private var validationFieldFocused: Bool

    private let purpleCyanGradient = LinearGradient(
        colors: [Color(hex: "#A000FF"), Color(hex: "#0099FF")],
        startPoint: .leading,
        endPoint: .trailing
    )

    private var amountIsValid: Bool {
        guard let val = Double(amountText.replacingOccurrences(of: ",", with: ".")) else { return false }
        return val > 0
    }

    var body: some View {
        ModalContainerView(isVisible: $viewModel.visible) { animateOut in
            VStack(spacing: 0) {
                ZStack {
                    switch viewModel.step {
                    case "sending":
                        sendingView
                            .transition(.opacity)
                    case "share":
                        shareView(animateOut: animateOut)
                            .transition(.asymmetric(
                                insertion: .move(edge: .trailing).combined(with: .opacity),
                                removal: .move(edge: .leading).combined(with: .opacity)
                            ))
                    default:
                        amountView(animateOut: animateOut)
                            .transition(.asymmetric(
                                insertion: .move(edge: .leading).combined(with: .opacity),
                                removal: .move(edge: .trailing).combined(with: .opacity)
                            ))
                    }
                }
                .animation(.spring(response: 0.35, dampingFraction: 0.88), value: viewModel.step)
            }
        }
        .onChange(of: viewModel.step) { newStep in
            if newStep == "amount" {
                amountText = "0"
                showExpirationPicker = false
            }
        }
    }

    // MARK: - Amount Step

    private func amountView(animateOut: @escaping () -> Void) -> some View {
        VStack(spacing: 0) {
            navBar(title: "Send Funds Via Link", showBack: true, animateOut: animateOut)
                .padding(.horizontal, 16)

            ScrollView(.vertical, showsIndicators: false) {
                VStack(spacing: 0) {
                    amountCard
                        .padding(.horizontal, 24)
                        .padding(.top, 24)

                    GradientText(
                        text: "zk.money",
                        font: .system(size: 12, weight: .medium)
                    )
                    .padding(.top, 8)

                    expirationSection
                        .padding(.horizontal, 24)
                        .padding(.top, 16)

                    protectionSection
                        .padding(.horizontal, 24)
                        .padding(.top, 16)
                }
            }
            .modifier(ScrollDismissesKeyboardModifier())

            Spacer()

            // Error message
            if !viewModel.errorMessage.isEmpty {
                Text(viewModel.errorMessage)
                    .font(.system(size: 13, weight: .medium))
                    .foregroundColor(Color(hex: "#FF6B6B"))
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 24)
                    .padding(.bottom, 8)
            }

            sendButton
                .padding(.horizontal, 24)
                .padding(.bottom, 16)

            if !validationFieldFocused {
                NumpadView(amountText: $amountText)
                    .padding(.horizontal, 24)
                    .padding(.bottom, 24)
            }
        }
        .onChange(of: viewModel.errorMessage) { newValue in
            // Auto-clear error after 4 seconds
            if !newValue.isEmpty {
                DispatchQueue.main.asyncAfter(deadline: .now() + 4) {
                    if viewModel.errorMessage == newValue {
                        viewModel.errorMessage = ""
                    }
                }
            }
        }
    }

    // MARK: - Nav Bar

    private func navBar(title: String, showBack: Bool, animateOut: @escaping () -> Void, showClose: Bool = false) -> some View {
        HStack {
            Button(action: {
                if showClose {
                    animateOut()
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                        onDone?()
                    }
                } else {
                    animateOut()
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                        onBack?()
                    }
                }
            }) {
                if showClose {
                    Image(systemName: "xmark")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundColor(.white)
                } else {
                    BackArrowShape()
                        .fill(Color.white)
                        .frame(width: 13, height: 11.25)
                }
            }
            .frame(width: 40, height: 40)
            .modifier(LiquidGlassCircleModifier(
                fallbackColor: Color.white.opacity(0.03),
                shadowColor: .black.opacity(0.1),
                shadowRadius: 5.5
            ))

            Spacer()

            Text(title)
                .font(.system(size: 18, weight: .semibold))
                .foregroundColor(.white)
                .tracking(0.3)

            Spacer()

            Image(systemName: "info.circle")
                .font(.system(size: 18, weight: .medium))
                .foregroundColor(.white.opacity(0.6))
                .frame(width: 40, height: 40)
                .modifier(LiquidGlassCircleModifier(
                    fallbackColor: Color.white.opacity(0.03),
                    shadowColor: .black.opacity(0.1),
                    shadowRadius: 5.5
                ))
        }
        .padding(.vertical, 13)
    }

    // MARK: - Amount Card

    private var amountCard: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 8) {
                Text("You send")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundColor(.white.opacity(0.8))

                HStack(alignment: .center) {
                    HStack(spacing: 4) {
                        Image("usdc-logo", bundle: NativeUIBundle.bundle)
                            .resizable()
                            .aspectRatio(contentMode: .fit)
                            .frame(width: 20, height: 20)
                            .clipShape(Circle())

                        Text("USD")
                            .font(.system(size: 14, weight: .semibold))
                            .foregroundColor(.white)
                    }
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .background(Color.white.opacity(0.15))
                    .clipShape(Capsule())

                    Spacer()

                    Text(formatDisplayAmount(amountText))
                        .font(.system(size: 48, weight: .bold))
                        .foregroundColor(.white)
                        .lineLimit(1)
                        .minimumScaleFactor(0.5)
                }
            }
            .padding(20)
            .background(purpleCyanGradient)
            .clipShape(RoundedRectangle(cornerRadius: 16))
        }
    }

    // MARK: - Expiration Section

    private var expirationSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 4) {
                Text("Expiration Duration")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundColor(AppTheme.secondaryText)

                Image(systemName: "info.circle")
                    .font(.system(size: 12))
                    .foregroundColor(AppTheme.secondaryText)
            }

            Button(action: {
                withAnimation(.spring(response: 0.3, dampingFraction: 0.8)) {
                    showExpirationPicker.toggle()
                }
            }) {
                HStack {
                    Text("Expire in \(selectedExpiration) days")
                        .font(.system(size: 14, weight: .medium))
                        .foregroundColor(.white)

                    Spacer()

                    Image(systemName: showExpirationPicker ? "chevron.up" : "chevron.down")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundColor(.white.opacity(0.6))
                }
                .padding(16)
                .background(Color.white.opacity(0.05))
                .clipShape(RoundedRectangle(cornerRadius: 12))
            }
            .accessibilityIdentifier("expiry-dropdown")

            if showExpirationPicker {
                VStack(spacing: 0) {
                    ForEach([7, 15, 30, 60], id: \.self) { days in
                        Button(action: {
                            selectedExpiration = days
                            withAnimation(.spring(response: 0.3, dampingFraction: 0.8)) {
                                showExpirationPicker = false
                            }
                        }) {
                            Text("Expire in \(days) days")
                                .font(.system(size: 14, weight: .medium))
                                .foregroundColor(.white)
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 14)
                                .background(selectedExpiration == days ? Color.white.opacity(0.08) : Color.clear)
                        }
                        .accessibilityIdentifier("expiry-option-\(days)")
                    }
                }
                .background(Color.white.opacity(0.05))
                .clipShape(RoundedRectangle(cornerRadius: 12))
                .transition(.opacity.combined(with: .scale(scale: 0.95, anchor: .top)))
            }
        }
    }

    // MARK: - Protection Section

    private var protectionSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 4) {
                Text("Protect Payment")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundColor(AppTheme.secondaryText)

                Image(systemName: "info.circle")
                    .font(.system(size: 12))
                    .foregroundColor(AppTheme.secondaryText)
            }

            VStack(spacing: 16) {
                // Toggle row — entire row is tappable
                Button(action: {
                    withAnimation(.spring(response: 0.3, dampingFraction: 0.8)) {
                        protectionEnabled.toggle()
                    }
                }) {
                    HStack {
                        Text("Require validation to claim")
                            .font(.system(size: 14, weight: .medium))
                            .foregroundColor(.white)

                        Spacer()

                        ZStack(alignment: protectionEnabled ? .trailing : .leading) {
                            Capsule()
                                .fill(protectionEnabled ? purpleCyanGradient : LinearGradient(colors: [Color.white.opacity(0.15)], startPoint: .leading, endPoint: .trailing))
                                .frame(width: 56, height: 28)

                            Circle()
                                .fill(Color.white)
                                .frame(width: 22, height: 22)
                                .padding(3)
                        }
                    }
                }
                .accessibilityIdentifier("protection-toggle")

                if protectionEnabled {
                    VStack(alignment: .leading, spacing: 12) {
                        // Bind payment to label
                        Text("Bind payment to")
                            .font(.system(size: 12, weight: .medium))
                            .foregroundColor(AppTheme.secondaryText)

                        // Pill selector
                        HStack(spacing: 8) {
                            pillButton(label: "X username", value: "x")
                            pillButton(label: "Email address", value: "email")
                        }

                        // Input label
                        Text(selectedValidationType == "x" ? "X Username" : "Email Address")
                            .font(.system(size: 12, weight: .medium))
                            .foregroundColor(AppTheme.secondaryText)

                        // Input field
                        TextField(
                            selectedValidationType == "x" ? "@username" : "email@example.com",
                            text: $validationInputText
                        )
                        .focused($validationFieldFocused)
                        .keyboardType(selectedValidationType == "email" ? .emailAddress : .default)
                        .textInputAutocapitalization(.never)
                        .font(.system(size: 14, weight: .medium))
                        .foregroundColor(.white)
                        .padding(16)
                        .background(Color.white.opacity(0.05))
                        .clipShape(RoundedRectangle(cornerRadius: 12))
                        .autocapitalization(.none)
                        .disableAutocorrection(true)
                        .accessibilityIdentifier("validation-input")
                    }
                    .transition(.opacity.combined(with: .move(edge: .top)))
                }
            }
            .padding(16)
            .background(Color.white.opacity(0.05))
            .clipShape(RoundedRectangle(cornerRadius: 12))
        }
    }

    private func pillButton(label: String, value: String) -> some View {
        Button(action: {
            selectedValidationType = value
            validationInputText = ""
        }) {
            Text(label)
                .font(.system(size: 14, weight: selectedValidationType == value ? .bold : .semibold))
                .foregroundColor(.white)
                .padding(.horizontal, 24)
                .padding(.vertical, 12)
                .background(
                    Group {
                        if selectedValidationType == value {
                            purpleCyanGradient
                        } else {
                            Color.clear
                        }
                    }
                )
                .clipShape(Capsule())
                .overlay(
                    Capsule()
                        .strokeBorder(selectedValidationType == value ? Color.clear : Color.white.opacity(0.2), lineWidth: 1)
                )
        }
        .accessibilityIdentifier("pill-\(value)")
    }

    // MARK: - Send Button

    private var sendButton: some View {
        Button(action: {
            guard amountIsValid else { return }
            let normalized = amountText.replacingOccurrences(of: ",", with: ".")
            onSendTap?(normalized, selectedExpiration, protectionEnabled, selectedValidationType, validationInputText)
        }) {
            Text("Send funds")
                .font(.system(size: 18, weight: .semibold))
                .foregroundColor(.white)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 16)
                .background(purpleCyanGradient)
                .clipShape(Capsule())
        }
        .opacity(amountIsValid ? 1.0 : 0.3)
        .disabled(!amountIsValid)
        .buttonStyle(ScaleButtonStyle())
    }

    // MARK: - Sending Step (Proving)

    private var sendingView: some View {
        VStack(spacing: 0) {
            HStack {
                Spacer()
                Text("Send Funds Via Link")
                    .font(.system(size: 18, weight: .semibold))
                    .foregroundColor(.white)
                    .tracking(0.3)
                Spacer()
            }
            .padding(.vertical, 13)
            .padding(.horizontal, 16)

            Spacer()

            VStack(spacing: 24) {
                ZStack {
                    Circle()
                        .fill(purpleCyanGradient)
                        .frame(width: 80, height: 80)

                    ProgressView()
                        .progressViewStyle(CircularProgressViewStyle(tint: .white))
                        .scaleEffect(1.2)
                }

                VStack(spacing: 8) {
                    Text("Creating payment link...")
                        .font(.system(size: 22, weight: .bold))
                        .foregroundColor(.white)

                    if !viewModel.provingStage.isEmpty {
                        Text(provingStageText)
                            .font(.system(size: 14, weight: .medium))
                            .foregroundColor(AppTheme.secondaryText)
                    }
                }
            }

            Spacer()
        }
    }

    private var provingStageText: String {
        let elapsed = viewModel.provingElapsed
        switch viewModel.provingStage {
        case "simulating":
            return "Simulating transaction... \(elapsed)s"
        case "witness-generation":
            return "Generating witnesses... \(elapsed)s"
        case "proving":
            return "Generating proof... \(elapsed)s"
        case "mining":
            return "Submitting to network..."
        default:
            return ""
        }
    }

    // MARK: - Share Step

    private func shareView(animateOut: @escaping () -> Void) -> some View {
        ZStack {
            VStack(spacing: 0) {
                navBar(title: "Send Funds Via Link", showBack: false, animateOut: animateOut, showClose: true)
                    .padding(.horizontal, 16)

                ScrollView(.vertical, showsIndicators: false) {
                    VStack(spacing: 24) {
                        // "You sent" card
                        sentCard
                            .padding(.top, 24)

                        GradientText(
                            text: "zk.money",
                            font: .system(size: 12, weight: .medium)
                        )

                        // Protection info
                        if protectionEnabled && !validationInputText.isEmpty {
                            protectionInfoCard
                        }

                        // Share section
                        shareSection

                        // Divider
                        Rectangle()
                            .fill(Color.white.opacity(0.08))
                            .frame(height: 1)

                        // Payment tracking
                        trackingSection

                        // Cancel button
                        cancelButton
                            .padding(.bottom, 40)
                    }
                    .padding(.horizontal, 24)
                }
            }

            if showQRCode {
                qrCodeOverlay
                    .transition(.opacity)
                    .zIndex(10)
            }
        }
        .animation(.easeInOut(duration: 0.25), value: showQRCode)
    }

    // MARK: - Sent Card

    private var sentCard: some View {
        HStack {
            VStack(alignment: .leading, spacing: 4) {
                Text("You sent")
                    .font(.system(size: 12, weight: .regular))
                    .foregroundColor(.white.opacity(0.8))

                Text("$\(viewModel.amount)")
                    .font(.system(size: 40, weight: .semibold))
                    .modifier(GradientTextModifier())

                HStack(spacing: 4) {
                    Image("usdc-logo", bundle: NativeUIBundle.bundle)
                        .resizable()
                        .aspectRatio(contentMode: .fit)
                        .frame(width: 16, height: 16)
                        .clipShape(Circle())

                    Text("USD")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundColor(.white)
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
                .background(Color.white.opacity(0.15))
                .clipShape(Capsule())
            }

            Spacer()

            // Gem illustration placeholder
            Image("gem-illustration", bundle: NativeUIBundle.bundle)
                .resizable()
                .aspectRatio(contentMode: .fit)
                .frame(width: 120, height: 120)
        }
        .padding(20)
        .background(purpleCyanGradient)
        .clipShape(RoundedRectangle(cornerRadius: 16))
    }

    // MARK: - Protection Info Card

    private var protectionInfoCard: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Protected Payment")
                .font(.system(size: 12, weight: .medium))
                .foregroundColor(AppTheme.secondaryText)

            HStack {
                Text(selectedValidationType == "x" ? "X Username" : "Email")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundColor(.white)

                Spacer()

                Text(validationInputText)
                    .font(.system(size: 12, weight: .regular))
                    .foregroundColor(AppTheme.secondaryText)
            }
            .padding(16)
            .background(Color.white.opacity(0.05))
            .clipShape(RoundedRectangle(cornerRadius: 12))
        }
    }

    // MARK: - Share Section

    private var shareSection: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("Share the QR code or link to get paid")
                .font(.system(size: 12, weight: .regular))
                .foregroundColor(AppTheme.secondaryText)

            HStack(spacing: 10) {
                Text(viewModel.paylinkUrl.isEmpty ? "claim.zk.money/..." : viewModel.paylinkUrl)
                    .font(.system(size: 14, weight: .bold))
                    .foregroundColor(.white)
                    .lineLimit(1)

                Button(action: { showQRCode = true }) {
                    Image(systemName: "qrcode")
                        .font(.system(size: 16))
                        .foregroundColor(.white.opacity(0.6))
                }
                .accessibilityIdentifier("qr-code-button")
            }

            HStack(spacing: 8) {
                // Copy link button
                Button(action: {
                    let fullUrl = "https://\(viewModel.paylinkUrl)"
                    UIPasteboard.general.string = fullUrl
                    withAnimation(.spring(response: 0.3, dampingFraction: 0.8)) {
                        linkCopied = true
                    }
                    DispatchQueue.main.asyncAfter(deadline: .now() + 2) {
                        withAnimation { linkCopied = false }
                    }
                    onCopyLink?()
                }) {
                    HStack(spacing: 6) {
                        Image(systemName: linkCopied ? "checkmark" : "doc.on.doc")
                            .font(.system(size: 14, weight: .medium))
                        Text(linkCopied ? "Copied!" : "Copy link")
                            .font(.system(size: 16, weight: .semibold))
                    }
                    .foregroundColor(.white)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 14)
                    .background(linkCopied ? Color.green.opacity(0.2) : Color.white.opacity(0.06))
                    .clipShape(Capsule())
                }
                .buttonStyle(ScaleButtonStyle())

                // Share button
                Button(action: {
                    let fullUrl = "https://\(viewModel.paylinkUrl)"
                    shareURL(fullUrl)
                    onShareLink?()
                }) {
                    HStack(spacing: 6) {
                        Image(systemName: "square.and.arrow.up")
                            .font(.system(size: 14, weight: .medium))
                        Text("Share")
                            .font(.system(size: 16, weight: .semibold))
                    }
                    .foregroundColor(.white)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 14)
                    .background(purpleCyanGradient)
                    .clipShape(Capsule())
                }
                .buttonStyle(ScaleButtonStyle())
            }
        }
    }

    // MARK: - Tracking Section

    private var trackingSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Payment tracking")
                .font(.system(size: 12, weight: .medium))
                .foregroundColor(AppTheme.secondaryText)

            VStack(spacing: 0) {
                // Link created
                HStack(spacing: 12) {
                    Circle()
                        .fill(purpleCyanGradient)
                        .frame(width: 8, height: 8)

                    Text("Link created")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundColor(.white)

                    Spacer()

                    Text(viewModel.createdTimestamp.isEmpty ? formattedNow : viewModel.createdTimestamp)
                        .font(.system(size: 12, weight: .regular))
                        .foregroundColor(AppTheme.secondaryText)
                }
                .padding(.vertical, 12)

                // Payment claimed
                HStack(spacing: 12) {
                    Circle()
                        .strokeBorder(Color.white.opacity(0.2), lineWidth: 1)
                        .frame(width: 8, height: 8)

                    Text("Payment claimed")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundColor(AppTheme.secondaryText)

                    Spacer()

                    Text("\(selectedExpiration) days remaining")
                        .font(.system(size: 12, weight: .regular))
                        .foregroundColor(AppTheme.secondaryText)
                }
                .padding(.vertical, 12)
            }
            .padding(.horizontal, 16)
            .background(Color.white.opacity(0.05))
            .clipShape(RoundedRectangle(cornerRadius: 12))
        }
    }

    private var formattedNow: String {
        let formatter = DateFormatter()
        formatter.dateFormat = "dd-MM-yyyy HH:mm:ss"
        return formatter.string(from: Date())
    }

    // MARK: - Share Helper

    private func shareURL(_ urlString: String) {
        guard let url = URL(string: urlString) else { return }
        let activityVC = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        if let windowScene = UIApplication.shared.connectedScenes.first as? UIWindowScene,
           let rootVC = windowScene.windows.first?.rootViewController {
            var topVC = rootVC
            while let presented = topVC.presentedViewController {
                topVC = presented
            }
            activityVC.popoverPresentationController?.sourceView = topVC.view
            activityVC.popoverPresentationController?.sourceRect = CGRect(x: topVC.view.bounds.midX, y: topVC.view.bounds.midY, width: 0, height: 0)
            topVC.present(activityVC, animated: true)
        }
    }

    // MARK: - QR Code

    private func generateQRCode(from string: String) -> UIImage? {
        guard let data = string.data(using: .utf8),
              let filter = CIFilter(name: "CIQRCodeGenerator") else { return nil }
        filter.setValue(data, forKey: "inputMessage")
        filter.setValue("M", forKey: "inputCorrectionLevel")

        guard let ciImage = filter.outputImage else { return nil }
        let scale = 10.0
        let transformed = ciImage.transformed(by: CGAffineTransform(scaleX: scale, y: scale))
        let context = CIContext()
        guard let cgImage = context.createCGImage(transformed, from: transformed.extent) else { return nil }
        return UIImage(cgImage: cgImage)
    }

    private var qrCodeOverlay: some View {
        ZStack {
            Color.black.opacity(0.85)
                .ignoresSafeArea()
                .onTapGesture { showQRCode = false }

            VStack(spacing: 24) {
                Text("Scan to claim")
                    .font(.system(size: 20, weight: .bold))
                    .foregroundColor(.white)

                if let qrImage = generateQRCode(from: "https://\(viewModel.paylinkUrl)") {
                    Image(uiImage: qrImage)
                        .interpolation(.none)
                        .resizable()
                        .scaledToFit()
                        .frame(width: 240, height: 240)
                        .padding(20)
                        .background(Color.white)
                        .clipShape(RoundedRectangle(cornerRadius: 16))
                }

                Text(viewModel.paylinkUrl)
                    .font(.system(size: 14, weight: .medium))
                    .foregroundColor(.white.opacity(0.7))

                Text("$\(viewModel.amount) USD")
                    .font(.system(size: 24, weight: .bold))
                    .foregroundColor(.white)

                Button(action: { showQRCode = false }) {
                    Text("Close")
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundColor(.white)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 14)
                        .background(Color.white.opacity(0.1))
                        .clipShape(Capsule())
                }
                .padding(.horizontal, 40)
            }
        }
    }

    // MARK: - Cancel Button

    private var cancelButton: some View {
        Button(action: { onCancelPaylink?() }) {
            HStack {
                Text("Cancel payment link")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundColor(Color(hex: "#E6657E"))

                Spacer()

                Image(systemName: "trash")
                    .font(.system(size: 16, weight: .medium))
                    .foregroundColor(Color(hex: "#E6657E"))
            }
            .padding(16)
            .background(Color(hex: "#E6657E").opacity(0.1))
            .clipShape(RoundedRectangle(cornerRadius: 8))
        }
        .buttonStyle(ScaleButtonStyle())
    }
}

// MARK: - Scroll Dismisses Keyboard (iOS 16+)

private struct ScrollDismissesKeyboardModifier: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 16.0, *) {
            content.scrollDismissesKeyboard(.interactively)
        } else {
            content
        }
    }
}

// MARK: - Gradient Text Modifier

private struct GradientTextModifier: ViewModifier {
    func body(content: Content) -> some View {
        content
            .overlay(
                LinearGradient(
                    colors: [.white, Color(hex: "#CACACA")],
                    startPoint: .top,
                    endPoint: .bottom
                )
                .mask(content)
            )
    }
}
