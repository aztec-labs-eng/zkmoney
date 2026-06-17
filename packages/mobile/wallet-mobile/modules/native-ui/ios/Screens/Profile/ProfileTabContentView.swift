import SwiftUI

class ProfileTabViewModel: ObservableObject {
    @Published var visible: Bool = false
    @Published var tag: String? = nil
    @Published var referralEnabled: Bool = false
    @Published var referralAmountLabel: String = ""
    @Published var referralPerInviteLabel: String = ""
    @Published var notificationsEnabled: Bool = false
    @Published var appVersion: String = ""
    @Published var securityHasIssues: Bool = false
}

struct ProfileTabContentView: View {
    @ObservedObject var viewModel: ProfileTabViewModel

    /// Pops the Profile screen. Profile is a stack screen pushed over the tabs
    /// (reached from the Home avatar), so the nav bar shows a back chevron.
    var onBack: (() -> Void)?
    var onShowTagQR: (() -> Void)?
    var onReferralTap: (() -> Void)?
    var onAccountPrivacyTap: (() -> Void)?
    var onSecurityPrivacyTap: (() -> Void)?
    /// Tap on the "Secret key" backup-methods row.
    var onSecretKeyTap: (() -> Void)?
    /// Called with the new intended toggle value.
    var onNotificationsToggle: ((Bool) -> Void)?
    /// Called with the external-URL kind: "twitter" | "app-store" | "support" | "report-bug" | "suggest-feature" | "about".
    var onOpenExternalUrl: ((String) -> Void)?
    /// Wipes all local data and reloads the app (confirmation prompt lives on
    /// the React side in `resetApp`).
    var onResetTap: (() -> Void)?

    var body: some View {
        if !viewModel.visible { return AnyView(EmptyView()) }
        return AnyView(body_)
    }

    private var body_: some View {
        ZStack {
            AuroraBackground()

            ScrollView(.vertical, showsIndicators: false) {
                VStack(spacing: 32) {
                    VStack(spacing: 16) {
                        ScreenNavBar(title: "Profile", onLeading: onBack)
                            .padding(.top, 8)

                        profileHeader
                    }

                    //backupMethodsCard
                    socialLinksCard
                    supportCard

                    Color.clear.frame(height: 100)
                }
                .padding(.horizontal, 24)
            }
        }
    }

    // MARK: - Header

    /// Centered avatar + tag + QR-scan button, matching the Figma profile
    /// redesign (node 2782-21174). Replaces the older horizontal
    /// `AvatarHeaderView` layout for this screen.
    private var profileHeader: some View {
        VStack(spacing: 16) {
            VStack(spacing: 8) {
                avatarRing
                tagBlock
            }

            if let tag = viewModel.tag, !tag.isEmpty {
                qrScanButton
            }
        }
        .frame(maxWidth: .infinity)
    }

    /// 120pt avatar with the faint white "story" ring from Figma.
    private var avatarRing: some View {
        ZStack {
            Circle()
                .strokeBorder(Color.white.opacity(0.1), lineWidth: 4.6)
                .frame(width: 120, height: 120)

            Circle()
                .fill(LinearGradient(
                    colors: [Color(hex: "#7B3FFF"), AppTheme.cyanAccent],
                    startPoint: .topLeading,
                    endPoint: .bottomTrailing
                ))
                .frame(width: 110, height: 110)
                .overlay(
                    Image(systemName: "person.fill")
                        .font(.system(size: 46, weight: .medium))
                        .foregroundColor(.white.opacity(0.9))
                )
                .clipShape(Circle())
        }
        .accessibilityLabel("Profile avatar")
    }

