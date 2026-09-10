import SwiftUI

// MARK: - Amount text helpers

/// Exact ASCII form of localized decimal digits and dot/comma/Arabic separators.
/// Keep invalid characters for validation; never round the amount during normalization.
func canonicalAmountText(_ text: String) -> String {
    text.map { char -> String in
        if [",", "٫", "．", "，"].contains(char) { return "." }
        if char.unicodeScalars.count == 1,
           char.unicodeScalars.first?.properties.numericType == .decimal,
           let digit = char.wholeNumberValue {
            return String(digit)
        }
        return String(char)
    }.joined()
}

/// Numeric value of a user-typed amount, accepting "," or "." decimals.
func parseAmount(_ text: String) -> Double? {
    Double(canonicalAmountText(text))
}

// MARK: - Format Display Amount

func formatDisplayAmount(
    _ text: String,
    decimalSeparator: String = Locale.current.decimalSeparator ?? "."
) -> String {
    if text == "0" || text.isEmpty { return "0\(decimalSeparator)00" }
    guard let value = parseAmount(text) else { return text }
    if canonicalAmountText(text).contains(".") { return text }
    return String(format: "%.0f", value)
}

// MARK: - Numpad key application

/// Applies a numpad key to the amount text. `.decimal` inserts the given (locale)
/// separator; digit/decimal limits treat "," and "." alike.
func numpadApply(
    _ key: NumpadKey,
    to text: String,
    maxDecimals: Int = 2,
    maxDigits: Int = 10,
    decimalSeparator: String = Locale.current.decimalSeparator ?? "."
) -> String {
    switch key {
    case .digit(let d):
        if text == "0" { return d }
        let parts = canonicalAmountText(text).split(separator: ".", maxSplits: 1)
        if parts.count > 1 && parts[1].count >= maxDecimals { return text }
        if text.count >= maxDigits { return text }
        return text + d
    case .decimal:
        if canonicalAmountText(text).contains(".") { return text }
        return text + decimalSeparator
    case .backspace:
        return text.count > 1 ? String(text.dropLast()) : "0"
    }
}

// MARK: - Numpad View

struct NumpadView: View {
    @Binding var amountText: String
    var maxDecimals: Int = 2
    var maxDigits: Int = 10
    var decimalSeparator: String = Locale.current.decimalSeparator ?? "."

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
                    Text(decimalSeparator)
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
        amountText = numpadApply(
            key,
            to: amountText,
            maxDecimals: maxDecimals,
            maxDigits: maxDigits,
            decimalSeparator: decimalSeparator
        )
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
