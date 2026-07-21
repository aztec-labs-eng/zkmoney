import SwiftUI

struct SearchResultRow: View {
    let title: String
    let subtitle: String
    let onTap: () -> Void

    var body: some View {
        Button(action: onTap) {
            HStack(spacing: 14) {
                ZStack {
                    Circle()
                        .fill(Color.white.opacity(0.1))
                        .frame(width: 40, height: 40)
                    Circle()
                        .fill(AppTheme.cardGradientStart.opacity(0.6))
                        .frame(width: 12, height: 12)
                }

                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                        .font(.system(size: 15, weight: .semibold))
                        .foregroundColor(.white)
                    Text(subtitle)
                        .font(.appBodySmall)
                        .foregroundColor(.white.opacity(0.6))
                }

                Spacer()
            }
            .padding(.vertical, 14)
            .padding(.horizontal, 14)
            .background(Color.black.opacity(0.45))
            .overlay(
                RoundedRectangle(cornerRadius: 16)
                    .stroke(Color.white.opacity(0.12), lineWidth: 1)
            )
            .clipShape(RoundedRectangle(cornerRadius: 16))
        }
        .buttonStyle(.plain)
    }
}

// MARK: - Preview

#Preview("ENS + Aztec address") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        VStack(spacing: 12) {
            SearchResultRow(
                title: "honktheg00se.zk",
                subtitle: "ENS address",
                onTap: { print("tap_honk") }
            )
            SearchResultRow(
                title: "0x1234…abcd",
                subtitle: "Aztec address",
                onTap: { print("tap_address") }
            )
        }
        .padding(20)
    }
}
