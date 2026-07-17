import SwiftUI

/// Reusable contact row used in the Receive/New-Payment recents, the Contacts
/// list, and the Add-Contact sheet. Revised Figma (7406-7619, 7446-*): a
/// per-contact colored gradient avatar with the contact's initial, the bold
/// `@handle`, a muted "zk.money" subtitle, and a trailing chevron.
struct ContactRowView: View {
    /// The contact's handle in any form — "@cyphergirl.zk.money", "@cyphergirl",
    /// or "cyphergirl" for L2; the truncated address for L1. Rendered as the bold
    /// "@cyphergirl" line for L2, or the address subtitle for L1.
    let tag: String
    /// Saved display label. For an L1 wallet contact this is the user's wallet
    /// name and becomes the bold title (the address drops to the subtitle);
    /// ignored for L2 rows.
    var name: String? = nil
    /// Whether this row is an L1 (ethereum-l1) wallet contact — switches the row
    /// to label-over-address layout instead of @handle / "zk.money".
    var isL1: Bool = false
    /// Optional explicit avatar gradient; defaults to the deterministic per-tag
    /// pair so the row avatar matches the same contact's chat-header avatar.
    var avatarColors: [Color]? = nil

    private var atHandle: String { tag.asAtHandle }
    /// L1 wallets show the saved label as the title (address moves to the
    /// subtitle); an unlabelled / unknown L1 wallet and all L2 rows keep the
    /// `@handle` title.
    private var hasL1Label: Bool {
        guard isL1, let n = name else { return false }
        return isUserWalletLabel(n)
    }
    private var titleText: String {
        if hasL1Label { return name! }
        // Unknown L1 wallet → the truncated address itself (not the mangled
        // `@0x…` form `asAtHandle` would produce). L2 → the `@handle`.
        return isL1 ? tag : atHandle
    }
    private var subtitleText: String {
        if !isL1 { return "zk.money" }
        return hasL1Label ? tag : "Ethereum wallet"
    }
    private var initialSource: String {
        if hasL1Label { return name! }
        return isL1 ? tag : String(atHandle.dropFirst())
    }
    private var colors: [Color] { avatarColors ?? AvatarPalette.colors(forKey: tag.contactColorKey) }

    var body: some View {
        HStack(spacing: 12) {
            GradientInitialAvatar(name: initialSource, colors: colors, size: 44)

            VStack(alignment: .leading, spacing: 2) {
                TitleGradientText(
                    text: titleText,
                    font: .system(size: 16, weight: .medium)
                )

                Text(subtitleText)
                    .font(.appCaption)
                    .foregroundColor(AppTheme.secondaryText)
            }

            Spacer()

            ChevronRightIconShape()
                .fill(Color.white.opacity(0.5))
                .frame(width: 7, height: 12)
        }
        .padding(.vertical, 4)
        .contentShape(Rectangle())
    }
}

// MARK: - Preview

#Preview("Tag variants") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        VStack(spacing: 12) {
            ContactRowView(tag: "@cyphergirl.zk.money")
            ContactRowView(tag: "@theo.zk.money")
            ContactRowView(tag: "niall")
        }
        .padding(20)
    }
}
