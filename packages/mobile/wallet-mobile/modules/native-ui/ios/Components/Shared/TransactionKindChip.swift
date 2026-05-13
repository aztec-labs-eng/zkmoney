import SwiftUI

struct TransactionKindChip: View {
    let kind: HomeTransactionKind

    var body: some View {
        let config = Self.config(for: kind)

        HStack(spacing: 4) {
            if config.iconLeading {
                icon(config)
                label(config)
            } else {
                label(config)
                icon(config)
            }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 2)
        .modifier(LiquidGlassCapsuleModifier(
            fallbackColor: config.fallbackFill,
            tintColor: config.tint,
            tintOpacity: config.tintOpacity,
            shadowColor: .black.opacity(0.1),
            shadowRadius: 4
        ))
    }

    private func icon(_ config: ChipConfig) -> some View {
        Image(systemName: config.icon)
            .font(.system(size: 9, weight: .medium))
            .foregroundColor(config.foreground)
    }

    private func label(_ config: ChipConfig) -> some View {
        Text(config.label)
            .font(.appMicro)
            .foregroundColor(config.foreground)
    }

    private struct ChipConfig {
        let label: String
        let icon: String
        let iconLeading: Bool
        let foreground: Color
        let tint: Color?
        let tintOpacity: Double
        let fallbackFill: Color
    }

    private static func config(for kind: HomeTransactionKind) -> ChipConfig {
        let gold = AppTheme.accentGold

        switch kind {
        case .received:
            return ChipConfig(
                label: "Received",
                icon: "arrowshape.turn.up.left.fill",
                iconLeading: true,
                foreground: .white,
                tint: nil,
                tintOpacity: 0,
                fallbackFill: Color.white.opacity(0.03)
            )
        case .deposit:
            return ChipConfig(
                label: "Deposit",
                icon: "arrow.down.to.line",
                iconLeading: true,
                foreground: .white,
                tint: nil,
                tintOpacity: 0,
                fallbackFill: Color.white.opacity(0.03)
            )
        case .sent:
            return ChipConfig(
                label: "You sent",
                icon: "arrowshape.turn.up.right.fill",
                iconLeading: false,
                foreground: .white,
                tint: nil,
                tintOpacity: 0,
                fallbackFill: Color.white.opacity(0.03)
            )
        case .withdraw:
            return ChipConfig(
                label: "Withdrawal",
                icon: "arrow.up.to.line",
                iconLeading: false,
                foreground: .white,
                tint: nil,
                tintOpacity: 0,
                fallbackFill: Color.white.opacity(0.03)
            )
        case .incomingRequest:
            return ChipConfig(
                label: "You owe",
                icon: "clock.fill",
                iconLeading: false,
                foreground: gold,
                tint: gold,
                tintOpacity: 0.18,
                fallbackFill: gold.opacity(0.08)
            )
        case .outgoingLink:
            return ChipConfig(
                label: "You send",
                icon: "arrowshape.turn.up.right.fill",
                iconLeading: false,
                foreground: gold,
                tint: gold,
                tintOpacity: 0.18,
                fallbackFill: gold.opacity(0.08)
            )
        }
    }
}

// MARK: - Preview

#Preview {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        VStack(alignment: .leading, spacing: 12) {
            TransactionKindChip(kind: .received)
            TransactionKindChip(kind: .sent)
            TransactionKindChip(kind: .deposit)
            TransactionKindChip(kind: .withdraw)
            TransactionKindChip(kind: .incomingRequest)
            TransactionKindChip(kind: .outgoingLink)
        }
        .padding(24)
    }
}
