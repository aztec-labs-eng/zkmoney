import SwiftUI

/// One step in the L1→L2 stealth bridge progress timeline.
struct ProgressStep: Equatable {
    /// Stable key — "l1" | "detect" | "sweep" | "claim" | "done".
    let key: String
    /// Short label for the expanded timeline row, e.g. "L1 confirmed".
    let label: String
    /// "done" | "current" | "pending" | "failed" | "stalled".
    let state: String
    /// When non-nil, tapping the step row opens this URL in Safari (block explorer).
    let explorerUrl: String?
}

/// Per-bubble bridge progress payload. Absent for terminal (`done`) deposits
/// and non-deposit transactions — bubbles render their normal terminal look
/// when this is nil.
struct BridgeProgress: Equatable {
    /// Always 5 entries in fixed order (l1, detect, sweep, claim, done).
    let steps: [ProgressStep]
    /// Short status shown under the dot row when collapsed, e.g. "Sweeping".
    let currentLabel: String
    /// False for terminal phases — bubble should hide all progress UI.
    let isExpandable: Bool
}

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
    let progress: BridgeProgress?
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
                            bridgePhase: tx.bridgePhase,
                            progress: tx.progress,
                            initiallyExpanded: tx.id == initiallyExpandedTxId
                        )
                    }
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

    /// The most recent in-flight deposit (if any) — its bubble auto-expands
    /// on first render so the user immediately sees the bridge timeline
    /// without having to tap. Once it terminates the bubble collapses
    /// because `progress` becomes nil.
    private var initiallyExpandedTxId: String? {
        viewModel.transactions
            .last(where: { $0.progress?.isExpandable == true })?
            .id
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
