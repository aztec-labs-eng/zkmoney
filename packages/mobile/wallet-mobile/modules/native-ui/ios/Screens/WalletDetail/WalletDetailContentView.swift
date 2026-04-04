import SwiftUI

struct WalletDetailContentView: View {
    @ObservedObject var viewModel: WalletDetailViewModel
    var onAddFundsTap: ((String) -> Void)?
    var onAmountChipTap: ((String) -> Void)?
    var onBack: (() -> Void)?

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

    private var isAwaiting: Bool {
        viewModel.txStatus == "awaiting_signature"
    }

    var body: some View {
        ModalContainerView(isVisible: $viewModel.visible) { animateOut in
            VStack(spacing: 0) {
                // Nav header with wallet info
                walletNavBar(animateOut: animateOut)
                    .padding(.horizontal, 16)

                // Content area
                VStack(spacing: 0) {
                    // Balance row
                    balanceRow
                        .padding(.horizontal, 24)
                        .padding(.top, 12)

                    Spacer()
                        .frame(height: 12)

                    // Deposit card
                    depositCard
                        .padding(.horizontal, 24)

                    // zk.money watermark
                    GradientText(
                        text: "zk.money",
                        font: .system(size: 10, weight: .medium)
                    )
                    .padding(.top, 4)

                    Spacer()

                    // Add funds button
                    addFundsButton
                        .padding(.horizontal, 24)
                        .padding(.bottom, 12)

                    // Amount chips
                    amountChips
                        .padding(.horizontal, 24)
                        .padding(.bottom, 16)

                    // Numpad
                    numpadView
                        .padding(.horizontal, 24)
                        .padding(.bottom, 24)
                }
            }
        }
    }

    // MARK: - Wallet Nav Bar

    private func walletNavBar(animateOut: @escaping () -> Void) -> some View {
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
                Text(viewModel.walletName)
                    .font(.system(size: 18, weight: .semibold))
                    .foregroundColor(.white)
                    .tracking(0.3)

                HStack(spacing: 4) {
                    Text(viewModel.walletAddress)
                        .font(.system(size: 12, weight: .medium))
                        .foregroundColor(Color(hex: "#E1E1E1"))

                    Image(systemName: "link")
                        .font(.system(size: 10, weight: .medium))
                        .foregroundColor(Color(hex: "#E1E1E1").opacity(0.6))
                }
            }

            Spacer()

