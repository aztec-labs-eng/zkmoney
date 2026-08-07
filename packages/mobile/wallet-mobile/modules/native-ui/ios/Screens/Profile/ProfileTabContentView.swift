import SwiftUI

class ProfileTabViewModel: ObservableObject {
    @Published var visible: Bool = false
    @Published var tag: String? = nil
    /// Tag registration progress: "none" | "pending" | "escalated" | "failed".
    @Published var registrationState: String = "none"
    @Published var referralEnabled: Bool = false
    @Published var referralAmountLabel: String = ""
    @Published var referralPerInviteLabel: String = ""
    @Published var notificationsEnabled: Bool = false
    @Published var devModeEnabled: Bool = false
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
    /// Called with the new intended toggle value.
    var onDevModeToggle: ((Bool) -> Void)?
    /// Called with the external-URL kind: "twitter" | "app-store" | "support" | "report-bug" | "suggest-feature" | "about".
    var onOpenExternalUrl: ((String) -> Void)?
    /// Replays the onboarding tutorial slides.
    var onShowOnboardingTap: (() -> Void)?
    /// Wipes all local data and reloads the app (confirmation prompt lives on
    /// the React side in `resetApp`).
    var onResetTap: (() -> Void)?
    /// Full reset: the `onResetTap` wipe plus the passkey identity map (user-tag
    /// map). The React side warns it can cost access to previously claimed tags.
    var onFullResetTap: (() -> Void)?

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
                        ScreenNavBar(
                            title: "Profile",
                            onLeading: onBack,
                            trailing: {
                                // Figma 7585-11951: the QR entry now lives in the
                                // nav bar (it moved out of the header). Hidden until
                                // the user has a tag to share.
                                if let tag = viewModel.tag, !tag.isEmpty {
                                    qrNavButton
                                }
                            }
                        )
                        .padding(.top, 8)

