import SwiftUI

struct HomeBalanceSection: View {
    let label: String
    let amount: String
    var isHidden: Bool = false
    var onToggleVisibility: (() -> Void)?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Text(label)
                    .font(.appCardTitleMedium)
                    .foregroundColor(AppTheme.secondaryText)

                Image(systemName: isHidden ? "eye.slash.fill" : "eye.fill")
                    .font(.system(size: 18))
                    .foregroundColor(AppTheme.secondaryText)
            }

            Text(isHidden ? "****" : amount)
                .font(.appHero)
                .foregroundColor(.white)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
        .onTapGesture { onToggleVisibility?() }
        .accessibilityLabel("Balance")
        .accessibilityValue(isHidden ? "hidden" : amount)
        .accessibilityHint("Double-tap to show or hide balance")
        .accessibilityAddTraits(.isButton)
        .accessibilityIdentifier("home-balance")
    }
}

// MARK: - Preview

#Preview("Visible") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        HomeBalanceSection(
            label: "Available Balance",
            amount: "$1,234.56",
            isHidden: false,
            onToggleVisibility: { print("toggle_visibility") }
        )
        .padding(20)
    }
}

#Preview("Hidden") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        HomeBalanceSection(
            label: "Available Balance",
            amount: "$1,234.56",
            isHidden: true,
            onToggleVisibility: { print("toggle_visibility") }
        )
        .padding(20)
    }
}
