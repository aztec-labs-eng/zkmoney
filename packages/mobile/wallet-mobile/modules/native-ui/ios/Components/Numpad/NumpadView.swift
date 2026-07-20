import SwiftUI

// MARK: - Format Display Amount

func formatDisplayAmount(_ text: String) -> String {
    if text == "0" || text.isEmpty { return "0.00" }
    let normalized = text.replacingOccurrences(of: ",", with: ".")
    if let value = Double(normalized) {
        if text.contains(".") || text.contains(",") {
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

// MARK: - Numpad View

struct NumpadView: View {
    @Binding var amountText: String
    var maxDecimals: Int = 2
    var maxDigits: Int = 10

    private let buttons: [[NumpadKey]] = [
        [.digit("1"), .digit("2"), .digit("3")],
        [.digit("4"), .digit("5"), .digit("6")],
        [.digit("7"), .digit("8"), .digit("9")],
        [.decimal, .digit("0"), .backspace],
    ]

    var body: some View {
        VStack(spacing: 8) {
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
                            .font(.appTitleMedium)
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
                        .font(.appTitleMedium)
                        .foregroundColor(.white)
                case .backspace:
                    Image(systemName: "delete.left")
                        .font(.appTitleSmall)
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
                if parts.count > 1 && parts[1].count >= maxDecimals { return }
                if amountText.count >= maxDigits { return }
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
}

// MARK: - Preview

private struct NumpadPreviewHost: View {
    @State private var amount: String = "0"

    var body: some View {
        ZStack {
            AppTheme.backgroundGradient.ignoresSafeArea()
            VStack(spacing: 24) {
                Text(formatDisplayAmount(amount))
                    .font(.system(size: 56, weight: .semibold))
                    .foregroundColor(.white)
                NumpadView(amountText: $amount)
                    .padding(.horizontal, 20)
            }
        }
    }
}

#Preview("Interactive") {
    NumpadPreviewHost()
}
