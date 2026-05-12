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

    var body: some View {
        if !viewModel.visible { return AnyView(EmptyView()) }
        return AnyView(body_)
    }

    private var body_: some View {
        ZStack {
            ProfileBackgroundView().ignoresSafeArea()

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

                    Color.clear.frame(height: 100)
                }
                .padding(.horizontal, 24)
            }
        }
    }

    // MARK: - Section cards

    private var sectionsCard: some View {
        GlassRowCard {
            SettingsRow(icon: "person.fill", label: "Account & Privacy", onTap: { onAccountPrivacyTap?() }) {
                RowChevron()
            }
            SettingsRow(icon: "lock.fill", label: "Security", onTap: { onSecurityPrivacyTap?() }) {
                if viewModel.securityHasIssues { SeverityDots() } else { RowChevron() }
            }
            SettingsRow(icon: "bell.fill", label: "Notifications") {
                Toggle("", isOn: Binding(
                    get: { viewModel.notificationsEnabled },
                    set: { newValue in onNotificationsToggle?(newValue) }
                ))
                .labelsHidden()
                .tint(Color(hex: "#2E6DFE"))
            }
        }
    }

    private var socialLinksCard: some View {
        GlassRowCard {
            SettingsRow(icon: "xmark", label: "Follow us on X", onTap: { onOpenExternalUrl?("twitter") }) {
                ExternalLinkIcon()
            }
            SettingsRow(icon: "apple.logo", label: "Rate us on App Store", onTap: { onOpenExternalUrl?("app-store") }) {
                ExternalLinkIcon()
            }
        }
    }

    private var supportCard: some View {
        GlassRowCard {
            SettingsRow(icon: "message.fill", label: "Support", onTap: { onOpenExternalUrl?("support") }) {
                RowChevron()
            }
            SettingsRow(icon: "ant.fill", label: "Report a bug", onTap: { onOpenExternalUrl?("report-bug") }) {
                RowChevron()
            }
            SettingsRow(icon: "diamond.fill", label: "Suggest a feature", onTap: { onOpenExternalUrl?("suggest-feature") }) {
                RowChevron()
            }
            SettingsRow(icon: "info.circle.fill", label: "About us", onTap: { onOpenExternalUrl?("about") }) {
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
        onOpenExternalUrl: { kind in print("open_\(kind)") }
    )
}
