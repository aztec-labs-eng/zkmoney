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
                        ForEach(transactions) { tx in
                            row(for: tx)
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
        Text("No pending bridge transactions")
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
                    .font(.system(size: 16, weight: activeTab == index ? .semibold : .regular))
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
                Image("home-empty-coins", bundle: NativeUIBundle.bundle)
                    .resizable()
                    .aspectRatio(contentMode: .fit)
                    .frame(width: 64, height: 47)

                VStack(spacing: 4) {
                    Text(emptyTitle)
                        .font(.system(size: 16))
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
