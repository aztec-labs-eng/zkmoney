import SwiftUI

class AccountPrivacyViewModel: ObservableObject {
    @Published var visible: Bool = false
    @Published var tag: String? = nil
    @Published var emailMasked: String? = nil
    @Published var zkPassportState: String = "unverified"
    @Published var xAccountState: String = "unlinked"
    @Published var xHandle: String? = nil
    @Published var discoverable: Bool = false
    @Published var usageMetricsEnabled: Bool = false
}

struct AccountPrivacyContentView: View {
    @ObservedObject var viewModel: AccountPrivacyViewModel

    var onBack: (() -> Void)?
    var onEditAvatar: (() -> Void)?
    var onEditTag: (() -> Void)?
    var onEditEmail: (() -> Void)?
    var onZkPassportTap: (() -> Void)?
    var onLinkXAccount: (() -> Void)?
    var onUnlinkXAccount: (() -> Void)?
    var onDiscoverabilityToggle: ((Bool) -> Void)?
    var onUsageMetricsToggle: ((Bool) -> Void)?
    var onResetMetricsIdTap: (() -> Void)?

    var body: some View {
        if !viewModel.visible { return AnyView(EmptyView()) }
        return AnyView(body_)
    }

    private var body_: some View {
        ZStack {
            AuroraBackground()

            ScrollView(.vertical, showsIndicators: false) {
                // Same pattern as Profile and Security screens:
                // `VStack(spacing: 32)` + `.padding(.horizontal, 24)`.
                VStack(spacing: 32) {
                    VStack(spacing: 16) {
                        ScreenNavBar(title: "Account & Privacy", onLeading: { onBack?() })
                            .padding(.top, 8)
                        AvatarHeaderView(
                            tag: viewModel.tag,
                            showNameAndTag: false,
                            showEditButton: true,
                            onEditAvatarTap: { onEditAvatar?() }
                        )
                    }
                    profileSection
                    privacySection
                    usageMetricsSection
                    socialsSection
                    preferencesSection
                    Color.clear.frame(height: 100)
                }
                .padding(.horizontal, 24)
            }
        }
    }

    // MARK: - Sections

    private var profileSection: some View {
        TitledGlassRowCard(title: "Profile", horizontalPadding: 16, verticalPadding: 12) {
            SettingsRow(
                label: "zk.money tag",
                labelSize: 14,
                // Always tappable: with a tag the handler explains that renames
                // are unavailable; without one it opens the re-enter/verify
                // recovery sheet (the tag-less state must not dead-end here).
                onTap: { onEditTag?() }
            ) {
                HStack(spacing: 8) {
                    if let tag = viewModel.tag {
                        Text("@\(tag)")
                            .font(.inter(14, weight: .medium))
                            .foregroundColor(AppTheme.secondaryText)
                    } else {
                        Text("Recover your tag")
                            .font(.inter(14, weight: .medium))
                            .foregroundColor(AppTheme.secondaryText)
                    }
                    PencilIcon()
                }
            }
            SettingsRow(
                label: "Email",
                labelSize: 14,
                onTap: { onEditEmail?() }
            ) {
                HStack(spacing: 8) {
                    if let email = viewModel.emailMasked, !email.isEmpty {
                        Text(email)
                            .font(.inter(14, weight: .medium))
                            .foregroundColor(AppTheme.secondaryText)
                    }
                    PencilIcon()
                }
            }
            SettingsRow(
                label: "ZKPassport Verification",
                labelSize: 14,
                onTap: { onZkPassportTap?() }
            ) {
                HStack(spacing: 4) {
                    if viewModel.zkPassportState == "verified" {
                        StatusPill(
                            label: "Verified",
                            icon: "checkmark.seal.fill",
                            iconColor: AppTheme.accentGold
                        )
                    } else {
                        StatusPill(label: "Unverified", labelColor: AppTheme.accentPink)
                        RowChevron()
                    }
                }
            }
        }
    }

    private var privacySection: some View {
        TitledGlassRowCard(title: "Privacy", horizontalPadding: 12, verticalPadding: 12) {
            SettingsRow(label: "Allow profile discoverability", labelSize: 14) {
                GradientToggle(isOn: Binding(
                    get: { viewModel.discoverable },
                    set: { newValue in onDiscoverabilityToggle?(newValue) }
                ))
            }
            .accessibilityElement(children: .combine)
            .accessibilityLabel("Profile discoverability")
            .accessibilityValue(viewModel.discoverable ? "On" : "Off")
        }
    }

