import SwiftUI

class AccountPrivacyViewModel: ObservableObject {
    @Published var visible: Bool = false
    @Published var tag: String? = nil
    @Published var emailMasked: String? = nil
    @Published var zkPassportState: String = "unverified"
    @Published var xAccountState: String = "unlinked"
    @Published var xHandle: String? = nil
    @Published var discoverable: Bool = false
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

    var body: some View {
        if !viewModel.visible { return AnyView(EmptyView()) }
        return AnyView(body_)
    }

    private var body_: some View {
        ZStack {
            ProfileBackgroundView().ignoresSafeArea()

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
        TitledGlassRowCard(title: "Profile") {
            SettingsRow(
                label: "zkmoney tag",
                onTap: viewModel.tag != nil ? { onEditTag?() } : nil
            ) {
                HStack(spacing: 8) {
                    if let tag = viewModel.tag {
                        Text("@\(tag)")
                            .font(.sen(14, weight: .medium))
                            .foregroundColor(AppTheme.secondaryText)
                    }
                    PencilIcon()
                }
            }
            SettingsRow(
                label: "Email",
                onTap: { onEditEmail?() }
            ) {
                HStack(spacing: 8) {
                    if let email = viewModel.emailMasked, !email.isEmpty {
                        Text(email)
                            .font(.sen(14, weight: .medium))
                            .foregroundColor(AppTheme.secondaryText)
                    }
                    PencilIcon()
                }
            }
            SettingsRow(
                label: "ZKPassport",
                onTap: { onZkPassportTap?() }
            ) {
                HStack(spacing: 4) {
                    if viewModel.zkPassportState == "verified" {
                        HStack(spacing: 4) {
                            Image(systemName: "checkmark.seal.fill")
                                .font(.system(size: 12, weight: .semibold))
                                .foregroundColor(AppTheme.accentGold)
                            Text("Verified")
                                .font(.sen(14, weight: .medium))
                                .foregroundColor(.white)
                        }
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                        .background(Color.white.opacity(0.1))
                        .clipShape(RoundedRectangle(cornerRadius: 4))
                    } else {
                        Text("Unverified")
                            .font(.sen(14, weight: .medium))
                            .foregroundColor(AppTheme.accentPink)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 4)
                            .background(Color.white.opacity(0.1))
                            .clipShape(RoundedRectangle(cornerRadius: 4))
                        RowChevron()
                    }
                }
            }
        }
    }

    private var privacySection: some View {
        TitledGlassRowCard(title: "Privacy") {
            SettingsRow(label: "Allow profile discoverability", labelSize: 14) {
                Toggle("", isOn: Binding(
                    get: { viewModel.discoverable },
                    set: { newValue in onDiscoverabilityToggle?(newValue) }
                ))
                .labelsHidden()
                .tint(Color(hex: "#2E6DFE"))
            }
            .accessibilityElement(children: .combine)
            .accessibilityLabel("Profile discoverability")
            .accessibilityValue(viewModel.discoverable ? "On" : "Off")
        }
    }

    private var socialsSection: some View {
        TitledGlassRowCard(title: "Socials") {
            SettingsRow(label: "X Account", labelSize: 14) {
                if viewModel.xAccountState == "linked" {
                    Button(action: { onUnlinkXAccount?() }) {
                        HStack(spacing: 4) {
                            Text("Linked")
                                .font(.sen(12, weight: .semibold))
                                .foregroundColor(Color(hex: "#3DDC84"))
                            Image(systemName: "link")
                                .font(.system(size: 12, weight: .semibold))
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
                            .padding(.vertical, 4)
                            .background(AppTheme.purpleCyanGradient)
                            .clipShape(Capsule())
                    }
                    .accessibilityLabel("Link X account")
                }
            }
        }
    }

    private var preferencesSection: some View {
        TitledGlassRowCard(title: "Preferences") {
            SettingsRow(label: "Language", labelSize: 14) {
                Text("ENG").font(.sen(14, weight: .medium)).foregroundColor(AppTheme.secondaryText)
            }
            SettingsRow(label: "Currency", labelSize: 14) {
                HStack(spacing: 8) {
                    Image("flag-us", bundle: NativeUIBundle.bundle)
                        .resizable()
                        .aspectRatio(contentMode: .fill)
                        .frame(width: 20, height: 20)
                        .clipShape(Circle())
                    Text("USD").font(.sen(14, weight: .medium)).foregroundColor(AppTheme.secondaryText)
                }
            }
            SettingsRow(label: "Theme", labelSize: 14) {
                Text("Dark").font(.sen(14, weight: .medium)).foregroundColor(AppTheme.secondaryText)
            }
        }
        .opacity(0.5)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Preferences, locked. Language: English, Currency: USD, Theme: Dark.")
    }
}
