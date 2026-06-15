import SwiftUI

/// New-onboarding welcome screen (Figma 6987:10917 — welcome; 7434:2461 —
/// create-account explainer sheet; 6986:10565 — progress sheet; log-in flow
/// 6987:10671). Drives the single "Get started" button: React opens the
/// account picker when `savedUsertags` is non-empty (log back in) and shows
/// the create-account explainer sheet otherwise. `phase != .idle` dims the
/// screen and presents a dark bottom sheet — the account picker for
/// `.chooseAccount`, the explainer sheet for `.introCreate` / `.creatingAccount`
/// (the iOS passkey system sheet renders on top of it during creation), and
/// the progress sheet for `.preparingWallet` / `.loggingIn`. The usertag is no
/// longer shown on the welcome screen itself — it lives in the sheets instead.
struct OnboardingV3WelcomeContentView: View {
    @ObservedObject var viewModel: OnboardingV3WelcomeViewModel
    var onLetsGo: (() -> Void)?
    var onCreateAccount: (() -> Void)?
    var onSelectAccount: ((String) -> Void)?
    var onDismissAccountPicker: (() -> Void)?
    var onShowAllPasskeys: (() -> Void)?

    private var isBusy: Bool {
        switch viewModel.phase {
        case .introCreate, .creatingAccount, .preparingWallet, .loggingIn:
            return true
        case .idle, .chooseAccount:
            return false
        }
    }

    /// Backdrop tap dismisses the two idle-dismissible sheets (the account
    /// picker and the create-account explainer); the busy sheets ignore it.
    private var backdropIsDismissible: Bool {
        viewModel.phase == .chooseAccount || viewModel.phase == .introCreate
    }

    private let titleGradient = LinearGradient(
        colors: [Color.white, Color(hex: "#DEDEDE")],
        startPoint: .bottomLeading,
        endPoint: .topTrailing
    )

    var body: some View {
        ZStack(alignment: .top) {
            PurpleBlueGradientBackground()

            VStack(spacing: 32) {
                Text("zk.money")
                    .font(.scaledSen(24, weight: .regular, relativeTo: .title2))
                    .tracking(-0.6)
                    .foregroundStyle(titleGradient)
                    .padding(.top, 13)

                Spacer(minLength: 0)

                VStack(spacing: 24) {
                    Text("YOU'RE ONE OF THE FIRST USERS!")
                        .font(.scaledSen(48, weight: .bold, relativeTo: .largeTitle))
                        .tracking(-1.2)
                        .foregroundStyle(titleGradient)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)

                    Image("onboarding-v3-tag-lock", bundle: NativeUIBundle.bundle)
                        .resizable()
                        .aspectRatio(contentMode: .fit)
                        .frame(width: 268)
                }

                Spacer(minLength: 0)

                PrimaryGradientButton(
                    title: "Get started",
                    trailingIcon: "arrow.right",
                    isLoading: isBusy
                ) { onLetsGo?() }
                    .frame(width: 354)
            }
            .padding(.horizontal, 24)
            .padding(.bottom, 32)

            if viewModel.phase != .idle {
                Color.black.opacity(0.75)
                    .ignoresSafeArea()
                    .transition(.opacity)
                    .onTapGesture {
                        if backdropIsDismissible { onDismissAccountPicker?() }
                    }

                VStack {
                    Spacer()
                    switch viewModel.phase {
                    case .chooseAccount:
                        OnboardingV3AccountPickerSheet(
                            usertags: viewModel.savedUsertags,
                            onSelect: { onSelectAccount?($0) },
                            onShowAllPasskeys: { onShowAllPasskeys?() }
                        )
                        .padding(.horizontal, 24)
                        .padding(.bottom, 32)
                    case .introCreate, .creatingAccount:
                        OnboardingV3IntroSheet(
                            usertag: viewModel.usertag,
                            isCreating: viewModel.phase == .creatingAccount,
                            onCreateAccount: { onCreateAccount?() }
                        )
                        .padding(.horizontal, 24)
                        .padding(.bottom, 32)
                    default:
                        OnboardingV3ProgressSheet(
                            phase: viewModel.phase,
                            usertag: viewModel.usertag
                        )
                        .padding(.horizontal, 24)
                        .padding(.bottom, 32)
                    }
                }
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }

            if !viewModel.errorMessage.isEmpty && viewModel.phase == .idle {
                VStack {
                    Spacer()
                    Text(viewModel.errorMessage)
                        .font(.scaledSen(14, weight: .regular, relativeTo: .footnote))
                        .foregroundColor(Color(hex: "#FF8080"))
                        .multilineTextAlignment(.center)
                        .padding(12)
                        .frame(maxWidth: .infinity)
                        .background(Color(red: 1, green: 0.25, blue: 0.25).opacity(0.15))
                        .clipShape(RoundedRectangle(cornerRadius: 8))
                        .padding(.horizontal, 24)
                        .padding(.bottom, 140)
                }
            }
        }
        .animation(.easeInOut(duration: 0.25), value: viewModel.phase)
        .colorScheme(.dark)
    }
}