            // Wallet icon
            if let url = viewModel.walletImageUrl, let imageURL = URL(string: url) {
                AsyncImage(url: imageURL) { phase in
                    switch phase {
                    case .success(let image):
                        image
                            .resizable()
                            .aspectRatio(contentMode: .fill)
                    default:
                        Image(systemName: "wallet.pass")
                            .font(.system(size: 20))
                            .foregroundColor(.white.opacity(0.3))
                    }
                }
                .frame(width: 40, height: 40)
                .clipShape(Circle())
            } else {
                Image(systemName: "wallet.pass")
                    .font(.system(size: 20))
                    .foregroundColor(.white.opacity(0.3))
                    .frame(width: 40, height: 40)
            }
        }
        .padding(.vertical, 13)
    }

    // MARK: - Balance Row

    private var balanceRow: some View {
        HStack {
            HStack(spacing: 1) {
                Text("Balance:")
                    .font(.system(size: 14, weight: .medium))
                    .foregroundColor(Color(hex: "#FDFDFD"))

                if viewModel.balanceLoading {
                    ProgressView()
                        .tint(.white)
                        .scaleEffect(0.6)
                } else {
                    Text(viewModel.balance)
                        .font(.system(size: 14, weight: .medium))
                        .foregroundColor(Color(hex: "#FDFDFD"))
                }
            }

            Spacer()

            // USDC pill badge
            HStack(spacing: 4) {
                Image("usdc-logo", bundle: NativeUIBundle.bundle)
                    .resizable()
                    .aspectRatio(contentMode: .fit)
                    .frame(width: 16, height: 16)
                    .clipShape(Circle())

                Text(viewModel.currency)
                    .font(.system(size: 11, weight: .medium))
                    .foregroundColor(.white)
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .modifier(LiquidGlassCapsuleModifier(
                fallbackColor: Color.white.opacity(0.03),
                shadowColor: .black.opacity(0.1),
                shadowRadius: 5.5
            ))
        }
    }

    // MARK: - Deposit Card

    private var depositCard: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("You deposit")
                .font(.system(size: 11, weight: .medium))
                .foregroundColor(.white)

            HStack(alignment: .center) {
                // USDC badge
                HStack(spacing: 4) {
                    Image("usdc-logo", bundle: NativeUIBundle.bundle)
                        .resizable()
                        .aspectRatio(contentMode: .fit)
                        .frame(width: 20, height: 20)
                        .clipShape(Circle())

                    Text(viewModel.currency)
                        .font(.system(size: 14, weight: .medium))
                        .foregroundColor(.white)
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
                .modifier(LiquidGlassCapsuleModifier(
                    fallbackColor: Color.white.opacity(0.03),
                    shadowColor: .black.opacity(0.1),
                    shadowRadius: 5.5
                ))

                Spacer()

                // Amount display
                Text(formatDisplayAmount(amountText))
                    .font(.system(size: 48, weight: .semibold))
                    .foregroundColor(.white)
                    .lineLimit(1)
                    .minimumScaleFactor(0.4)
            }
        }
        .padding(24)
        .frame(height: 135)
        .background(purpleCyanGradient)
        .clipShape(RoundedRectangle(cornerRadius: 16))
    }

    // MARK: - Add Funds Button

    private var addFundsButton: some View {
        Button(action: {
            guard amountIsValid && !isAwaiting else { return }
            let normalized = amountText.replacingOccurrences(of: ",", with: ".")
            onAddFundsTap?(normalized)
        }) {
            HStack(spacing: 4) {
                Text(isAwaiting ? "Awaiting signature..." : "Add funds")
                    .font(.system(size: 18, weight: .semibold))
                    .foregroundColor(.white)

                if !isAwaiting {
                    Image(systemName: "arrow.right")
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundColor(.white)
                }
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 16)
            .background(purpleCyanGradient)
            .clipShape(Capsule())
        }
        .opacity(amountIsValid && !isAwaiting ? 1.0 : 0.3)
        .disabled(!amountIsValid || isAwaiting)
        .buttonStyle(ScaleButtonStyle())
    }

    // MARK: - Amount Chips

    private var amountChips: some View {
        HStack(spacing: 8) {
            ForEach(["10", "25", "50", "250"], id: \.self) { amount in
                Button(action: {
                    amountText = amount
                    onAmountChipTap?(amount)
                }) {
                    Text("$\(amount)")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundColor(Color(hex: "#E1E1E1"))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 12)
                        .background(Color.white.opacity(0.05))
                        .clipShape(Capsule())
                }
                .buttonStyle(ScaleButtonStyle())
            }
        }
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
                let parts = amountText.split(separator: ".", maxSplits: 1)
                if parts.count > 1 && parts[1].count >= 2 { return }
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

    private func formatDisplayAmount(_ text: String) -> String {
        if text == "0" || text.isEmpty { return "0.00" }
        let normalized = text.replacingOccurrences(of: ",", with: ".")
        if let _ = Double(normalized) {
            if text.contains(".") || text.contains(",") {
                let parts = normalized.split(separator: ".", maxSplits: 1)
                let decimals = parts.count > 1 ? String(parts[1]) : ""
                let intPart = parts.count > 0 ? String(parts[0]) : "0"
                if decimals.isEmpty { return "\(intPart)." }
                return normalized
            }
            return text
        }
        return text
    }
}
