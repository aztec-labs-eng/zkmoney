import SwiftUI

// MARK: - Data Model

struct NativeTransactionItem: Identifiable, Codable {
    let id: String
    let type: String
    let label: String
    let amount: Double
    let symbol: String
    let price: Double
    let timestamp: Double
    let status: String
}

// MARK: - Filter

private enum TransactionFilter: String, CaseIterable {
    case all = "All"
    case received = "Received"
    case sent = "Sent"
    case deposits = "Deposits"
    case withdrawals = "Withdrawals"
    case faucet = "Faucet"

    var typeMatch: String? {
        switch self {
        case .all: return nil
        case .received: return "received"
        case .sent: return "sent"
        case .deposits: return "deposit"
        case .withdrawals: return "withdrawal"
        case .faucet: return "faucet"
        }
    }
}

// MARK: - Activity Content View

struct ActivityContentView: View {
    @ObservedObject var viewModel: ActivityViewModel
    var onBack: (() -> Void)?
    var onTransactionTap: ((String) -> Void)?

    @State private var searchText: String = ""
    @State private var activeFilter: TransactionFilter = .all
    @FocusState private var isSearchFocused: Bool

    private let purpleCyanGradient = LinearGradient(
        colors: [Color(hex: "#A000FF"), Color(hex: "#0099FF")],
        startPoint: .leading,
        endPoint: .trailing
    )

    // MARK: - Filtered + Grouped

    private var filteredTransactions: [NativeTransactionItem] {
        var items = viewModel.transactions

        // Apply type filter
        if let typeMatch = activeFilter.typeMatch {
            items = items.filter { $0.type == typeMatch }
        }

        // Apply search
        if !searchText.isEmpty {
            items = items.filter {
                $0.label.localizedCaseInsensitiveContains(searchText)
            }
        }

        // Sort newest first
        return items.sorted { $0.timestamp > $1.timestamp }
    }

    private var groupedTransactions: [(String, [NativeTransactionItem])] {
        let calendar = Calendar.current
        var groups: [(String, [NativeTransactionItem])] = []
        var currentKey = ""
        var currentGroup: [NativeTransactionItem] = []

        for tx in filteredTransactions {
            let date = Date(timeIntervalSince1970: tx.timestamp / 1000)
            let key = dateGroupLabel(date: date, calendar: calendar)
            if key != currentKey {
                if !currentGroup.isEmpty {
                    groups.append((currentKey, currentGroup))
                }
                currentKey = key
                currentGroup = [tx]
            } else {
                currentGroup.append(tx)
            }
        }
        if !currentGroup.isEmpty {
            groups.append((currentKey, currentGroup))
        }
        return groups
    }

    private func dateGroupLabel(date: Date, calendar: Calendar) -> String {
        if calendar.isDateInToday(date) { return "Today" }
        if calendar.isDateInYesterday(date) { return "Yesterday" }
        let formatter = DateFormatter()
        formatter.dateFormat = "dd MMMM"
        return formatter.string(from: date)
    }

    // MARK: - Body