// MARK: - Progress bottom sheet

private struct OnboardingV3ProgressSheet: View {
    let phase: OnboardingV3Phase
    /// Appended as a second title line on the creation flow ("You're almost
    /// in\n@<tag>"). Empty on the log-in flow, where the welcome VM holds the
    /// freshly-generated tag rather than the account being logged into.
    var usertag: String = ""

    private enum RowState {
        case pending
        case active
        case done
    }

    private var showsUsertag: Bool {
        phase == .preparingWallet && !usertag.isEmpty
    }

    private let titleGradient = LinearGradient(
        colors: [Color.white, Color(hex: "#DEDEDE")],
        startPoint: .bottomLeading,
        endPoint: .topTrailing
    )

    private var rows: [(label: String, state: RowState)] {
        switch phase {
        case .loggingIn:
            return [("Account found", .done), ("Preparing your wallet", .active)]
        default:
            return [("Account created", .done), ("Preparing your wallet", .active)]
        }
    }

    var body: some View {
        VStack(spacing: 24) {
            Capsule()
                .fill(Color.white.opacity(0.3))
                .frame(width: 64, height: 4)

            VStack(spacing: 12) {
                ZStack {
                    Circle()
                        .fill(AppTheme.purpleCyanGradient)
                        .frame(width: 64, height: 64)
                    Image(systemName: "key.fill")
                        .font(.system(size: 26, weight: .medium))
                        .rotationEffect(.degrees(-45))
                        .foregroundColor(.white)
                }

                VStack(spacing: 2) {
                    Text("You're almost in")
                    if showsUsertag {
                        Text("@\(usertag)")
                    }
                }
                .font(.scaledSen(24, weight: .bold, relativeTo: .title2))
                .tracking(0.3)
                .foregroundStyle(titleGradient)
                .multilineTextAlignment(.center)
            }

            VStack(spacing: 8) {
                ForEach(rows.indices, id: \.self) { i in
                    row(label: rows[i].label, state: rows[i].state)
                }
            }
        }
        .padding(24)
        .frame(maxWidth: .infinity)
        .background(Color(hex: "#212121"))
        .clipShape(RoundedRectangle(cornerRadius: 24))
        .shadow(color: Color.black.opacity(0.25), radius: 50, x: 0, y: 4)
    }

    private func row(label: String, state: RowState) -> some View {
        HStack {
            Text(label)
                .font(.scaledSen(16, weight: .medium, relativeTo: .body))
                .foregroundColor(
                    state == .done
                        ? Color(hex: "#56E79D")
                        : Color.white.opacity(state == .pending ? 0.5 : 1)
                )

            Spacer(minLength: 0)

            switch state {
            case .done:
                Image(systemName: "checkmark.shield.fill")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundColor(Color(hex: "#56E79D"))
            case .active:
                ProgressView()
                    .progressViewStyle(CircularProgressViewStyle(tint: .white))
                    .scaleEffect(0.8)
            case .pending:
                Image(systemName: "chevron.right")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundColor(Color.white.opacity(0.4))
            }
        }
        .padding(12)
        .frame(minHeight: 48)
        .background(Color.white.opacity(0.05))
        .clipShape(RoundedRectangle(cornerRadius: 12))
    }
}

// MARK: - Account picker bottom sheet

