import SwiftUI

struct ActivityView: View {
    var transactions: [HomeTransaction] = []
    var recovery: ActivityRecoveryItem? = nil
    @Binding var activeFilter: ActivityFilter?
    var showBack: Bool = true
    var onBack: () -> Void = {}
    var onFilterTap: () -> Void = {}
    var onTransactionTap: (String) -> Void = { _ in }
    var isRefreshing: Bool = false
    var isSyncing: Bool = false
    /// Closure provider for the live `isRefreshing` flag — the anchor's
    /// re-fire guard must read the latest value, not a frozen capture.
    var isRefreshingProvider: (() -> Bool)? = nil
    var onRefresh: (() -> Void)? = nil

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
            // Unsettled / actionable: in-flight rows, an unclaimed paylink (its
            // create tx is terminal so `pending` is false — match the
            // "Unclaimed" phaseLabel instead), or a pending money request.
            // Fulfilled request links (`phaseLabel == "Paid"`) are settled.
            return tx.pending || tx.phaseLabel == "Unclaimed" || tx.kind == .incomingRequest
                || (tx.kind == .outgoingRequest && tx.pending)
        // Deposits are incoming, withdrawals outgoing — they fold into the
        // Received / Sent facets (the dedicated bridge filters were dropped
        // to match the 3-chip Figma).
        case .received:
            return tx.kind == .received || tx.kind == .deposit
                || (tx.kind == .outgoingRequest && tx.phaseLabel == "Paid")
        case .sent: return tx.kind == .sent || tx.kind == .withdraw
        // Money requests between contacts. Link-shared requests carry the
        // chain-link glyph and live under `.links`, so exclude them here.
        case .requests:
            return (tx.kind == .incomingRequest || tx.kind == .outgoingRequest) && !isLink(tx)
        // Paylinks and payment-request links — both render the chain-link glyph.
        case .links:
            return tx.kind == .outgoingLink || isLink(tx)
        }
    }

    /// A paylink or a link-shared payment request — both render the chain-link
    /// glyph, which no other row kind uses.
    private func isLink(_ tx: HomeTransaction) -> Bool {
        if case .linkGlyph = tx.avatar { return true }
        return false
    }

    private func matchesSearch(_ tx: HomeTransaction) -> Bool {
        guard !searchText.isEmpty else { return true }
        return tx.counterparty.lowercased().contains(searchText.lowercased())
    }

    var body: some View {
        ZStack(alignment: .top) {
            AuroraBackground()

            ScrollView(.vertical, showsIndicators: false) {
                if onRefresh != nil || isRefreshingProvider != nil {
                    PullToRefreshAnchor(
                        threshold: 80,
                        coordinateSpace: "activityScroll",
                        isRefreshing: isRefreshingProvider?() ?? false,
                        onRefresh: onRefresh
                    )
                }

                VStack(spacing: 0) {
                    if isSyncing {
                        VStack(spacing: 8) {
                            ForEach(0..<5, id: \.self) { _ in ActivityListRowSkeleton() }
                        }
                        .padding(.horizontal, 24)
                        .padding(.bottom, 140)
                        .accessibilityIdentifier("activity-syncing-skeleton")
                    } else if hasResults {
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
            .scrollDismissesKeyboardCompat(.immediately)
            .coordinateSpace(name: "activityScroll")

            ActivityPinnedHeader(
                searchText: $searchText,
                activeFilter: $activeFilter,
                showBack: showBack,
                onBack: onBack,
                onFilter: onFilterTap
            )

            // Spinner sits below the pinned header — an edge-anchored
            // UIRefreshControl would be covered by it.
            if isRefreshing {
                ProgressView()
                    .progressViewStyle(CircularProgressViewStyle(tint: .white))
                    .padding(.top, ActivityPinnedHeader.height + 8)
                    .transition(.opacity)
            }
        }
        .colorScheme(.dark)
        // Tap outside any interactive element (search field, row buttons,
        // pinned-header chips) dismisses the search keyboard. The search
        // field's `@FocusState` is private to `ActivitySearchBar`, so we
        // resign the system's first responder rather than touching it
        // directly — same end result.
        .contentShape(Rectangle())
        .onTapGesture {
            UIApplication.shared.sendAction(
                #selector(UIResponder.resignFirstResponder),
                to: nil, from: nil, for: nil
            )
        }
    }

    private func dateGroupSection(_ section: DateGroupedSection<HomeTransaction>) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(section.dateLabel)
                .font(.appCaptionMedium)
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
                .font(.appCardTitleMedium)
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
            switch filter {
            case .requests: return "No requests"
            case .links: return "No links"
            default: return "No \(filter.displayLabel.lowercased()) transactions"
            }
        }
        if !searchText.isEmpty {
            return "No transactions match \"\(searchText)\""
        }
        return "No transactions yet"
    }
}

// MARK: - Preview

private struct ActivityViewPreviewHost: View {
    @State private var activeFilter: ActivityFilter?
    let transactions: [HomeTransaction]
    let recovery: ActivityRecoveryItem?

    var isSyncing = false

    init(transactions: [HomeTransaction], recovery: ActivityRecoveryItem?, filter: ActivityFilter? = nil) {
        self.transactions = transactions
        self.recovery = recovery
        _activeFilter = State(initialValue: filter)
    }

    var body: some View {
        ZStack(alignment: .bottom) {
            ActivityView(
                transactions: transactions,
                recovery: recovery,
                activeFilter: $activeFilter,
                onBack: { print("back") },
                onFilterTap: { print("filter") },
                onTransactionTap: { id in print("tap \(id)") },
                isSyncing: isSyncing
            )

            TabBarShell(viewModel: Self.previewTabBarViewModel())
                .frame(height: 100)
        }
    }

