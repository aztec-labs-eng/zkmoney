import SwiftUI

/// Amount-entry source card. Top row is "From:" + balance, bottom row is the
/// sender avatar + name/handle + an amount slot. The amount slot is a
/// `@ViewBuilder` so callers plug in either a `Text` (read-only) or a
/// `TextField` (editable) without forking the layout.
struct AmountSourceCard<Amount: View>: View {
    let senderName: String
    let senderHandle: String
    let senderAvatarColors: [Color]
    let balance: Double
    @ViewBuilder let amount: () -> Amount

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("From:")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundColor(Color(hex: "#BFC2D7"))
                    .tracking(-0.132)
                Spacer(minLength: 0)
                HStack(spacing: 2) {
                    Text("Balance:")
                        .tracking(-0.132)
                    Text(formatBalance(balance))
                        .tracking(-0.132)
                }
                .font(.system(size: 12, weight: .medium))
                .foregroundColor(Color(hex: "#BFC2D7"))
            }

            HStack(spacing: 8) {
                AmountSourceAvatar(name: senderName, colors: senderAvatarColors, size: 40)

                VStack(alignment: .leading, spacing: 0) {
                    Text(senderName)
                        .font(.system(size: 16, weight: .semibold))
                        .tracking(0.3)
                        .foregroundColor(Color(hex: "#FDFDFD"))
                    Text(senderHandle)
                        .font(.system(size: 12, weight: .medium))
                        .foregroundColor(Color(hex: "#BFC2D7"))
                }

                Spacer(minLength: 0)

                amount()
                    .font(.system(size: 32, weight: .semibold))
                    .foregroundColor(Color(hex: "#FDFDFD"))
                    .lineLimit(1)
                    .minimumScaleFactor(0.6)
            }
        }
        .padding(16)
        .background(
            RoundedRectangle(cornerRadius: 12)
                .fill(Color.white.opacity(0.1))
        )
        .shadow(color: .black.opacity(0.05), radius: 22.4, x: 0, y: 0)
    }

    private func formatBalance(_ value: Double) -> String {
        let formatter = NumberFormatter()
        formatter.numberStyle = .currency
        formatter.currencySymbol = "$"
        formatter.maximumFractionDigits = value.truncatingRemainder(dividingBy: 1) == 0 ? 0 : 2
        return formatter.string(from: NSNumber(value: value)) ?? "$0"
    }
}

private struct AmountSourceAvatar: View {
    let name: String
    let colors: [Color]
    let size: CGFloat

    private var initial: String {
        String(name.first.map(String.init) ?? "?").uppercased()
    }

    var body: some View {
        ZStack {
            Circle().fill(
                LinearGradient(
                    colors: colors,
                    startPoint: .topLeading,
                    endPoint: .bottomTrailing
                )
            )
            Text(initial)
                .font(.system(size: size * 0.42, weight: .semibold))
                .foregroundColor(.white)
        }
        .frame(width: size, height: size)
    }
}

#Preview {
    ZStack {
        Color(hex: "#181818").ignoresSafeArea()
        AmountSourceCard(
            senderName: "Honk",
            senderHandle: "@honktheg00se",
            senderAvatarColors: [Color(hex: "#A000FF"), Color(hex: "#0099FF")],
            balance: 200,
            amount: { Text("-$67.30") }
        )
        .padding(24)
    }
    .colorScheme(.dark)
}
