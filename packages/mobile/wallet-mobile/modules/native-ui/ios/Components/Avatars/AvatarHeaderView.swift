import SwiftUI

/// Shared header showing the user's profile avatar with optional name/tag content
/// and an optional edit-avatar button overlay.
///
/// Used by:
///   - Profile tab — `showNameAndTag: true`, `showEditButton: false`
///   - Account & Privacy — `showEditButton: true`, name/tag toggle controlled by caller
///
/// The avatar (100x100 gradient circle with white border + person icon) and the
/// row's horizontal padding are constant. Variable bits are exposed as props.
struct AvatarHeaderView: View {
    /// `nil` or empty string indicates the user has not claimed a tag yet.
    let tag: String?
    /// When true, renders the "Private Money" title + verified badge + tag pill
    /// (or "Claim your @tag" CTA when `tag` is nil/empty).
    let showNameAndTag: Bool
    /// When true, overlays a small camera-icon button on the bottom-trailing of
    /// the avatar.
    let showEditButton: Bool
    /// Called when the QR button is tapped (claimed state) or the "Claim @tag"
    /// CTA is tapped (unclaimed state). When `showNameAndTag` is false this is
    /// ignored.
    var onTagAction: (() -> Void)?
    /// Called when the edit-avatar overlay button is tapped. When
    /// `showEditButton` is false this is ignored.
    var onEditAvatarTap: (() -> Void)?

    var body: some View {
        HStack(spacing: 16) {
            avatarStack

            if showNameAndTag {
                nameAndTagStack
            }

            Spacer(minLength: 0)
        }
    }

    // MARK: - Avatar

    private var avatarStack: some View {
        ZStack(alignment: .bottomTrailing) {
            Circle()
                .strokeBorder(Color.white, lineWidth: 2)
                .background(
                    Circle().fill(LinearGradient(
                        colors: [Color(hex: "#7B3FFF"), AppTheme.cyanAccent],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    ))
                )
                .frame(width: 100, height: 100)
                .overlay(
                    Image(systemName: "person.fill")
                        .font(.system(size: 42, weight: .medium))
                        .foregroundColor(.white.opacity(0.9))
                )
                .clipShape(Circle())
                .accessibilityLabel("Profile avatar")

            if showEditButton {
                editAvatarButton
            }
        }
    }

    private var editAvatarButton: some View {
        Button(action: { onEditAvatarTap?() }) {
            Circle()
                .fill(Color.white)
                .frame(width: 32, height: 32)
                .overlay(
                    Image(systemName: "photo")
                        .font(.appBodySemibold)
                        .foregroundColor(AppTheme.background)
                )
                .shadow(color: Color.black.opacity(0.05), radius: 8, x: 0, y: 0)
        }
        .buttonStyle(ScaleButtonStyle())
        .accessibilityLabel("Edit avatar")
        .offset(x: 4, y: 4)
    }

    // MARK: - Name + tag

    @ViewBuilder
    private var nameAndTagStack: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let tag = tag, !tag.isEmpty {
                claimedNameStack(tag: tag)
            } else {
                claimTagButton
            }
        }
    }

    private func claimedNameStack(tag: String) -> some View {
        Group {
            HStack(spacing: 4) {
                Text("Private Money")
                    .font(.system(size: 26, weight: .semibold))
                    .foregroundColor(.white)
                Image(systemName: "checkmark.seal.fill")
                    .font(.appTitleSmall)
                    .foregroundColor(AppTheme.accentGold)
            }

            HStack(spacing: 4) {
                Text("@\(tag)")
                    .font(.appCardTitleMedium)
                    .foregroundColor(.white)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(Color.white.opacity(0.1))
                    .clipShape(RoundedRectangle(cornerRadius: 4))

                if onTagAction != nil {
                    Button(action: { onTagAction?() }) {
                        Image(systemName: "qrcode")
                            .font(.appCardTitleMedium)
                            .foregroundColor(.white)
                            .padding(6)
                            .background(Color.white.opacity(0.1))
                            .clipShape(RoundedRectangle(cornerRadius: 5))
                    }
                    .buttonStyle(ScaleButtonStyle())
                    .accessibilityLabel("Show payment QR")
                }
            }
        }
    }

    private var claimTagButton: some View {
        Button(action: { onTagAction?() }) {
            Text("Claim your @tag")
                .font(.appCardTitle)
                .foregroundColor(.white)
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
                .background(AppTheme.purpleCyanGradient)
                .clipShape(Capsule())
        }
        .buttonStyle(ScaleButtonStyle())
        .accessibilityLabel("You don't have a tag yet. Double tap to claim one.")
        .disabled(onTagAction == nil)
    }
}

// MARK: - Preview

#Preview("Claimed") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        AvatarHeaderView(
            tag: "honktheg00se",
            showNameAndTag: true,
            showEditButton: false,
            onTagAction: { print("tag_action") },
            onEditAvatarTap: { print("edit_avatar") }
        )
        .padding(20)
    }
}

#Preview("Unclaimed + Edit") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        AvatarHeaderView(
            tag: nil,
            showNameAndTag: true,
            showEditButton: true,
            onTagAction: { print("claim_tag") },
            onEditAvatarTap: { print("edit_avatar") }
        )
        .padding(20)
    }
}

#Preview("Avatar Only") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        AvatarHeaderView(
            tag: "honktheg00se",
            showNameAndTag: false,
            showEditButton: false
        )
        .padding(20)
    }
}
