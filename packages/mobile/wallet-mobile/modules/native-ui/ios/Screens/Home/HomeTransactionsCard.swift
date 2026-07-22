import SwiftUI

struct HomeTransactionsCard: View {
    let tabs: [String]
    @Binding var activeTab: Int
    var transactions: [HomeTransaction] = []
    var pendingTransactions: [HomeTransaction] = []
    var showDepositOverlay: Bool = true
    let emptyTitle: String
    let emptyDescription: String
    let ctaTitle: String
    var onCTATap: () -> Void
    var onSeeAllTap: (() -> Void)? = nil
    var onTransactionTap: (String) -> Void = { _ in }

    private var pendingCount: Int { pendingTransactions.count }

    private var isPendingTabActive: Bool {
        guard activeTab >= 0, activeTab < tabs.count else { return false }
        return tabs[activeTab].lowercased() == "pending"
    }

    private let brandGradient = AppTheme.purpleCyanGradient

    var body: some View {
        VStack(alignment: .leading, spacing: 24) {
            HStack(spacing: 0) {
                HStack(spacing: 24) {
                    ForEach(Array(tabs.enumerated()), id: \.offset) { index, title in
                        tabLabel(title, index: index)
                    }
                }
                Spacer()
                if !showDepositOverlay {
                    Button {
                        onSeeAllTap?()
                    } label: {
                        Image(systemName: "arrow.right")
                            .font(.appCardTitleMedium)
                            .foregroundColor(AppTheme.primaryText)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("See all transactions")
                    .accessibilityIdentifier("home-transactions-see-all")
                }
            }

            if showDepositOverlay {
                ZStack(alignment: .top) {
                    backgroundContent
                        .mask(
                            LinearGradient(
                                stops: [
                                    .init(color: .black, location: 0),
                                    .init(color: .black, location: 0.4),
                                    .init(color: .clear, location: 1)
                                ],
                                startPoint: .top,
                                endPoint: .bottom
                            )
                        )

                    depositOverlay
                }
            } else {
                VStack(spacing: 8) {
                    if isPendingTabActive {
                        if pendingTransactions.isEmpty {
                            pendingEmptyState
                        } else {
                            ForEach(pendingTransactions) { tx in
                                row(for: tx)
                                    .transition(.opacity.combined(with: .move(edge: .top)))
                            }
                        }
                    } else {
                        if transactions.isEmpty {
                            transactionsEmptyState
                        } else {
                            ForEach(transactions) { tx in
                                row(for: tx)
                            }
                        }
                    }
                }
                .animation(.easeInOut(duration: 0.3), value: pendingTransactions.map(\.id))
            }
        }
        .padding(16)
        .background(
            RoundedRectangle(cornerRadius: 12)
                .fill(Color.white.opacity(0.03))
        )
        .shadow(color: .black.opacity(0.05), radius: 22, x: 0, y: 0)
    }

    private func row(for tx: HomeTransaction) -> some View {
        Button {
            onTransactionTap(tx.id)
        } label: {
            ActivityListRow(transaction: tx)
        }
        .buttonStyle(ScaleButtonStyle())
        .accessibilityIdentifier("home-transaction-\(tx.id)")
    }

    private var pendingEmptyState: some View {
        Text("No pending transactions")
            .font(.appCaption)
            .foregroundColor(AppTheme.secondaryText)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, 8)
    }

