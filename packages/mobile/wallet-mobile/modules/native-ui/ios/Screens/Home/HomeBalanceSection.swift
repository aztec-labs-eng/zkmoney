import SwiftUI

/// Width-stable placeholder shown in `HomeBalanceSection` during the
/// cold-start window. The exact characters are unimportant — the blur
/// renders them illegible — but a digit-heavy mask gives the blur
/// enough area to read as "a number is loading here" rather than a
/// flat smudge.
private let kHomeBalanceColdStartPlaceholder = "$0,000.00"

struct HomeBalanceSection: View {
    let label: String
    let amount: String
    var isHidden: Bool = false
    /// While true, the amount text shimmers in place to indicate the
    /// underlying balance is being fetched. Replaces the previous
    /// top-of-screen ProgressView so the loading hint sits where the
    /// user is already looking.
    var isLoading: Bool = false
    /// True during the cold-start window — i.e. before the first
    /// balance fetch has settled. Swaps the amount text for a blurred
    /// fixed-size placeholder so the user doesn't see a misleading
    /// "$0.00" while we still don't know the real number. Cleared once
    /// the first fetch resolves (success OR failure) so the actual
    /// value (real balance or fallback "$0.00") takes over.
    var isInitialLoad: Bool = false
    var onToggleVisibility: (() -> Void)?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Text(label)
                    .font(.appCardTitleMedium)
                    .foregroundColor(AppTheme.secondaryText)

                visibilityIcon
            }

            // Both texts are always laid out so the slot keeps the same size when
            // toggling hidden ↔ visible — only opacity changes.
            ZStack(alignment: .leading) {
                amountText
                    .opacity(isHidden ? 0 : 1)
                    .shimmering(active: !isHidden && isLoading)
                    .accessibilityHidden(isHidden || isInitialLoad)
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

    /// Balance visibility toggle glyph — the Remix `eye-fill` icon. When the
    /// balance is hidden, a diagonal slash is cut through the eye (via a
    /// `destinationOut` gap so it reads cleanly over any background) and drawn
    /// on top, matching Remix `eye-off`.
    private var visibilityIcon: some View {
        ZStack {
            EyeFillIconShape()
                .fill(AppTheme.secondaryText)

            if isHidden {
                EyeSlashLineShape()
                    .stroke(Color.black, style: StrokeStyle(lineWidth: 3.6, lineCap: .round))
                    .blendMode(.destinationOut)
                EyeSlashLineShape()
                    .stroke(AppTheme.secondaryText, style: StrokeStyle(lineWidth: 1.7, lineCap: .round))
            }
        }
        .compositingGroup()
        .frame(width: 18, height: 18)
    }

    /// Either the real amount text or — during cold start — a blurred
    /// fixed-size placeholder so we don't flash a misleading "$0.00"
    /// while the first balance fetch is still in flight.
    @ViewBuilder
    private var amountText: some View {
        if isInitialLoad {
            Text(kHomeBalanceColdStartPlaceholder)
                .font(.appHero)
                .foregroundColor(.white)
                .blur(radius: 8)
        } else {
            Text(amount)
                .font(.appHero)
                .foregroundColor(.white)
        }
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

#Preview("Cold start (blurred + shimmering)") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        HomeBalanceSection(
            label: "Available Balance",
            amount: "$0.00",
            isHidden: false,
            isLoading: true,
            isInitialLoad: true,
            onToggleVisibility: { print("toggle_visibility") }
        )
        .padding(20)
    }
}
