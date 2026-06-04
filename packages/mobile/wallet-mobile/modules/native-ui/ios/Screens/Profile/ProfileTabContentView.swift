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

    var onShowTagQR: (() -> Void)?
    var onReferralTap: (() -> Void)?
    var onAccountPrivacyTap: (() -> Void)?
    var onSecurityPrivacyTap: (() -> Void)?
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
                        ScreenNavBar(title: "Profile", onLeading: nil)
                            .padding(.top, 8)

                        AvatarHeaderView(
                            tag: viewModel.tag,
                            showNameAndTag: true,
                            showEditButton: false,
                            onTagAction: { onShowTagQR?() }
                        )
                    }

                    if viewModel.referralEnabled {
                        ReferralCardView(
                            amountLabel: viewModel.referralAmountLabel,
                            perInviteLabel: viewModel.referralPerInviteLabel,
                            onTap: { onReferralTap?() }
                        )
                    }

                    sectionsCard
                    socialLinksCard
                    supportCard
                    resetCard

                    Color.clear.frame(height: 100)
                }
                .padding(.horizontal, 24)
            }
        }
    }

    // MARK: - Section cards

    private var sectionsCard: some View {
        GlassRowCard {
            SettingsRow(
                customIcon: AnyView(IconCircleChrome {
                    SolidUserIconShape().fill(Color.white).frame(width: 17, height: 21)
                }),
                label: "Account & Privacy",
                onTap: { onAccountPrivacyTap?() }
            ) { RowChevron() }

            SettingsRow(
                customIcon: AnyView(IconCircleChrome {
                    MiniLockClosedIconShape().fill(Color.white).frame(width: 17, height: 22)
                }),
                label: "Security",
                onTap: { onSecurityPrivacyTap?() }
            ) {
                if viewModel.securityHasIssues { SeverityDots() } else { RowChevron() }
            }

            SettingsRow(
                customIcon: AnyView(IconCircleChrome {
                    SolidBellIconShape().fill(Color.white).frame(width: 18, height: 20)
                }),
                label: "Notifications"
            ) {
                GradientToggle(isOn: Binding(
                    get: { viewModel.notificationsEnabled },
                    set: { newValue in onNotificationsToggle?(newValue) }
                ))
            }
        }
    }

    private var socialLinksCard: some View {
        GlassRowCard {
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
            ) { RowChevron() }

            SettingsRow(
                customIcon: AnyView(IconCircleChrome {
                    BugFillIconShape().fill(Color.white).frame(width: 20, height: 20)
                }),
                label: "Report a bug",
                onTap: { onOpenExternalUrl?("report-bug") }
            ) { RowChevron() }

            SettingsRow(
                customIcon: AnyView(IconCircleChrome {
                    VipDiamondFillIconShape().fill(Color.white).frame(width: 20, height: 20)
                }),
                label: "Suggest a feature",
                onTap: { onOpenExternalUrl?("suggest-feature") }
            ) { RowChevron() }

            SettingsRow(
                customIcon: AnyView(IconCircleChrome {
                    MiniInfoCircleIconShape().fill(Color.white).frame(width: 20, height: 20)
                }),
                label: "About us",
                onTap: { onOpenExternalUrl?("about") }
            ) {
                HStack(spacing: 8) {
                    if !viewModel.appVersion.isEmpty {
                        Text("V \(viewModel.appVersion)")
                            .font(.appBodySmall)
                            .foregroundColor(.white.opacity(0.5))
                    }
                    RowChevron()
                }
            }
        }
    }

    /// Destructive "Reset app" action. Moved here from the Home screen — the
    /// red icon signals the destructiveness; the confirmation prompt lives on
    /// the React side (`resetApp`).
    private var resetCard: some View {
        GlassRowCard {
            SettingsRow(
                customIcon: AnyView(IconCircleChrome {
                    Image(systemName: "arrow.counterclockwise")
                        .font(.system(size: 18, weight: .semibold))
                        .foregroundColor(Color(hex: "#E6657E"))
                }),
                label: "Reset app",
                onTap: { onResetTap?() }
            ) { RowChevron() }
        }
    }
}

// MARK: - Preview

#Preview {
    let vm = ProfileTabViewModel()
    vm.visible = true
    vm.tag = "honktheg00se"
    vm.referralEnabled = true
    vm.referralAmountLabel = "$120"
    vm.referralPerInviteLabel = "$10 per invite"
    vm.notificationsEnabled = true
    vm.appVersion = "1.0.0"
    vm.securityHasIssues = false
    return ProfileTabContentView(
        viewModel: vm,
        onShowTagQR: { print("show_tag_qr") },
        onReferralTap: { print("referral") },
        onAccountPrivacyTap: { print("account_privacy") },
        onSecurityPrivacyTap: { print("security_privacy") },
        onNotificationsToggle: { v in print("notifications_\(v)") },
        onOpenExternalUrl: { kind in print("open_\(kind)") },
        onResetTap: { print("reset") }
    )
}