/// "Choose your account" sheet (Figma 6987:10671) — one row per usertag saved
/// in the synced Keychain passkey-identity map, newest first. The footer
/// ("Show all passkeys") is the escape hatch for credentials the map is
/// missing: it triggers a login with no credential constraint, so the iOS
/// passkey sheet lists every passkey registered to the app.
private struct OnboardingV3AccountPickerSheet: View {
    let usertags: [String]
    let onSelect: (String) -> Void
    let onShowAllPasskeys: () -> Void

    private let tagGradient = LinearGradient(
        colors: [Color.white, Color(hex: "#DEDEDE")],
        startPoint: .bottomLeading,
        endPoint: .topTrailing
    )

    var body: some View {
        VStack(spacing: 24) {
            Capsule()
                .fill(Color.white.opacity(0.3))
                .frame(width: 64, height: 4)

            VStack(spacing: 12) {
                ZStack {
                    Circle()
                        .fill(AppTheme.purpleCyanGradient)
                        .frame(width: 64, height: 64)
                    Image(systemName: "person.fill.checkmark")
                        .font(.system(size: 24, weight: .medium))
                        .foregroundColor(.white)
                }

                Text("Choose your account")
                    .font(.scaledSen(24, weight: .bold, relativeTo: .title2))
                    .tracking(0.3)
                    .foregroundColor(.white)
                    .multilineTextAlignment(.center)
            }

            VStack(spacing: 8) {
                ForEach(usertags, id: \.self) { tag in
                    Button(action: { onSelect(tag) }) {
                        HStack {
                            HStack(spacing: 0) {
                                Text("@\(tag)")
                                    .font(.scaledSen(18, weight: .medium, relativeTo: .body))
                                    .tracking(0.3)
                                    .foregroundStyle(tagGradient)
                                Text(".zk.money")
                                    .font(.scaledSen(18, weight: .medium, relativeTo: .body))
                                    .tracking(0.3)
                                    .foregroundColor(AppTheme.secondaryText)
                            }

                            Spacer(minLength: 0)

                            Image(systemName: "chevron.right")
                                .font(.system(size: 12, weight: .semibold))
                                .foregroundColor(Color.white.opacity(0.4))
                        }
                        .padding(12)
                        .frame(minHeight: 48)
                        .background(Color.white.opacity(0.05))
                        .clipShape(RoundedRectangle(cornerRadius: 12))
                    }
                    .buttonStyle(.plain)
                }

                Button(action: onShowAllPasskeys) {
                    (Text("Don't see your account? ")
                        .foregroundColor(AppTheme.secondaryText)
                        + Text("Show all passkeys")
                            .foregroundColor(.white)
                            .underline())
                        .font(.scaledSen(14, weight: .medium, relativeTo: .footnote))
                }
                .buttonStyle(.plain)
                .frame(maxWidth: .infinity, minHeight: 44)
            }
        }
        .padding(24)
        .frame(maxWidth: .infinity)
        .background(Color(hex: "#212121"))
        .clipShape(RoundedRectangle(cornerRadius: 24))
        .shadow(color: Color.black.opacity(0.25), radius: 50, x: 0, y: 4)
    }
}

// MARK: - Create-account explainer bottom sheet

/// "Welcome @<tag>" sheet (Figma 7434:2461) shown after "Get started" on a
/// fresh install, BEFORE the iOS passkey system sheet — it explains what the
/// system sheet is about to do (passkey + iCloud backup). Its "Create account"
/// button starts the real creation flow; once that's in flight (`isCreating`)
/// the button shows a spinner while the system sheet comes up on top.
private struct OnboardingV3IntroSheet: View {
    let usertag: String
    let isCreating: Bool
    let onCreateAccount: () -> Void

    private let titleGradient = LinearGradient(
        colors: [Color.white, Color(hex: "#DEDEDE")],
        startPoint: .bottomLeading,
        endPoint: .topTrailing
    )