    /// Standard 4-tab layout used in production. Lets the previews render
    /// with the same `TabBarShell` overlay React adds at runtime.
    private static func previewTabBarViewModel() -> TabBarViewModel {
        let vm = TabBarViewModel()
        vm.activeTab = "activity"
        vm.tabs = [
            TabConfig(name: "index", label: "Home", icon: "house.fill"),
            TabConfig(name: "activity", label: "Activity", icon: "clock.fill"),
            TabConfig(name: "payments", label: "Payments", icon: "arrow.up.arrow.down"),
            TabConfig(name: "profile", label: "Profile", icon: "person.crop.circle.fill"),
        ]
        return vm
    }
}

#Preview("Empty") {
    ActivityViewPreviewHost(transactions: [], recovery: nil)
}

#Preview("Syncing") {
    var host = ActivityViewPreviewHost(transactions: [], recovery: nil)
    host.isSyncing = true
    return host
}

#Preview("With Transactions") {
    let contactColors = [Color(hex: "#A000FF"), Color(hex: "#0099FF")]
    return ActivityViewPreviewHost(
        transactions: [
            // Today — settled contact send, an "Owes you" money request (gold
            // badge + Cancel/Remind), a private receive, and a bridge deposit
            // (wallet glyph + gold "Linked" badge).
            HomeTransaction(
                id: "tx-1",
                counterparty: "@cyphergirl",
                timestamp: Date().addingTimeInterval(-1800),
                amount: "-$37.25",
                kind: .sent,
                avatar: .contact(name: "Cypher Girl", colors: contactColors)
            ),
            HomeTransaction(
                id: "tx-2",
                counterparty: "@theo",
                timestamp: Date().addingTimeInterval(-3600),
                amount: "+$250.00",
                kind: .incomingRequest,
                avatar: .contact(name: "Theo", colors: contactColors),
                phaseLabel: "Owes you",
                actions: [
                    TransactionRowAction(title: "Cancel", style: .neutral, onTap: {}),
                    TransactionRowAction(title: "Remind", style: .gradient, onTap: {}),
                ]
            ),
            HomeTransaction(
                id: "tx-3",
                counterparty: "Private Money",
                timestamp: Date().addingTimeInterval(-5400),
                amount: "+$47.63",
                kind: .received,
                avatar: .contact(name: "Private Money", colors: contactColors)
            ),
            HomeTransaction(
                id: "tx-4",
                counterparty: "Rainbow",
                timestamp: Date().addingTimeInterval(-7200),
                amount: "+$250.00",
                kind: .deposit,
                avatar: .walletGlyph
            ),
            // Yesterday — an unclaimed paylink (link glyph + gold "Unclaimed"
            // driven by phaseLabel, not the pending flag, + Cancel/Share), a
            // settled send, and a failed send.
            HomeTransaction(
                id: "tx-5",
                counterparty: "Sent via link",
                timestamp: Date().addingTimeInterval(-86400),
                amount: "-$50.25",
                kind: .outgoingLink,
                avatar: .linkGlyph,
                phaseLabel: "Unclaimed",
                actions: [
                    TransactionRowAction(title: "Cancel", style: .neutral, onTap: {}),
                    TransactionRowAction(title: "Share", style: .gradient, onTap: {}),
                ]
            ),
            HomeTransaction(
                id: "tx-6",
                counterparty: "0xabc…69db",
                timestamp: Date().addingTimeInterval(-90000),
                amount: "-$50.25",
                kind: .sent,
                phaseLabel: "Complete"
            ),
            HomeTransaction(
                id: "tx-7",
                counterparty: "Michael",
                timestamp: Date().addingTimeInterval(-86400 * 6),
                amount: "-$92.01",
                kind: .sent,
                avatar: .contact(name: "Michael", colors: contactColors),
                phaseLabel: "Failed"
            ),
        ],
        recovery: nil
    )
}

#Preview("Links Filter") {
    let contactColors = [Color(hex: "#A000FF"), Color(hex: "#0099FF")]
    return ActivityViewPreviewHost(
        transactions: [
            HomeTransaction(
                id: "tx-1",
                counterparty: "Sent via link",
                timestamp: Date().addingTimeInterval(-1800),
                amount: "-$50.25",
                kind: .outgoingLink,
                avatar: .linkGlyph,
                phaseLabel: "Unclaimed"
            ),
            HomeTransaction(
                id: "tx-2",
                counterparty: "Requested via link",
                timestamp: Date().addingTimeInterval(-3600),
                amount: "+$20.00",
                kind: .outgoingRequest,
                avatar: .linkGlyph,
                phaseLabel: "Pending"
            ),
            HomeTransaction(
                id: "tx-3",
                counterparty: "@theo",
                timestamp: Date().addingTimeInterval(-5400),
                amount: "+$250.00",
                kind: .outgoingRequest,
                avatar: .contact(name: "Theo", colors: contactColors),
                phaseLabel: "Owes you"
            ),
        ],
        recovery: nil,
        filter: .links
    )
}

#Preview("With Recovery") {
    ActivityViewPreviewHost(
        transactions: [
            HomeTransaction(
                id: "tx-1",
                counterparty: "Alice",
                timestamp: Date().addingTimeInterval(-3600),
                amount: "+$120.00",
                kind: .received
            ),
        ],
        recovery: ActivityRecoveryItem(
            counterparty: "Charlie",
            timestamp: Date().addingTimeInterval(-7200),
            amount: "$25.00",
            onRecover: { print("recover") }
        )
    )
}