    @ViewBuilder
    private var tagBlock: some View {
        if let tag = viewModel.tag, !tag.isEmpty {
            VStack(spacing: 0) {
                Text("@\(tag)")
                    .font(.system(size: 28, weight: .semibold))
                    .foregroundStyle(LinearGradient(
                        colors: [Color.white, Color(hex: "#DEDEDE")],
                        startPoint: .leading,
                        endPoint: .trailing
                    ))
                Text(".zk.money")
                    .font(.system(size: 16, weight: .medium))
                    .foregroundColor(AppTheme.secondaryText)
            }
            .accessibilityElement(children: .combine)
        } else {
            Button(action: { onShowTagQR?() }) {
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
            .disabled(onShowTagQR == nil)
        }
    }

    /// Glass square hosting the QR-code glyph, shown below the tag.
    private var qrScanButton: some View {
        Button(action: { onShowTagQR?() }) {
            Image(systemName: "qrcode")
                .font(.system(size: 32, weight: .medium))
                .foregroundColor(.white)
                .frame(width: 70, height: 70)
                .background(Color.white.opacity(0.03))
                .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
                .shadow(color: .black.opacity(0.05), radius: 11, x: 0, y: 0)
        }
        .buttonStyle(ScaleButtonStyle())
        .accessibilityLabel("Show payment QR")
    }

    // MARK: - Section cards

    /// "Backup methods" → the single "Secret key" row. A red warning badge
    /// appears when the account still needs attention (no backup yet).
    private var backupMethodsCard: some View {
        TitledGlassRowCard(title: "Backup methods") {
            SettingsRow(
                customIcon: AnyView(IconCircleChrome {
                    UploadCloudFillIconShape().fill(Color.white).frame(width: 24, height: 24)
                }),
                label: "Secret key",
                onTap: { onSecretKeyTap?() }
            ) {
                HStack(spacing: 12) {
                    if viewModel.securityHasIssues { WarningDot() }
                    RowChevron()
                }
            }
        }
    }

    private var socialLinksCard: some View {
        TitledGlassRowCard(title: "Socials") {
            SettingsRow(
                customIcon: AnyView(IconCircleChrome {
                    XLogoIconShape().fill(Color.white).frame(width: 20, height: 20)
                }),
                label: "Follow us on X",
                onTap: { onOpenExternalUrl?("twitter") }
            ) { ExternalLinkIcon() }

            SettingsRow(
                customIcon: AnyView(IconCircleChrome {
                    Image(systemName: "apple.logo")
                        .font(.system(size: 20, weight: .medium))
                        .foregroundColor(.white)
                }),
                label: "Rate us on App Store",
                onTap: { onOpenExternalUrl?("app-store") }
            ) { ExternalLinkIcon() }
        }
    }

    private var supportCard: some View {
        GlassRowCard {
            SettingsRow(
                customIcon: AnyView(IconCircleChrome {
                    SolidChatBubbleIconShape().fill(Color.white).frame(width: 20, height: 19)
                }),
                label: "Support",
                onTap: { onOpenExternalUrl?("support") }
            ) { ExternalLinkIcon() }

            SettingsRow(
                customIcon: AnyView(IconCircleChrome {
                    BugFillIconShape().fill(Color.white).frame(width: 20, height: 20)
                }),
                label: "Report a bug",
                onTap: { onOpenExternalUrl?("report-bug") }
            ) { ExternalLinkIcon() }

            SettingsRow(
                customIcon: AnyView(IconCircleChrome {
                    VipDiamondFillIconShape().fill(Color.white).frame(width: 20, height: 20)
                }),
                label: "Suggest a feature",
                onTap: { onOpenExternalUrl?("suggest-feature") }
            ) { ExternalLinkIcon() }

            SettingsRow(
                customIcon: AnyView(IconCircleChrome {
                    MiniInfoCircleIconShape().fill(Color.white).frame(width: 20, height: 20)
                }),
                label: "About us",
                onTap: { onOpenExternalUrl?("about") }
            ) {
                HStack(spacing: 12) {
                    if !viewModel.appVersion.isEmpty {
                        Text("V \(viewModel.appVersion)")
                            .font(.appBodySmall)
                            .foregroundColor(AppTheme.secondaryText)
                    }
                    ExternalLinkIcon()
                }
            }
        }
    }
}

// MARK: - Preview

#Preview {
    let vm = ProfileTabViewModel()
    vm.visible = true
    vm.tag = "honktheg00se"
    vm.notificationsEnabled = true
    vm.appVersion = "1.0.0"
    vm.securityHasIssues = true
    return ProfileTabContentView(
        viewModel: vm,
        onShowTagQR: { print("show_tag_qr") },
        onReferralTap: { print("referral") },
        onAccountPrivacyTap: { print("account_privacy") },
        onSecurityPrivacyTap: { print("security_privacy") },
        onSecretKeyTap: { print("secret_key") },
        onNotificationsToggle: { v in print("notifications_\(v)") },
        onOpenExternalUrl: { kind in print("open_\(kind)") },
        onResetTap: { print("reset") }
    )
}