    private var usageMetricsSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            TitledGlassRowCard(title: "Usage metrics", horizontalPadding: 12, verticalPadding: 12) {
                SettingsRow(label: "Share anonymous usage metrics", labelSize: 14) {
                    GradientToggle(isOn: Binding(
                        get: { viewModel.usageMetricsEnabled },
                        set: { newValue in onUsageMetricsToggle?(newValue) }
                    ))
                }
                .accessibilityElement(children: .combine)
                .accessibilityLabel("Share anonymous usage metrics")
                .accessibilityValue(viewModel.usageMetricsEnabled ? "On" : "Off")
                SettingsRow(
                    label: "Reset anonymous device identifier",
                    labelSize: 14,
                    onTap: { onResetMetricsIdTap?() }
                ) {
                    RowChevron()
                }
                .accessibilityIdentifier("account-privacy-reset-metrics-id")
                .accessibilityLabel("Reset anonymous device identifier")
            }
            Text("Off by default. Metrics use a random identifier that is never derived from your wallet. Resetting it stops future metrics from being associated with the previous identifier; already-sent metrics can't be recalled.")
                .font(.inter(11, weight: .regular))
                .foregroundColor(AppTheme.secondaryText)
                .padding(.horizontal, 4)
        }
    }

    private var socialsSection: some View {
        TitledGlassRowCard(title: "Socials", horizontalPadding: 12, verticalPadding: 12) {
            SettingsRow(label: "X Account", labelSize: 14) {
                if viewModel.xAccountState == "linked" {
                    Button(action: { onUnlinkXAccount?() }) {
                        HStack(spacing: 4) {
                            Text("Linked")
                                .font(.sen(12, weight: .semibold))
                                .foregroundColor(Color(hex: "#3DDC84"))
                            Image(systemName: "link")
                                .font(.appCaptionMedium)
                                .foregroundColor(Color(hex: "#3DDC84"))
                        }
                    }
                    .accessibilityLabel("X account linked" + (viewModel.xHandle.map { ", \($0)" } ?? ""))
                } else {
                    Button(action: { onLinkXAccount?() }) {
                        Text("Link Account")
                            .font(.sen(12, weight: .semibold))
                            .foregroundColor(.white)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 1)
                            .frame(height: 24)
                            .background(AppTheme.purpleCyanGradient)
                            .clipShape(Capsule())
                    }
                    .accessibilityLabel("Link X account")
                }
            }
        }
    }

    private var preferencesSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 4) {
                Text("Preferences")
                    .font(.inter(12, weight: .medium))
                    .foregroundColor(AppTheme.secondaryText)
                MiniLockClosedIconShape()
                    .fill(AppTheme.secondaryText)
                    .frame(width: 10, height: 12)
            }
            .padding(.leading, 4)

            GlassRowCard(horizontalPadding: 16, verticalPadding: 12) {
                SettingsRow(label: "Language", labelSize: 14) {
                    Text("ENG").font(.inter(14, weight: .medium)).foregroundColor(AppTheme.secondaryText)
                }
                SettingsRow(label: "Currency", labelSize: 14) {
                    HStack(spacing: 8) {
                        Image("flag-us", bundle: NativeUIBundle.bundle)
                            .resizable()
                            .aspectRatio(contentMode: .fill)
                            .frame(width: 20, height: 20)
                            .clipShape(Circle())
                        Text("USD").font(.inter(14, weight: .medium)).foregroundColor(AppTheme.secondaryText)
                    }
                }
                SettingsRow(label: "Theme", labelSize: 14) {
                    Text("Dark").font(.inter(14, weight: .medium)).foregroundColor(AppTheme.secondaryText)
                }
            }
        }
        .opacity(0.5)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Preferences, locked. Language: English, Currency: USD, Theme: Dark.")
    }
}

// MARK: - Preview

#Preview("Fully set up") {
    let vm = AccountPrivacyViewModel()
    vm.visible = true
    vm.tag = "honktheg00se"
    vm.emailMasked = "h***@example.com"
    vm.zkPassportState = "verified"
    vm.xAccountState = "linked"
    vm.xHandle = "@honktheg00se"
    vm.discoverable = true
    vm.usageMetricsEnabled = true
    return AccountPrivacyContentView(
        viewModel: vm,
        onBack: { print("back") },
        onEditAvatar: { print("edit_avatar") },
        onEditTag: { print("edit_tag") },
        onEditEmail: { print("edit_email") },
        onZkPassportTap: { print("zk_passport") },
        onLinkXAccount: { print("link_x") },
        onUnlinkXAccount: { print("unlink_x") },
        onDiscoverabilityToggle: { v in print("discoverable_\(v)") },
        onUsageMetricsToggle: { v in print("usage_metrics_\(v)") },
        onResetMetricsIdTap: { print("reset_metrics_id") }
    )
}

#Preview("Tag-less (recovery)") {
    let vm = AccountPrivacyViewModel()
    vm.visible = true
    vm.tag = nil
    vm.emailMasked = nil
    vm.zkPassportState = "unverified"
    vm.xAccountState = "unlinked"
    vm.discoverable = false
    return AccountPrivacyContentView(
        viewModel: vm,
        onBack: { print("back") },
        onEditAvatar: { print("edit_avatar") },
        onEditTag: { print("edit_tag") },
        onEditEmail: { print("edit_email") },
        onZkPassportTap: { print("zk_passport") },
        onLinkXAccount: { print("link_x") },
        onUnlinkXAccount: { print("unlink_x") },
        onDiscoverabilityToggle: { v in print("discoverable_\(v)") }
    )
}
