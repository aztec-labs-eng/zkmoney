import SwiftUI

/// Direction of a transaction in the wallet history view.
enum TransactionDirection {
    case deposit
    case withdrawal
}

/// Chat-bubble style transaction row used in `WalletHistoryContentView`.
///
/// - Withdrawals: right-aligned with purple/cyan gradient background
/// - Deposits: left-aligned with translucent gray background
///
/// Each bubble shows: type chip with arrow icon, amount, and time + status.
/// When `bridgePhase` is non-empty it takes precedence over `status` and
/// shows the L1→L2 stealth bridge phase instead.
struct TransactionBubble: View {
    let direction: TransactionDirection
    let amount: String              // e.g. "$25.23" or "-$37.25"
    let timeLabel: String           // e.g. "16:42"
    let status: String              // mirrors WalletConnectContext txStatus
    let errorMessage: String?
    let walletImageUrl: String?
    var bridgePhase: String = ""    // "" | "detecting" | "sweeping" | "claiming" | "done" | "failed"

    var body: some View {
        HStack(alignment: .bottom, spacing: 4) {
            if direction == .deposit {
                walletAvatar
                bubble
                Spacer(minLength: 0)
            } else {
                Spacer(minLength: 0)
                bubble
                walletAvatar
            }
        }
    }

    // MARK: - Bubble

    private var bubble: some View {
        VStack(alignment: direction == .deposit ? .leading : .trailing, spacing: 8) {
            typeChip
            amountSection
        }
        .padding(12)
        .frame(minWidth: 150, idealWidth: 200, maxWidth: 240, alignment: direction == .deposit ? .leading : .trailing)
        .background(bubbleBackground)
        .clipShape(BubbleShape(direction: direction))
    }

    // MARK: - Type Chip

    private var typeChip: some View {
        HStack(spacing: 4) {
            if direction == .deposit {
                Image(systemName: "arrow.down.to.line.compact")
                    .font(.system(size: 10, weight: .medium))
                    .foregroundColor(.white)
            }

            Text(direction == .deposit ? "Deposit" : "Withdrawal")
                .font(.system(size: 10, weight: .medium))
                .foregroundColor(.white)
                .tracking(-0.11)

            if direction == .withdrawal {
                Image(systemName: "arrow.up.to.line.compact")
                    .font(.system(size: 10, weight: .medium))
                    .foregroundColor(.white)
            }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 2)
        .modifier(LiquidGlassCapsuleModifier(
            fallbackColor: Color.white.opacity(0.03),
            shadowColor: .black.opacity(0.1),
            shadowRadius: 5.5
        ))
    }

    // MARK: - Amount + Status

    private var amountSection: some View {
        VStack(alignment: direction == .deposit ? .leading : .trailing, spacing: 4) {
            Text(amount)
                .font(.system(size: 24, weight: .medium))
                .foregroundColor(Color(hex: "#FDFDFD"))
                .lineLimit(1)
                .minimumScaleFactor(0.7)

            HStack(spacing: 8) {
                Text(displayLabel)
                    .font(.system(size: 11, weight: .medium))
                    .foregroundColor(AppTheme.secondaryText)
                    .tracking(-0.121)
                    .lineLimit(1)

                statusIcon
            }
            .padding(.horizontal, 4)
        }
    }

    /// What text appears next to the status icon — when the bridge is active
    /// it overrides the time/status label with the current phase.
    private var displayLabel: String {
        if !bridgePhase.isEmpty {
            switch bridgePhase {
            case "detecting": return "Waiting for relayer"
            case "sweeping":  return "Sweeping"
            case "claiming":  return "Claiming"
            case "stalled":   return "Bridge stalled"
            case "done":      return timeLabel
            case "failed":    return "Bridge failed"
            default:          return timeLabel
            }
        }
        switch status {
        case "awaiting_signature": return "Awaiting signature"
        case "pending":            return "Sending"
        case "confirmed":          return timeLabel
        case "failed":             return "Failed"
        default:                   return timeLabel
        }
    }