    // Funded users with no settled history yet (e.g. only an in-flight deposit,
    // which now lives exclusively under the Pending tab) would otherwise see a
    // blank Transactions tab. Mirror the pending empty state so the tab reads
    // intentionally empty rather than broken.
    private var transactionsEmptyState: some View {
        Text("No transactions yet")
            .font(.appCaption)
            .foregroundColor(AppTheme.secondaryText)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, 8)
    }

    private func tabLabel(_ text: String, index: Int) -> some View {
        Button {
            withAnimation(.easeInOut(duration: 0.15)) { activeTab = index }
        } label: {
            HStack(spacing: 4) {
                Text(text)
                    .font(.scaledSen(16, weight: activeTab == index ? .semibold : .regular, relativeTo: .headline))
                    .foregroundColor(activeTab == index ? AppTheme.primaryText : AppTheme.secondaryText)

                if text.lowercased() == "pending", pendingCount > 0 {
                    Text("\(pendingCount)")
                        .font(.appCaptionMedium)
                        .foregroundColor(.white)
                        .frame(minWidth: 20, minHeight: 20)
                        .padding(.horizontal, 4)
                        .background(
                            Capsule().fill(brandGradient)
                        )
                }
            }
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("home-transactions-tab-\(text.lowercased())")
    }

    @ViewBuilder
    private var backgroundContent: some View {
        if transactions.isEmpty {
            skeletonRow
        } else {
            VStack(spacing: 8) {
                ForEach(transactions) { transaction in
                    ActivityListRow(transaction: transaction)
                }
            }
        }
    }

    private var depositOverlay: some View {
        VStack(spacing: 24) {
            VStack(spacing: 8) {
                Image("home-empty-deposit", bundle: NativeUIBundle.bundle)
                    .resizable()
                    .aspectRatio(contentMode: .fit)
                    .frame(width: 64, height: 47)

                VStack(spacing: 4) {
                    Text(emptyTitle)
                        .font(.scaledSen(16, weight: .regular, relativeTo: .headline))
                        .foregroundColor(AppTheme.primaryText)
                    Text(emptyDescription)
                        .font(.appCaption)
                        .foregroundColor(AppTheme.secondaryText)
                        .multilineTextAlignment(.center)
                        .frame(maxWidth: 211)
                }
            }

            Button(action: onCTATap) {
                Text(ctaTitle)
                    .font(.appSectionHead)
                    .foregroundColor(.white)
                    .frame(maxWidth: .infinity)
                    .frame(height: 56)
                    .background(brandGradient)
                    .clipShape(Capsule())
            }
            .buttonStyle(ScaleButtonStyle())
            .accessibilityIdentifier("home-transactions-empty-cta")
        }
        .padding(.top, 40)
    }

    private var skeletonRow: some View {
        HStack(spacing: 16) {
            Circle()
                .fill(Color.white.opacity(0.1))
                .frame(width: 40, height: 40)
            VStack(alignment: .leading, spacing: 7) {
                Capsule().fill(Color.white.opacity(0.1)).frame(width: 101, height: 13)
                Capsule().fill(Color.white.opacity(0.1)).frame(width: 82, height: 13)
            }
            Spacer()
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 12)
                .fill(Color.white.opacity(0.05))
                .overlay(
                    RoundedRectangle(cornerRadius: 12)
                        .strokeBorder(Color.white.opacity(0.1), lineWidth: 1)
                )
        )
    }
}

// MARK: - Preview

private struct HomeTransactionsCardPreviewHost: View {
    @State private var activeTab: Int = 0
    let transactions: [HomeTransaction]
    let pendingTransactions: [HomeTransaction]
    let showDepositOverlay: Bool

    var body: some View {
        ZStack {
            AppTheme.backgroundGradient.ignoresSafeArea()
            HomeTransactionsCard(
                tabs: ["Transactions", "Pending"],
                activeTab: $activeTab,
                transactions: transactions,
                pendingTransactions: pendingTransactions,
                showDepositOverlay: showDepositOverlay,
                emptyTitle: "Deposit Funds",
                emptyDescription: "Add funds to get started with private payments",
                ctaTitle: "Deposit",
                onCTATap: { print("cta") },
                onSeeAllTap: { print("see_all") },
                onTransactionTap: { id in print("tap \(id)") }
            )
            .padding(24)
        }
    }
}

#Preview("Deposit Overlay") {
    HomeTransactionsCardPreviewHost(
        transactions: [],
        pendingTransactions: [],
        showDepositOverlay: true
    )
}

#Preview("With Transactions") {
    HomeTransactionsCardPreviewHost(
        transactions: [
            HomeTransaction(
                id: "tx-1",
                counterparty: "Alice",
                timestamp: Date().addingTimeInterval(-3600),
                amount: "+$120.00",
                kind: .received
            ),
            HomeTransaction(
                id: "tx-2",
                counterparty: "Bob",
                timestamp: Date().addingTimeInterval(-7200),
                amount: "-$45.00",
                kind: .sent
            ),
        ],
        pendingTransactions: [
            HomeTransaction(
                id: "tx-3",
                counterparty: "Bridge",
                timestamp: Date(),
                amount: "+$500.00",
                kind: .deposit,
                pending: true
            ),
        ],
        showDepositOverlay: false
    )
}
