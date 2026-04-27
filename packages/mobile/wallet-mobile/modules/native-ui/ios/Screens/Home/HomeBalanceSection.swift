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
                    .font(.system(size: 16, weight: .medium))
                    .foregroundColor(AppTheme.secondaryText)

                Image(systemName: isHidden ? "eye.slash.fill" : "eye.fill")
                    .font(.system(size: 14))
                    .foregroundColor(AppTheme.secondaryText)
            }

            Text(isHidden ? "****" : amount)
                .font(.system(size: 50, weight: .semibold))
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