    var body: some View {
        VStack(spacing: 0) {
            // Header
            headerView
                .padding(.horizontal, 16)
                .padding(.top, 13)
                .padding(.bottom, 8)

            // Search + Filters
            VStack(spacing: 12) {
                searchBar
                    .padding(.horizontal, 24)

                filterPills
            }
            .padding(.bottom, 24)

            // Transaction list
            if filteredTransactions.isEmpty {
                Spacer()
                emptyStateView
                Spacer()
            } else {
                ZStack(alignment: .bottom) {
                    ScrollView(.vertical, showsIndicators: false) {
                        LazyVStack(alignment: .leading, spacing: 24) {
                            ForEach(groupedTransactions, id: \.0) { dateLabel, txs in
                                dateGroupSection(label: dateLabel, transactions: txs)
                            }
                        }
                        .padding(.horizontal, 24)
                        .padding(.bottom, 120)
                    }

                    // Fade gradient at bottom so content behind tab bar isn't readable
                    LinearGradient(
                        colors: [Color(hex: "#070707").opacity(0), Color(hex: "#070707")],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                    .frame(height: 90)
                    .allowsHitTesting(false)
                }
            }
        }
        .background(
            ZStack {
                Color(hex: "#070707")
                Circle()
                    .fill(Color(hex: "#633AFF"))
                    .frame(width: 552, height: 552)
                    .blur(radius: 229)
                    .opacity(0.7)
                    .offset(x: -200, y: -280)
            }
            .ignoresSafeArea()
        )
    }

    // MARK: - Header

    private var headerView: some View {
        HStack {
            Button(action: {
                onBack?()
            }) {
                BackArrowShape()
                    .fill(Color.white)
                    .frame(width: 13, height: 11.25)
            }
            .frame(width: 40, height: 40)
            .modifier(LiquidGlassCircleModifier(
                fallbackColor: Color.white.opacity(0.03),
                shadowColor: .black.opacity(0.1),
                shadowRadius: 5.5
            ))

            Spacer()

            Text("Transactions")
                .font(.system(size: 18, weight: .semibold))
                .foregroundColor(.white)
                .tracking(18 * 0.0167)

            Spacer()

            // Spacer to balance the back button
            Color.clear
                .frame(width: 40, height: 40)
        }
    }

    // MARK: - Search Bar

    private var searchBar: some View {
        HStack(spacing: 8) {
            SearchIconShape()
                .fill(AppTheme.secondaryText)
                .frame(width: 18, height: 18)

            ZStack(alignment: .leading) {
                if searchText.isEmpty {
                    Text("Search")
                        .font(.system(size: 14, weight: .medium))
                        .foregroundColor(.white.opacity(0.6))
                }
                TextField("", text: $searchText)
                    .font(.system(size: 14, weight: .medium))
                    .foregroundColor(.white)
            }
                .focused($isSearchFocused)
                .submitLabel(.search)
                .autocorrectionDisabled()
                .textInputAutocapitalization(.never)

            if !searchText.isEmpty {
                Button(action: { searchText = "" }) {
                    Image(systemName: "xmark.circle.fill")
                        .font(.system(size: 14))
                        .foregroundColor(.white.opacity(0.5))
                }
            }
        }
        .padding(.horizontal, 24)
        .frame(height: 40)
        .modifier(LiquidGlassCapsuleModifier(
            fallbackColor: Color.white.opacity(0.03),
            shadowColor: .black.opacity(0.1),
            shadowRadius: 5.5
        ))
    }

    // MARK: - Filter Pills

    private var filterPills: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(TransactionFilter.allCases, id: \.self) { filter in
                    filterPill(filter)
                }
            }
            .padding(.horizontal, 24)
        }
    }

    private func filterPill(_ filter: TransactionFilter) -> some View {
        let isActive = activeFilter == filter

        return Button(action: {
            withAnimation(.spring(response: 0.25, dampingFraction: 0.8)) {
                activeFilter = filter
            }
        }) {
            Text(filter.rawValue)
                .font(.system(size: 13, weight: .medium))
                .foregroundColor(isActive ? .white : AppTheme.secondaryText)
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
                .background(
                    Group {
                        if isActive {
                            purpleCyanGradient
                        } else {
                            Color.white.opacity(0.05)
                        }
                    }
                )
                .clipShape(Capsule())
        }
        .buttonStyle(ScaleButtonStyle())
    }

    // MARK: - Empty State

    private var emptyStateView: some View {
        VStack(spacing: 12) {
            Image(systemName: "clock")
                .font(.system(size: 40))
                .foregroundColor(.white.opacity(0.2))

            TitleGradientText(
                text: "No transactions yet",
                font: .system(size: 16, weight: .medium)
            )
        }
    }

    // MARK: - Date Group Section

    private func dateGroupSection(label: String, transactions: [NativeTransactionItem]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(label)
                .font(.system(size: 12, weight: .medium))
                .foregroundColor(Color(hex: "#E1E1E1"))

            VStack(spacing: 8) {
                ForEach(transactions) { tx in
                    Button(action: {
                        onTransactionTap?(tx.id)
                    }) {
                        transactionRow(tx)
                    }
                    .buttonStyle(ScaleButtonStyle())
                    .padding(12)
                    .background(Color.white.opacity(0.05))
                    .clipShape(RoundedRectangle(cornerRadius: 12))
                }
            }
        }
    }

    // MARK: - Transaction Row

    private func transactionRow(_ tx: NativeTransactionItem) -> some View {
        HStack(spacing: 12) {
            // Direction icon
            transactionIcon(tx)

            // Label + datetime
            VStack(alignment: .leading, spacing: 4) {
                Text(tx.label)
                    .font(.system(size: 15, weight: .medium))
                    .foregroundColor(.white)
                    .lineLimit(1)

                Text(formatDateTime(tx.timestamp))
                    .font(.system(size: 12))
                    .foregroundColor(AppTheme.secondaryText)
            }

            Spacer()

            // Amount + status
            VStack(alignment: .trailing, spacing: 4) {
                Text(formatAmount(tx))
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundColor(amountColor(tx))

                Text(statusLabel(tx))
                    .font(.system(size: 11, weight: .medium))
                    .foregroundColor(statusColor(tx))
            }
        }
        .padding(.vertical, 10)
        .contentShape(Rectangle())
    }

    // MARK: - Helpers

    private func transactionIcon(_ tx: NativeTransactionItem) -> some View {
        let iconName: String
        switch tx.type {
        case "sent": iconName = "arrow.up"
        case "received": iconName = "arrow.down"
        case "faucet": iconName = "plus"
        case "deposit": iconName = "arrow.down.to.line"
        case "withdrawal": iconName = "arrow.up.to.line"
        default: iconName = "questionmark"
        }

        return Image(systemName: iconName)
            .font(.system(size: 14, weight: .semibold))
            .foregroundColor(.white.opacity(0.7))
            .frame(width: 36, height: 36)
            .modifier(LiquidGlassCircleModifier(
                fallbackColor: Color.white.opacity(0.12),
                isProminent: true,
                shadowColor: .black.opacity(0.1),
                shadowRadius: 5.5
            ))
    }

    private func formatDateTime(_ timestamp: Double) -> String {
        let date = Date(timeIntervalSince1970: timestamp / 1000)
        let formatter = DateFormatter()
        formatter.dateFormat = "dd MMM, HH:mm"
        return formatter.string(from: date)
    }

    private func formatAmount(_ tx: NativeTransactionItem) -> String {
        let fiat = tx.amount * tx.price
        let sign = (tx.type == "sent") ? "-" : "+"
        return "\(sign)$\(String(format: "%.2f", fiat))"
    }

    private func amountColor(_ tx: NativeTransactionItem) -> Color {
        if tx.type == "sent" { return .white }
        return Color(hex: "#33c677")
    }

    private func statusLabel(_ tx: NativeTransactionItem) -> String {
        switch tx.status {
        case "pending": return "Pending"
        case "failed": return "Failed"
        default:
            switch tx.type {
            case "sent": return "Sent"
            case "received": return "Received"
            case "faucet": return "Faucet"
            case "deposit": return "Deposit"
            case "withdrawal": return "Withdrawal"
            default: return ""
            }
        }
    }

    private func statusColor(_ tx: NativeTransactionItem) -> Color {
        switch tx.status {
        case "pending": return Color(hex: "#F59E0B")
        case "failed": return .red
        default: return Color(hex: "#33c677")
        }
    }
}
