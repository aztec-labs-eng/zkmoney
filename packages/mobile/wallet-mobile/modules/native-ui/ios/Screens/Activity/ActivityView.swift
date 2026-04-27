import SwiftUI

struct ActivityView: View {
    var transactions: [HomeTransaction] = []
    var recovery: ActivityRecoveryItem? = nil
    @Binding var activeFilter: ActivityFilter?
    var onBack: () -> Void = {}
    var onFilterTap: () -> Void = {}
    var onTransactionTap: (String) -> Void = { _ in }

    @State private var searchText: String = ""

    private var filteredTransactions: [HomeTransaction] {
        transactions
            .filter(matchesFilters)
            .sorted { $0.timestamp > $1.timestamp }
    }

    private var sections: [DateGroupedSection<HomeTransaction>] {
        DateGrouping.group(filteredTransactions, by: \.timestamp)
    }

    private var hasResults: Bool {
        !filteredTransactions.isEmpty
    }

    private var hasActiveFilterOrSearch: Bool {
        activeFilter != nil || !searchText.isEmpty
    }

    private func matchesFilters(_ tx: HomeTransaction) -> Bool {
        matchesFilter(tx) && matchesSearch(tx)
    }

    private func matchesFilter(_ tx: HomeTransaction) -> Bool {
        guard let filter = activeFilter else { return true }
        switch filter {
        case .pending:
            return tx.pending || tx.kind == .incomingRequest || tx.kind == .outgoingLink
        case .received: return tx.kind == .received
        case .sent: return tx.kind == .sent
        case .deposit: return tx.kind == .deposit
        case .withdrawal: return tx.kind == .withdraw
        }
    }

    private func matchesSearch(_ tx: HomeTransaction) -> Bool {
        guard !searchText.isEmpty else { return true }
        return tx.counterparty.lowercased().contains(searchText.lowercased())
    }

    var body: some View {
        ZStack(alignment: .top) {
            AuroraBackground()

            ScrollView(.vertical, showsIndicators: false) {
                VStack(spacing: 0) {
                    if hasResults {
                        LazyVStack(alignment: .leading, spacing: 24) {
                            if let recovery {
                                ActivityRecoveryCard(
                                    counterparty: recovery.counterparty,
                                    timestamp: recovery.timestamp,
                                    amount: recovery.amount,
                                    avatar: recovery.avatar,
                                    kind: recovery.kind,
                                    message: recovery.message,
                                    ctaTitle: recovery.ctaTitle,
                                    onRecover: recovery.onRecover
                                )
                            }

                            ForEach(sections) { section in
                                dateGroupSection(section)
                            }
                        }
                        .padding(.horizontal, 24)
                        .padding(.bottom, 140)
                    } else {
                        emptyState
                            .frame(maxWidth: .infinity)
                            .padding(.top, 80)
                            .padding(.bottom, 140)
                    }
                }
                .padding(.top, ActivityPinnedHeader.height)
            }

            ActivityPinnedHeader(
                searchText: $searchText,
                activeFilter: $activeFilter,
                onBack: onBack,
                onFilter: onFilterTap
            )
        }
        .colorScheme(.dark)
    }

    private func dateGroupSection(_ section: DateGroupedSection<HomeTransaction>) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(section.dateLabel)
                .font(.system(size: 12, weight: .medium))
                .foregroundColor(AppTheme.secondaryText)

            VStack(spacing: 8) {
                ForEach(section.items) { tx in
                    row(for: tx)
                }
            }
        }
    }

    private func row(for tx: HomeTransaction) -> some View {
        Button(action: {
            onTransactionTap(tx.id)
        }) {
            ActivityListRow(transaction: tx)
        }
        .buttonStyle(ScaleButtonStyle())
        .accessibilityIdentifier("activity-transaction-\(tx.id)")
    }

    private var emptyState: some View {
        VStack(spacing: 12) {
            Image(systemName: "clock")
                .font(.system(size: 40))
                .foregroundColor(.white.opacity(0.2))

            Text(emptyStateCopy)
                .font(.system(size: 16, weight: .medium))
                .foregroundStyle(
                    LinearGradient(
                        colors: [.white, Color(hex: "#DEDEDE")],
                        startPoint: .leading,
                        endPoint: .trailing
                    )
                )
        }
        .accessibilityIdentifier("activity-empty-state")
    }

    private var emptyStateCopy: String {
        if let filter = activeFilter {
            return "No \(filter.displayLabel.lowercased()) transactions"
        }
        if !searchText.isEmpty {
            return "No transactions match \"\(searchText)\""
        }
        return "No transactions yet"
    }
}
