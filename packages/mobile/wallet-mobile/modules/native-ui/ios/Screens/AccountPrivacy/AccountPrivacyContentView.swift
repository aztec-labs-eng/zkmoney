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
                    navBar
                    avatarHeader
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

    // MARK: - Nav bar

    private var navBar: some View {
        HStack {
            Button(action: { onBack?() }) {
                Image(systemName: "arrow.left")
                    .font(.system(size: 18, weight: .semibold))
                    .foregroundColor(.white)
                    .frame(width: 40, height: 40)
                    .background(Circle().fill(Color.white.opacity(0.03)))
                    .shadow(color: Color.black.opacity(0.10), radius: 3, x: 0, y: 0)
            }
            .buttonStyle(ScaleButtonStyle())
            .accessibilityLabel("Back")

            Spacer()
            Text("Account & Privacy")
                .font(.sen(18, weight: .semibold))
                .foregroundColor(Color(hex: "#FDFDFD"))
            Spacer()
            Color.clear.frame(width: 40, height: 40)
        }
        .padding(.top, 8)
    }

    // MARK: - Avatar header

    private var avatarHeader: some View {
        HStack {
            ZStack(alignment: .bottomTrailing) {
                Circle()
                    .strokeBorder(Color.white, lineWidth: 2)
                    .background(
                        Circle().fill(LinearGradient(
                            colors: [Color(hex: "#7B3FFF"), Color(hex: "#0099FF")],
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

                Button(action: { onEditAvatar?() }) {
                    Circle()
                        .fill(Color.white)
                        .frame(width: 32, height: 32)
                        .overlay(
                            Image(systemName: "photo")
                                .font(.system(size: 14, weight: .semibold))
                                .foregroundColor(Color(hex: "#181818"))
                        )
                        .shadow(color: Color.black.opacity(0.05), radius: 8, x: 0, y: 0)
                }
                .buttonStyle(ScaleButtonStyle())
                .accessibilityLabel("Edit avatar")
                .offset(x: 4, y: 4)
            }
            Spacer()
        }
    }

    // MARK: - Sections

    private var profileSection: some View {
        TitledGlassRowCard(title: "Profile") {
            SettingsRow(
                label: "zkmoney tag",
                labelSize: 14,
                onTap: viewModel.tag != nil ? { onEditTag?() } : nil
            ) {
                HStack(spacing: 8) {
                    Text(viewModel.tag.map { "@\($0)" } ?? "Not claimed")
                        .font(.sen(14, weight: .medium))
                        .foregroundColor(Color(hex: "#BFC2D7"))
                    if viewModel.tag != nil { PencilIcon() }
                }
            }
            SettingsRow(
                label: "Email",
                labelSize: 14,
                onTap: { onEditEmail?() }
            ) {
                HStack(spacing: 8) {
                    let hasEmail = viewModel.emailMasked?.isEmpty == false
                    Text(hasEmail ? viewModel.emailMasked! : "Add email")
                        .font(.sen(14, weight: .medium))
                        .foregroundColor(hasEmail
                            ? Color(hex: "#BFC2D7")
                            : Color(hex: "#A000FF"))
                    if hasEmail { PencilIcon() }
                }
            }
            SettingsRow(
                label: viewModel.zkPassportState == "verified"
                    ? "ZKPassport"
                    : "ZKPassport Verification",
                labelSize: 14,
                onTap: { onZkPassportTap?() }
            ) {
                HStack(spacing: 4) {
                    if viewModel.zkPassportState == "verified" {
                        HStack(spacing: 4) {
                            Image(systemName: "checkmark.seal.fill")
                                .font(.system(size: 12, weight: .semibold))
                                .foregroundColor(Color(hex: "#EED04E"))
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
                            .foregroundColor(Color(hex: "#E6657E"))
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
                Text("ENG").font(.sen(14, weight: .medium)).foregroundColor(Color(hex: "#BFC2D7"))
            }
            SettingsRow(label: "Currency", labelSize: 14) {
                Text("USD").font(.sen(14, weight: .medium)).foregroundColor(Color(hex: "#BFC2D7"))
            }
            SettingsRow(label: "Theme", labelSize: 14) {
                Text("Dark").font(.sen(14, weight: .medium)).foregroundColor(Color(hex: "#BFC2D7"))
            }
        }
        .opacity(0.5)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Preferences, locked. Language: English, Currency: USD, Theme: Dark.")
    }
}