    @ViewBuilder
    private var statusIcon: some View {
        if !bridgePhase.isEmpty {
            switch bridgePhase {
            case "detecting", "sweeping", "claiming":
                ProgressView()
                    .tint(AppTheme.secondaryText)
                    .scaleEffect(0.55)
            case "stalled":
                Image(systemName: "exclamationmark.triangle.fill")
                    .font(.system(size: 11))
                    .foregroundColor(Color(hex: "#F59E0B"))
            case "done":
                Image(systemName: "checkmark")
                    .font(.system(size: 11, weight: .bold))
                    .foregroundColor(Color(hex: "#22C55E"))
            case "failed":
                Image(systemName: "xmark.circle.fill")
                    .font(.system(size: 11))
                    .foregroundColor(Color(hex: "#EF4444"))
            default:
                EmptyView()
            }
        } else {
            switch status {
            case "awaiting_signature", "pending":
                ProgressView()
                    .tint(AppTheme.secondaryText)
                    .scaleEffect(0.55)
            case "confirmed":
                Image(systemName: "checkmark")
                    .font(.system(size: 11, weight: .bold))
                    .foregroundColor(Color(hex: "#22C55E"))
            case "failed":
                Image(systemName: "xmark.circle.fill")
                    .font(.system(size: 11))
                    .foregroundColor(Color(hex: "#EF4444"))
            default:
                EmptyView()
            }
        }
    }

    // MARK: - Background

    @ViewBuilder
    private var bubbleBackground: some View {
        if direction == .withdrawal {
            AppTheme.purpleCyanGradient
        } else {
            Color(red: 253/255, green: 253/255, blue: 253/255).opacity(0.1)
        }
    }

    // MARK: - Wallet Avatar

    @ViewBuilder
    private var walletAvatar: some View {
        if let url = walletImageUrl, let imageURL = URL(string: url) {
            AsyncImage(url: imageURL) { phase in
                switch phase {
                case .success(let image):
                    image
                        .resizable()
                        .aspectRatio(contentMode: .fill)
                default:
                    Color.white.opacity(0.05)
                }
            }
            .frame(width: 40, height: 40)
            .clipShape(Circle())
        } else {
            Image(systemName: "wallet.pass")
                .font(.system(size: 16))
                .foregroundColor(.white.opacity(0.3))
                .frame(width: 40, height: 40)
                .background(Color.white.opacity(0.05))
                .clipShape(Circle())
        }
    }
}

/// Chat-bubble shape with three rounded corners and one squared corner adjacent to the avatar.
private struct BubbleShape: Shape {
    let direction: TransactionDirection
    let cornerRadius: CGFloat = 12

    func path(in rect: CGRect) -> Path {
        let r = cornerRadius
        var path = Path()

        if direction == .deposit {
            // Squared bottom-left (next to avatar on the left)
            path.move(to: CGPoint(x: 0, y: 0))
            path.addLine(to: CGPoint(x: rect.width - r, y: 0))
            path.addArc(
                center: CGPoint(x: rect.width - r, y: r),
                radius: r,
                startAngle: .degrees(-90),
                endAngle: .degrees(0),
                clockwise: false
            )
            path.addLine(to: CGPoint(x: rect.width, y: rect.height - r))
            path.addArc(
                center: CGPoint(x: rect.width - r, y: rect.height - r),
                radius: r,
                startAngle: .degrees(0),
                endAngle: .degrees(90),
                clockwise: false
            )
            path.addLine(to: CGPoint(x: 0, y: rect.height))
            path.closeSubpath()
        } else {
            // Squared bottom-right (next to avatar on the right)
            path.move(to: CGPoint(x: r, y: 0))
            path.addLine(to: CGPoint(x: rect.width, y: 0))
            path.addLine(to: CGPoint(x: rect.width, y: rect.height))
            path.addLine(to: CGPoint(x: r, y: rect.height))
            path.addArc(
                center: CGPoint(x: r, y: rect.height - r),
                radius: r,
                startAngle: .degrees(90),
                endAngle: .degrees(180),
                clockwise: false
            )
            path.addLine(to: CGPoint(x: 0, y: r))
            path.addArc(
                center: CGPoint(x: r, y: r),
                radius: r,
                startAngle: .degrees(180),
                endAngle: .degrees(270),
                clockwise: false
            )
            path.closeSubpath()
        }
        return path
    }
}
