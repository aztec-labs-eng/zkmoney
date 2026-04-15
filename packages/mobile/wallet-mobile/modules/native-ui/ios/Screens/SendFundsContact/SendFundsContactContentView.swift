import SwiftUI

// MARK: - Send Funds Contact Content View

struct SendFundsContactContentView: View {
    @ObservedObject var viewModel: SendFundsContactViewModel
    var onBack: (() -> Void)?
    var onAmountEntered: ((String) -> Void)?
    var onConfirmTap: (() -> Void)?
    var onDone: (() -> Void)?
    var onRetry: (() -> Void)?

    @State private var amountText: String = "0"

    private let purpleCyanGradient = LinearGradient(
        colors: [Color(hex: "#A000FF"), Color(hex: "#0099FF")],
        startPoint: .leading,
        endPoint: .trailing
    )

    private var amountIsValid: Bool {
        guard let value = Double(amountText.replacingOccurrences(of: ",", with: ".")) else { return false }
        return value > 0
    }

    var body: some View {
        ModalContainerView(isVisible: $viewModel.visible) { animateOut in
            VStack(spacing: 0) {
                ZStack {
                    switch viewModel.step {
                    case "confirm", "sending":
                        confirmView(animateOut: animateOut)
                            .transition(.asymmetric(
                                insertion: .move(edge: .trailing).combined(with: .opacity),
                                removal: .move(edge: .leading).combined(with: .opacity)
                            ))
                    case "success":
                        successView
                            .transition(.opacity)
                    case "failed":
                        failedView
                            .transition(.opacity)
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
        .onChange(of: viewModel.visible) { isVisible in
            if isVisible {
                // Dismiss any lingering iOS keyboard from previous screens
                UIApplication.shared.sendAction(
                    #selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil
                )
            }
        }
        .onChange(of: viewModel.step) { newStep in
            if newStep == "amount" {
                amountText = "0"
            }
        }
    }

    // MARK: - Amount Step (Figma design)

    private func amountView(animateOut: @escaping () -> Void) -> some View {
        VStack(spacing: 0) {
            contactNavBar(animateOut: animateOut)
                .padding(.horizontal, 16)

            Spacer()
                .frame(height: 24)

            // Gradient amount card
            amountCard
                .padding(.horizontal, 24)

            // zk.money watermark
            GradientText(
                text: "zk.money",
                font: .system(size: 12, weight: .medium)
            )
            .padding(.top, 8)

            Spacer()

            // Send funds button
            sendFundsButton
                .padding(.horizontal, 24)
                .padding(.bottom, 16)

            // Custom numpad
            numpadView
                .padding(.horizontal, 24)
                .padding(.bottom, 24)
        }
    }

    // MARK: - Contact Nav Bar

    private func contactNavBar(animateOut: @escaping () -> Void) -> some View {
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

            VStack(spacing: 2) {
                Text(viewModel.contactName)
                    .font(.system(size: 18, weight: .semibold))
                    .foregroundColor(.white)
                    .tracking(0.3)

                Text(viewModel.contactTag)
                    .font(.system(size: 12, weight: .medium))
                    .foregroundColor(AppTheme.secondaryText)
            }

            Spacer()

            Image(systemName: "person.crop.circle.fill")
                .font(.system(size: 28))
                .foregroundColor(.white.opacity(0.3))
                .frame(width: 40, height: 40)
                .modifier(LiquidGlassCircleModifier(
                    fallbackColor: Color.white.opacity(0.1),
                    shadowColor: .black.opacity(0.1),
                    shadowRadius: 5.5
                ))
        }
        .padding(.vertical, 13)
    }

    // MARK: - Amount Card

    private var amountCard: some View {
        VStack(alignment: .leading, spacing: 0) {
            // Gradient top area
            VStack(alignment: .leading, spacing: 8) {
                Text("You send")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundColor(.white.opacity(0.8))

                HStack(alignment: .center) {
                    // USDC badge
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

                    // Large amount display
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

    private func formatDisplayAmount(_ text: String) -> String {
        if text == "0" || text.isEmpty { return "0.00" }
        let normalized = text.replacingOccurrences(of: ",", with: ".")
        if let value = Double(normalized) {
            if text.contains(".") || text.contains(",") {
                // Show decimal as entered
                let parts = normalized.split(separator: ".", maxSplits: 1)
                let decimals = parts.count > 1 ? String(parts[1]) : ""
                let intPart = parts.count > 0 ? String(parts[0]) : "0"
                if decimals.isEmpty {
                    return "\(intPart)."
                }
                return normalized
            }
            return String(format: "%.0f", value)
        }
        return text
    }

    // MARK: - Send Funds Button

    private var sendFundsButton: some View {
        Button(action: {
            guard amountIsValid else { return }
            let normalized = amountText.replacingOccurrences(of: ",", with: ".")
            onAmountEntered?(normalized)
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

    // MARK: - Numpad

    private var numpadView: some View {
        let buttons: [[NumpadKey]] = [
            [.digit("1"), .digit("2"), .digit("3")],
            [.digit("4"), .digit("5"), .digit("6")],
            [.digit("7"), .digit("8"), .digit("9")],
            [.decimal, .digit("0"), .backspace],
        ]

        return VStack(spacing: 8) {
            ForEach(0..<buttons.count, id: \.self) { row in
                HStack(spacing: 8) {
                    ForEach(0..<buttons[row].count, id: \.self) { col in
                        numpadButton(key: buttons[row][col])
                    }
                }
            }
        }
    }

    private func numpadButton(key: NumpadKey) -> some View {
        Button(action: {
            handleNumpadTap(key)
        }) {
            Group {
                switch key {
                case .digit(let d):
                    VStack(spacing: 2) {
                        Text(d)
                            .font(.system(size: 24, weight: .medium))
                            .foregroundColor(.white)
                        if let sub = numpadSubtitle(d) {
                            Text(sub)
                                .font(.system(size: 9, weight: .medium))
                                .foregroundColor(.white.opacity(0.4))
                                .tracking(1.5)
                        }
                    }
                case .decimal:
                    Text(",")
                        .font(.system(size: 24, weight: .medium))
                        .foregroundColor(.white)
                case .backspace:
                    Image(systemName: "delete.left")
                        .font(.system(size: 20, weight: .medium))
                        .foregroundColor(.white)
                }
            }
            .frame(maxWidth: .infinity)
            .frame(height: 52)
            .background(Color.white.opacity(0.06))
            .clipShape(RoundedRectangle(cornerRadius: 8))
        }
        .buttonStyle(NumpadButtonStyle())
    }

    private func numpadSubtitle(_ digit: String) -> String? {
        switch digit {
        case "2": return "ABC"
        case "3": return "DEF"
        case "4": return "GHI"
        case "5": return "JKL"
        case "6": return "MNO"
        case "7": return "PQRS"
        case "8": return "TUV"
        case "9": return "WXYZ"
        default: return nil
        }
    }

    private func handleNumpadTap(_ key: NumpadKey) {
        switch key {
        case .digit(let d):
            if amountText == "0" {
                amountText = d
            } else {
                // Limit decimal places to 2
                let parts = amountText.split(separator: ".", maxSplits: 1)
                if parts.count > 1 && parts[1].count >= 2 {
                    return
                }
                // Limit total length
                if amountText.count >= 10 { return }
                amountText += d
            }
        case .decimal:
            if !amountText.contains(".") {
                amountText += "."
            }
        case .backspace:
            if amountText.count > 1 {
                amountText.removeLast()
            } else {
                amountText = "0"
            }
        }
    }

    // MARK: - Confirm Step

    private func confirmView(animateOut: @escaping () -> Void) -> some View {
        VStack(spacing: 0) {
            // Nav bar
            ModalNavBar(title: "Confirm Send") {
                onBack?()
            }
            .padding(.horizontal, 16)

            ScrollView(.vertical, showsIndicators: false) {
                VStack(spacing: 16) {
                    // Recipient card
                    confirmDetailCard(label: "To") {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(viewModel.contactName)
                                .font(.system(size: 16, weight: .semibold))
                                .foregroundColor(.white)
                            Text(viewModel.contactTag)
                                .font(.system(size: 13, weight: .medium))
                                .foregroundColor(AppTheme.secondaryText)
                        }
                    }

                    // Amount card
                    confirmDetailCard(label: "Amount") {
                        HStack(spacing: 8) {
                            Image("usdc-logo", bundle: NativeUIBundle.bundle)
                                .resizable()
                                .aspectRatio(contentMode: .fit)
                                .frame(width: 24, height: 24)
                                .clipShape(Circle())

                            Text("\(viewModel.displayAmount) USDC")
                                .font(.system(size: 20, weight: .semibold))
                                .foregroundColor(.white)
                        }
                    }

                    // Fee card
                    confirmDetailCard(label: "Network fee") {
                        Text(viewModel.fee)
                            .font(.system(size: 16, weight: .medium))
                            .foregroundColor(.white)
                    }

                    // Network card
                    confirmDetailCard(label: "Network") {
                        Text("Aztec Testnet")
                            .font(.system(size: 16, weight: .medium))
                            .foregroundColor(.white)
                    }
                }
                .padding(.horizontal, 24)
                .padding(.top, 32)
            }

            Spacer()

            // Proving progress (above button, right-aligned)
            if viewModel.step == "sending" && !viewModel.provingStage.isEmpty {
                HStack {
                    Spacer()
                    provingProgressView
                }
                .padding(.horizontal, 24)
                .padding(.bottom, 20)
                .transition(.opacity)
            }

            // Confirm / Sending button
            confirmButton
                .padding(.horizontal, 24)
                .padding(.bottom, 40)
        }
    }

    // MARK: - Proving Progress

    private var provingProgressView: some View {
        HStack(spacing: 10) {
            ProgressView()
                .progressViewStyle(CircularProgressViewStyle(tint: Color(hex: "#6366f1")))
                .scaleEffect(0.7)

            Text(provingStageText)
                .font(.system(size: 13, weight: .medium))
                .foregroundColor(.white.opacity(0.85))
        }
        .padding(.vertical, 10)
        .padding(.horizontal, 14)
        .background(Color(hex: "#1c203d"))
        .overlay(
            RoundedRectangle(cornerRadius: 10)
                .strokeBorder(Color(hex: "#2a2f4f"), lineWidth: 1)
        )
        .clipShape(RoundedRectangle(cornerRadius: 10))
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

    private func confirmDetailCard<Content: View>(label: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(label)
                .font(.system(size: 12, weight: .medium))
                .foregroundColor(AppTheme.secondaryText)

            content()
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
        .background(Color.white.opacity(0.05))
        .clipShape(RoundedRectangle(cornerRadius: 12))
    }

    private var confirmButton: some View {
        Button(action: {
            if viewModel.step == "confirm" {
                onConfirmTap?()
            }
        }) {
            HStack(spacing: 8) {
                if viewModel.step == "sending" {
                    ProgressView()
                        .progressViewStyle(CircularProgressViewStyle(tint: .white))
                        .scaleEffect(0.8)
                }

                Text(viewModel.step == "sending" ? "Sending..." : "Confirm Send")
                    .font(.system(size: 18, weight: .semibold))
                    .foregroundColor(.white)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 16)
            .background(
                Group {
                    if viewModel.step == "sending" {
                        Color.white.opacity(0.1)
                    } else {
                        purpleCyanGradient
                    }
                }
            )
            .clipShape(Capsule())
        }
        .disabled(viewModel.step == "sending")
        .opacity(viewModel.step == "sending" ? 0.6 : 1.0)
        .buttonStyle(ScaleButtonStyle())
    }

    // MARK: - Success Step

    private var successView: some View {
        VStack(spacing: 24) {
            Spacer()

            // Checkmark circle
            ZStack {
                Circle()
                    .fill(purpleCyanGradient)
                    .frame(width: 80, height: 80)

                Image(systemName: "checkmark")
                    .font(.system(size: 36, weight: .bold))
                    .foregroundColor(.white)
            }
            .scaleEffect(1.0)
            .animation(.spring(response: 0.5, dampingFraction: 0.6), value: viewModel.step)

            VStack(spacing: 8) {
                Text("Transaction sent!")
                    .font(.system(size: 22, weight: .bold))
                    .foregroundColor(.white)

                Text("\(viewModel.displayAmount) USDC to \(viewModel.contactTag)")
                    .font(.system(size: 15, weight: .medium))
                    .foregroundColor(AppTheme.secondaryText)
            }

            Spacer()
        }
    }

    // MARK: - Failed Step

    private var failedView: some View {
        VStack(spacing: 24) {
            Spacer()

            // Error circle
            ZStack {
                Circle()
                    .fill(Color.red.opacity(0.2))
                    .frame(width: 80, height: 80)

                Image(systemName: "xmark")
                    .font(.system(size: 36, weight: .bold))
                    .foregroundColor(.red)
            }

            VStack(spacing: 8) {
                Text("Transaction failed")
                    .font(.system(size: 22, weight: .bold))
                    .foregroundColor(.white)

                if !viewModel.errorMessage.isEmpty {
                    Text(viewModel.errorMessage)
                        .font(.system(size: 14, weight: .medium))
                        .foregroundColor(AppTheme.secondaryText)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 32)
                }
            }

            Spacer()

            VStack(spacing: 12) {
                // Try again button
                Button(action: {
                    onRetry?()
                }) {
                    Text("Try again")
                        .font(.system(size: 18, weight: .semibold))
                        .foregroundColor(.white)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 16)
                        .background(purpleCyanGradient)
                        .clipShape(Capsule())
                }
                .buttonStyle(ScaleButtonStyle())

                // Close button
                Button(action: {
                    onDone?()
                }) {
                    Text("Close")
                        .font(.system(size: 18, weight: .semibold))
                        .foregroundColor(.white)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 16)
                        .background(Color.white.opacity(0.06))
                        .clipShape(Capsule())
                }
                .buttonStyle(ScaleButtonStyle())
            }
            .padding(.horizontal, 24)
            .padding(.bottom, 40)
        }
    }
}

// NumpadKey and NumpadButtonStyle are defined in Components/NumpadView.swift
// MARK: - Numpad Types
// NumpadKey and NumpadButtonStyle are defined in Components/NumpadTypes.swift