    var body: some View {
        VStack(spacing: 24) {
            Capsule()
                .fill(Color.white.opacity(0.3))
                .frame(width: 64, height: 4)

            VStack(spacing: 12) {
                ZStack {
                    Circle()
                        .fill(AppTheme.purpleCyanGradient)
                        .frame(width: 64, height: 64)
                    Image(systemName: "person.fill.checkmark")
                        .font(.system(size: 24, weight: .medium))
                        .foregroundColor(.white)
                }

                Text("Welcome\n@\(usertag)")
                    .font(.scaledSen(24, weight: .bold, relativeTo: .title2))
                    .tracking(0.3)
                    .foregroundStyle(titleGradient)
                    .multilineTextAlignment(.center)
            }

            VStack(spacing: 16) {
                infoRow(
                    icon: "key.fill",
                    text: "Create your account with passkeys."
                )
                infoRow(
                    icon: "square.and.arrow.down",
                    text: "Backed up automatically via iCloud. Nothing to write down or remember."
                )
            }
            .padding(12)
            .frame(maxWidth: .infinity)
            .background(Color.white.opacity(0.05))
            .clipShape(RoundedRectangle(cornerRadius: 12))

            PrimaryGradientButton(
                title: "Create account",
                isLoading: isCreating
            ) { onCreateAccount() }
        }
        .padding(24)
        .frame(maxWidth: .infinity)
        .background(Color(hex: "#212121"))
        .clipShape(RoundedRectangle(cornerRadius: 24))
        .shadow(color: Color.black.opacity(0.25), radius: 50, x: 0, y: 4)
    }

    private func infoRow(icon: String, text: String) -> some View {
        HStack(spacing: 12) {
            Image(systemName: icon)
                .font(.system(size: 16, weight: .medium))
                .foregroundColor(.white)
                .frame(width: 20, height: 20)

            Text(text)
                .font(.scaledSen(12, weight: .medium, relativeTo: .footnote))
                .foregroundColor(AppTheme.primaryText)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.vertical, 4)
    }
}

// MARK: - Previews

#Preview("Idle") {
    let vm = OnboardingV3WelcomeViewModel()
    vm.usertag = "honktheg00se"
    return OnboardingV3WelcomeContentView(
        viewModel: vm,
        onLetsGo: { print("lets_go") }
    )
}

#Preview("Intro explainer") {
    let vm = OnboardingV3WelcomeViewModel()
    vm.usertag = "honktheg00se"
    vm.phase = .introCreate
    return OnboardingV3WelcomeContentView(
        viewModel: vm,
        onCreateAccount: { print("create_account") },
        onDismissAccountPicker: { print("dismiss") }
    )
}

#Preview("Creating account") {
    let vm = OnboardingV3WelcomeViewModel()
    vm.usertag = "honktheg00se"
    vm.phase = .creatingAccount
    return OnboardingV3WelcomeContentView(viewModel: vm)
}

#Preview("Preparing wallet") {
    let vm = OnboardingV3WelcomeViewModel()
    vm.usertag = "honktheg00se"
    vm.phase = .preparingWallet
    return OnboardingV3WelcomeContentView(viewModel: vm)
}

#Preview("Error") {
    let vm = OnboardingV3WelcomeViewModel()
    vm.usertag = "honktheg00se"
    vm.errorMessage = "Account creation failed"
    return OnboardingV3WelcomeContentView(viewModel: vm)
}

#Preview("Saved accounts") {
    let vm = OnboardingV3WelcomeViewModel()
    vm.usertag = "honktheg00se"
    vm.savedUsertags = ["honktheg00se", "cyphergirl", "test1"]
    return OnboardingV3WelcomeContentView(
        viewModel: vm,
        onLetsGo: { print("lets_go") }
    )
}

#Preview("Choose account") {
    let vm = OnboardingV3WelcomeViewModel()
    vm.usertag = "honktheg00se"
    vm.savedUsertags = ["honktheg00se", "cyphergirl", "test1"]
    vm.phase = .chooseAccount
    return OnboardingV3WelcomeContentView(
        viewModel: vm,
        onSelectAccount: { print("select \($0)") },
        onDismissAccountPicker: { print("dismiss") },
        onShowAllPasskeys: { print("show all passkeys") }
    )
}

#Preview("Logging in") {
    let vm = OnboardingV3WelcomeViewModel()
    vm.usertag = "honktheg00se"
    vm.savedUsertags = ["honktheg00se"]
    vm.phase = .loggingIn
    return OnboardingV3WelcomeContentView(viewModel: vm)
}
