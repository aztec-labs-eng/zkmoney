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
                    .frame(width: 24, height: 18, alignment: .center)
            }

            // Both texts are always laid out so the slot keeps the same size when
            // toggling hidden ↔ visible — only opacity changes.
            ZStack(alignment: .leading) {
                Text(amount)
                    .font(.appHero)
                    .foregroundColor(.white)
                    .opacity(isHidden ? 0 : 1)
                    .accessibilityHidden(isHidden)
                Text("****")
                    .font(.appHero)
                    .foregroundColor(.white)
                    .opacity(isHidden ? 1 : 0)
                    .accessibilityHidden(!isHidden)
            }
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
