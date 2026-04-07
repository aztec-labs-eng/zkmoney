import SwiftUI

/// Single transaction row passed in from React Native via the view model.
struct WalletHistoryTx: Identifiable, Equatable {
    let id: String
    let direction: TransactionDirection
    let amount: String
    let timeLabel: String
    let dateLabel: String
    let status: String
    let errorMessage: String?
    let bridgePhase: String  // "" for non-active or non-deposit transactions
}

/// Wallet history screen — chat-bubble style transaction list with the
/// linked wallet header. Replaces the auto-closing `DepositConfirmation`
/// screen so users can see the deposit progress over time.
struct WalletHistoryContentView: View {
    @ObservedObject var viewModel: WalletHistoryViewModel
    var onDepositAgainTap: (() -> Void)?
    var onWithdrawTap: (() -> Void)?
    var onBack: (() -> Void)?

    var body: some View {
        ModalContainerView(isVisible: $viewModel.visible) { animateOut in
            VStack(spacing: 0) {
                WalletNavBar(
                    walletName: viewModel.walletName,
                    walletAddress: viewModel.walletAddress,
                    walletImageUrl: viewModel.walletImageUrl,
                    onBack: {
                        animateOut()
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                            onBack?()
                        }
                    }
                )
                .padding(.horizontal, 16)

                content
                    .padding(.horizontal, 24)

                Spacer(minLength: 0)

                bottomActionBar
                    .padding(.horizontal, 24)
                    .padding(.bottom, 16)
            }
        }
    }

    // MARK: - Content

    private var content: some View {
        ScrollView(showsIndicators: false) {
            VStack(spacing: 16) {
                ForEach(groupedSections, id: \.0) { (dateLabel, transactions) in
                    Text(dateLabel)
                        .font(.system(size: 12, weight: .medium))
                        .foregroundColor(AppTheme.secondaryText)
                        .padding(.top, 8)
                        .frame(maxWidth: .infinity)

                    ForEach(transactions) { tx in
                        TransactionBubble(
                            direction: tx.direction,
                            amount: tx.amount,
                            timeLabel: tx.timeLabel,
                            status: tx.status,
                            errorMessage: tx.errorMessage,
                            walletImageUrl: viewModel.walletImageUrl,
                            bridgePhase: tx.bridgePhase
                        )
                    }
                }

                // Bridge timeline for the active deposit (if any)
                if let active = activeBridgeTransaction {
                    bridgeTimeline(for: active)
                        .padding(.top, 8)
                }
            }
            .padding(.vertical, 8)
        }
    }

    /// Group transactions by date label, preserving insertion order.
    private var groupedSections: [(String, [WalletHistoryTx])] {
        var seen: [String] = []
        var groups: [String: [WalletHistoryTx]] = [:]
        for tx in viewModel.transactions {
            if groups[tx.dateLabel] == nil {
                seen.append(tx.dateLabel)
                groups[tx.dateLabel] = []
            }
            groups[tx.dateLabel]?.append(tx)
        }
        return seen.map { ($0, groups[$0] ?? []) }
    }

    private var activeBridgeTransaction: WalletHistoryTx? {
        viewModel.transactions.first(where: { !$0.bridgePhase.isEmpty })
    }

    // MARK: - Bridge Timeline

    private func bridgeTimeline(for tx: WalletHistoryTx) -> some View {
        let stepIndex: Int = {
            switch tx.bridgePhase {
            case "detecting": return 1
            case "sweeping":  return 2
            case "claiming":  return 3
            case "done":      return 4
            case "failed":    return 1
            // Stalled means the relayer is unreachable. We can't tell how
            // far the bridge progressed before stalling, but we know L1
            // confirmed (we wouldn't be polling otherwise) so light up the
            // first dot in the warning color and freeze the rest.
            case "stalled":   return 1
            default:          return 0
            }
        }()
        let failed = tx.bridgePhase == "failed"
        let stalled = tx.bridgePhase == "stalled"

        return VStack(spacing: 8) {
            HStack(spacing: 4) {
                timelineDot(filled: stepIndex >= 1, failed: failed, stalled: stalled)
                timelineBar(filled: stepIndex >= 2)
                timelineDot(filled: stepIndex >= 2, failed: failed, stalled: stalled)
                timelineBar(filled: stepIndex >= 3)
                timelineDot(filled: stepIndex >= 3, failed: failed, stalled: stalled)
                timelineBar(filled: stepIndex >= 4)
                timelineDot(filled: stepIndex >= 4, failed: failed, stalled: stalled)
            }
            HStack {
                timelineLabel("L1", active: stepIndex >= 1)
                Spacer()
                timelineLabel("Detected", active: stepIndex >= 1)
                Spacer()
                timelineLabel("Swept", active: stepIndex >= 2)
                Spacer()
                timelineLabel("Claimed", active: stepIndex >= 4)
            }
        }
        .padding(12)
        .background(Color.white.opacity(0.05))
        .clipShape(RoundedRectangle(cornerRadius: 12))
    }

    private func timelineDot(filled: Bool, failed: Bool, stalled: Bool = false) -> some View {
        let color: Color
        if failed {
            color = Color(hex: "#EF4444")
        } else if stalled && filled {
            color = Color(hex: "#F59E0B")
        } else if filled {
            color = Color(hex: "#22C55E")
        } else {
            color = Color.white.opacity(0.15)
        }
        return Circle()
            .fill(color)
            .frame(width: 8, height: 8)
    }

    private func timelineBar(filled: Bool) -> some View {
        Rectangle()
            .fill(filled ? Color(hex: "#22C55E") : Color.white.opacity(0.15))
            .frame(height: 2)
    }

    private func timelineLabel(_ text: String, active: Bool) -> some View {
        Text(text)
            .font(.system(size: 9, weight: .medium))
            .foregroundColor(active ? Color.white.opacity(0.8) : AppTheme.secondaryText)
    }

    // MARK: - Bottom Actions

    private var bottomActionBar: some View {
        HStack(spacing: 12) {
            Button(action: { onWithdrawTap?() }) {
                HStack(spacing: 4) {
                    Image(systemName: "arrow.up")
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundColor(.white)

                    Text("Withdraw")
                        .font(.system(size: 18, weight: .semibold))
                        .foregroundColor(.white)
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 16)
                .background(Color(hex: "#1A1A1A"))
                .overlay(
                    Capsule().stroke(Color(hex: "#2A2A2A"), lineWidth: 1)
                )
                .clipShape(Capsule())
            }
            .buttonStyle(ScaleButtonStyle())

            Button(action: { onDepositAgainTap?() }) {
                HStack(spacing: 4) {
                    Text("Deposit")
                        .font(.system(size: 18, weight: .semibold))
                        .foregroundColor(.white)

                    Image(systemName: "arrow.down")
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundColor(.white)
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 16)
                .background(AppTheme.purpleCyanGradient)
                .clipShape(Capsule())
            }
            .buttonStyle(ScaleButtonStyle())
        }
    }
}