                        profileHeader
                    }

                    //backupMethodsCard
                    socialLinksCard
                    supportCard
                    preferencesCard
                    logOutButton
                    fullResetButton

                    Color.clear.frame(height: 100)
                }
                .padding(.horizontal, 24)
            }
        }
    }

    // MARK: - Header

    /// Centered avatar + tag, matching the Figma profile redesign
    /// (node 7585-11951). The QR entry moved to the nav-bar trailing slot.
    private var profileHeader: some View {
        VStack(spacing: 8) {
            avatarRing
            tagBlock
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
                    Group {
                        // Figma 7585-11951: gradient avatar shows the handle's
                        // initial; fall back to the person glyph pre-claim.
                        if let tag = viewModel.tag, let first = tag.first {
                            Text(String(first).uppercased())
                                .font(.scaledSen(46, weight: .semibold, relativeTo: .largeTitle))
                                .foregroundColor(.white)
                        } else {
                            Image(systemName: "person.fill")
                                .font(.system(size: 46, weight: .medium))
                                .foregroundColor(.white.opacity(0.9))
                        }
                    }
                )
                .clipShape(Circle())
        }
        .accessibilityLabel("Profile avatar")
    }

    private var registrationStatusLabel: String? {
        switch viewModel.registrationState {
        case "pending": return "Registering…"
        case "escalated": return "Still registering — this is taking longer than usual"
        case "failed": return "This tag wasn't available — claim a new one"
        default: return nil
        }
    }

    private var registrationStatusColor: Color {
        switch viewModel.registrationState {
        case "failed": return AppTheme.accentPink
        case "escalated": return Color.orange
        default: return AppTheme.secondaryText
        }
    }

    @ViewBuilder
    private var tagBlock: some View {
        if let tag = viewModel.tag, !tag.isEmpty {
            VStack(spacing: 0) {
                Text("@\(tag)")
                    .font(.scaledSen(28, weight: .semibold, relativeTo: .title))
                    .foregroundStyle(LinearGradient(
                        colors: [Color.white, Color(hex: "#DEDEDE")],
                        startPoint: .leading,
                        endPoint: .trailing
                    ))
                Text(".zk.money")
                    .font(.appCardTitleMedium)
                    .foregroundColor(AppTheme.secondaryText)
                if let status = registrationStatusLabel {
                    Text(status)
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundColor(registrationStatusColor)
                        .padding(.top, 6)
                }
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

    /// Nav-bar trailing QR button — 40pt purple→cyan gradient circle with the
    /// exact Figma `icon-qr-code-line` glyph (mirrors the Contacts header).
    private var qrNavButton: some View {
        Button(action: { onShowTagQR?() }) {
            Image("icon-qr-code-line", bundle: NativeUIBundle.bundle)
                .renderingMode(.template)
                .resizable()
                .scaledToFit()
                .foregroundColor(.white)
                .frame(width: 24, height: 24)
                .frame(width: 40, height: 40)
                .background(Circle().fill(AppTheme.purpleCyanGradient))
                .clipShape(Circle())
                .shadow(color: .black.opacity(0.1), radius: 5.5)
        }
        .buttonStyle(ScaleButtonStyle())
        .accessibilityLabel("Show payment QR")
        .accessibilityIdentifier("profile-my-qr")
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
        TitledGlassRowCard(title: "More options") {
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

            // Disabled for now; the onShowOnboardingTap plumbing through the
            // bridge and React stays live, so uncommenting re-enables it.
            // SettingsRow(
            //     customIcon: AnyView(IconCircleChrome {
            //         Image(systemName: "play.fill")
            //             .font(.system(size: 18, weight: .medium))
            //             .foregroundColor(.white)
            //     }),
            //     label: "Show onboarding again",
            //     onTap: { onShowOnboardingTap?() }
            // ) { RowChevron() }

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

    private var preferencesCard: some View {
        TitledGlassRowCard(title: "Preferences", horizontalPadding: 12, verticalPadding: 12) {
            SettingsRow(label: "Dev Mode", labelSize: 14) {
                GradientToggle(isOn: Binding(
                    get: { viewModel.devModeEnabled },
                    set: { newValue in onDevModeToggle?(newValue) }
                ))
            }
            .accessibilityElement(children: .combine)
            .accessibilityLabel("Dev Mode")
            .accessibilityValue(viewModel.devModeEnabled ? "On" : "Off")
        }
    }

    /// Destructive "Log out" affordance (Figma 7585-11951). Reuses the shared
    /// reset machinery — the wipe preserves the passkey, so the user can sign
    /// back in with it. The confirmation prompt lives on the React side.
    private var logOutButton: some View {
        Button(action: { onResetTap?() }) {
            Text("Log out")
                .font(.appCardTitle)
                .foregroundColor(AppTheme.accentPink)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 16)
                .background(AppTheme.pinkSurface)
                .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
        }
        .buttonStyle(ScaleButtonStyle())
        .accessibilityLabel("Log out")
        .accessibilityIdentifier("profile-log-out")
    }

    /// Subdued destructive text link below "Log out". Unlike log out, this also
    /// wipes the passkey identity map, so the React side warns it can cost
    /// access to previously claimed @tags / accounts.
    private var fullResetButton: some View {
        Button(action: { onFullResetTap?() }) {
            Text("Full reset")
                .font(.scaledInter(15, weight: .medium, relativeTo: .body))
                .foregroundColor(AppTheme.accentPink.opacity(0.7))
                .frame(maxWidth: .infinity)
                .padding(.vertical, 12)
        }
        .buttonStyle(ScaleButtonStyle())
        .accessibilityLabel("Full reset")
        .accessibilityIdentifier("profile-full-reset")
    }
}

// MARK: - Preview

#Preview("Security issues") {
    let vm = ProfileTabViewModel()
    vm.visible = true
    vm.tag = "honktheg00se"
    vm.notificationsEnabled = true
    vm.devModeEnabled = true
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
        onDevModeToggle: { v in print("devmode_\(v)") },
        onOpenExternalUrl: { kind in print("open_\(kind)") },
        onShowOnboardingTap: { print("show_onboarding") },
        onResetTap: { print("reset") },
        onFullResetTap: { print("full_reset") }
    )
}
