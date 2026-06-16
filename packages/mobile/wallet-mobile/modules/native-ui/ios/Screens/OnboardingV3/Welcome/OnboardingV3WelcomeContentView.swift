import SwiftUI

/// New-onboarding welcome screen (Figma 6987:10917 / 6987:11037 / 6986:10565;
/// log-in flow 6987:10650 / 6987:10671 / 6999:11183).
/// Shows the pre-generated random usertag and drives the single "Let's go"
/// button: React opens the account picker when `savedUsertags` is non-empty
/// (log back in) and creates a fresh passkey otherwise. `phase != .idle` dims
/// the screen and presents a dark bottom sheet — the account picker for
/// `.chooseAccount`, the progress sheet otherwise (the iOS passkey system
/// sheet renders on top of it during `creatingAccount` / `loggingIn`). When
/// `savedUsertags` is non-empty the tag pill is also hidden: we won't create
/// a fresh tag, so we don't promise one.
struct OnboardingV3WelcomeContentView: View {
    @ObservedObject var viewModel: OnboardingV3WelcomeViewModel
    var onLetsGo: (() -> Void)?
    var onSelectAccount: ((String) -> Void)?
    var onDismissAccountPicker: (() -> Void)?
    var onShowAllPasskeys: (() -> Void)?
    var onCreateWithSecurityKey: (() -> Void)?
    var onRecoverWithSecurityKey: (() -> Void)?
    var onSecurityKeyWarningAck: (() -> Void)?
    var onSecurityKeyWarningDecline: (() -> Void)?

    private var isBusy: Bool {
        switch viewModel.phase {
        case .creatingAccount, .preparingWallet, .loggingIn:
            return true
        case .idle, .chooseAccount:
            return false
        }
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
                    VStack(spacing: 10) {
                        Text("Private Beta")
                            .font(.scaledSen(14, weight: .regular, relativeTo: .footnote))
                            .foregroundColor(AppTheme.secondaryText)

                        Text("YOU'RE ONE OF THE FIRST USERS!")
                            .font(.scaledSen(48, weight: .bold, relativeTo: .largeTitle))
                            .tracking(-1.2)
                            .foregroundStyle(titleGradient)
                            .multilineTextAlignment(.center)
                            .fixedSize(horizontal: false, vertical: true)
                    }

                    VStack(spacing: 12) {
                        Image("onboarding-v3-lock", bundle: NativeUIBundle.bundle)
                            .resizable()
                            .aspectRatio(contentMode: .fit)
                            .frame(width: 268)

                        VStack(spacing: 12) {
                            Text("Start using private payments")
                                .font(.scaledSen(14, weight: .regular, relativeTo: .footnote))
                                .foregroundColor(AppTheme.secondaryText)

                            tagPill
                        }
                        // Hidden (not removed) when saved accounts exist so the
                        // layout matches the design's opacity-0 tag node.
                        .opacity(viewModel.savedUsertags.isEmpty ? 1 : 0)
                    }
                }

                Spacer(minLength: 0)

                VStack(spacing: 16) {
                    PrimaryGradientButton(
                        title: "Let's go",
                        trailingIcon: "arrow.right",
                        isLoading: isBusy
                    ) { onLetsGo?() }
                        .frame(width: 354)

                    // Pre-ceremony expectation: on iOS 26.4+ "Let's go" offers both a
                    // passkey AND a security key in one sheet, so set the no-backup
                    // expectation up front (the hard acknowledgement gate still fires
                    // post-detect, before any on-chain deploy).
                    if viewModel.securityKeySupported && viewModel.savedUsertags.isEmpty {
                        Text("Use a passkey or a security key. A security key has no backup.")
                            .font(.scaledSen(12, weight: .regular, relativeTo: .caption2))
                            .foregroundColor(AppTheme.secondaryText)
                            .multilineTextAlignment(.center)
                            .fixedSize(horizontal: false, vertical: true)
                    }

                    // Hardware-key fallback: only offered on a fresh-create screen
                    // (no saved logins) and only when the OS supports security-key
                    // PRF (iOS 26.4+), pushed from React via `securityKeySupported`.
                    // Starts a FORCED security-key create directly; the no-backup
                    // warning is shown post-detect, not before the ceremony.
                    if viewModel.securityKeySupported && viewModel.savedUsertags.isEmpty {
                        Button(action: { onCreateWithSecurityKey?() }) {
                            Text("Use a hardware security key (YubiKey)")
                                .font(.scaledSen(14, weight: .medium, relativeTo: .footnote))
                                .foregroundColor(.white)
                                .underline()
                        }
                        .buttonStyle(.plain)
                        .frame(minHeight: 44)
                        .disabled(isBusy)

                        // Fresh-device recovery: the synced map may be empty (new
                        // / different Apple ID), so offer an explicit entry that
                        // re-asserts against the key. (Same-Apple-ID devices recover
                        // the security-key account straight from the picker.)
                        Button(action: { onRecoverWithSecurityKey?() }) {
                            Text("Recover an existing security-key wallet")
                                .font(.scaledSen(13, weight: .regular, relativeTo: .caption))
                                .foregroundColor(AppTheme.secondaryText)
                                .underline()
                        }
                        .buttonStyle(.plain)
                        .frame(minHeight: 36)
                        .disabled(isBusy)
                    }
                }
            }
            .padding(.horizontal, 24)
            .padding(.bottom, 32)

            if viewModel.phase != .idle {
                Color.black.opacity(0.75)
                    .ignoresSafeArea()
                    .transition(.opacity)
                    .onTapGesture {
                        if viewModel.phase == .chooseAccount { onDismissAccountPicker?() }
                    }

                VStack {
                    Spacer()
                    if viewModel.phase == .chooseAccount {
                        OnboardingV3AccountPickerSheet(
                            usertags: viewModel.savedUsertags,
                            onSelect: { onSelectAccount?($0) },
                            onShowAllPasskeys: { onShowAllPasskeys?() }
                        )
                        .padding(.horizontal, 24)
                        .padding(.bottom, 32)
                    } else {
                        OnboardingV3ProgressSheet(phase: viewModel.phase)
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

            // Post-detect no-backup warning: React (front-core's
            // `onSecurityKeyDetected`) raises `showSecurityKeyWarning` AFTER a create
            // resolves to a security key and BEFORE the on-chain deploy. Ack proceeds
            // to commit; cancel/backdrop aborts (only an orphan passkey remains).
            // Overlays the progress sheet, so it is NOT gated on `phase == .idle`.
            if viewModel.showSecurityKeyWarning {
                Color.black.opacity(0.85)
                    .ignoresSafeArea()
                    .transition(.opacity)
                    .onTapGesture { onSecurityKeyWarningDecline?() }

                VStack {
                    Spacer()
                    SecurityKeyWarningSheet(
                        onContinue: { onSecurityKeyWarningAck?() },
                        onCancel: { onSecurityKeyWarningDecline?() }
                    )
                    .padding(.horizontal, 24)
                    .padding(.bottom, 32)
                }
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .animation(.easeInOut(duration: 0.25), value: viewModel.phase)
        .animation(.easeInOut(duration: 0.25), value: viewModel.showSecurityKeyWarning)
        .colorScheme(.dark)
    }

    private var tagPill: some View {
        HStack(spacing: 0) {
            Text("@\(viewModel.usertag)")
                .font(.scaledSen(18, weight: .medium, relativeTo: .body))
                .tracking(0.3)
                .foregroundStyle(titleGradient)
            Text(".zk.money")
                .font(.scaledSen(18, weight: .medium, relativeTo: .body))
                .tracking(0.3)
                .foregroundColor(AppTheme.secondaryText)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 2)
        .background(Color(hex: "#FDFDFD").opacity(0.03))
        .clipShape(Capsule())
        .shadow(color: Color.black.opacity(0.1), radius: 5.45, x: 0, y: 0)
    }
}

// MARK: - Progress bottom sheet

private struct OnboardingV3ProgressSheet: View {
    let phase: OnboardingV3Phase

    private enum RowState {
        case pending
        case active
        case done
    }

    private var title: String {
        phase == .creatingAccount ? "Claim your account" : "You're almost in"
    }

    private var rows: [(label: String, state: RowState)] {
        switch phase {
        case .creatingAccount:
            return [("Create account", .active), ("Loading your profile", .pending)]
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

                Text(title)
                    .font(.scaledSen(24, weight: .bold, relativeTo: .title2))
                    .tracking(0.3)
                    .foregroundColor(.white)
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
                Image(systemName: "checkmark.seal.fill")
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

// MARK: - Security-key device-bound warning sheet

/// Acknowledgement-gated warning shown before creating a security-key-rooted
/// wallet: the key is the ONLY key (no iCloud backup), so losing it loses the
/// funds. The user must explicitly tap "I understand, continue" to proceed —
/// tapping the backdrop or "Cancel" aborts.
private struct SecurityKeyWarningSheet: View {
    let onContinue: () -> Void
    let onCancel: () -> Void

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
                    Image(systemName: "exclamationmark.shield.fill")
                        .font(.system(size: 26, weight: .medium))
                        .foregroundColor(.white)
                }

                Text("Your security key is the only key")
                    .font(.scaledSen(24, weight: .bold, relativeTo: .title2))
                    .tracking(0.3)
                    .foregroundColor(.white)
                    .multilineTextAlignment(.center)

                Text(
                    "There is no backup and no way to recover this wallet without your security key. If you lose it, these funds are gone forever."
                )
                .font(.scaledSen(14, weight: .regular, relativeTo: .footnote))
                .foregroundColor(AppTheme.secondaryText)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            }

            VStack(spacing: 8) {
                PrimaryGradientButton(title: "I understand, continue") { onContinue() }

                Button(action: onCancel) {
                    Text("Cancel")
                        .font(.scaledSen(16, weight: .medium, relativeTo: .body))
                        .foregroundColor(AppTheme.secondaryText)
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

// MARK: - Previews

#Preview("Idle") {
    let vm = OnboardingV3WelcomeViewModel()
    vm.usertag = "honktheg00se"
    return OnboardingV3WelcomeContentView(
        viewModel: vm,
        onLetsGo: { print("lets_go") }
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

#Preview("Security-key option") {
    let vm = OnboardingV3WelcomeViewModel()
    vm.usertag = "honktheg00se"
    vm.securityKeySupported = true
    return OnboardingV3WelcomeContentView(
        viewModel: vm,
        onLetsGo: { print("lets_go") },
        onCreateWithSecurityKey: { print("create_with_security_key") }
    )
}

#Preview("Security-key warning") {
    ZStack {
        PurpleBlueGradientBackground()
        Color.black.opacity(0.75).ignoresSafeArea()
        VStack {
            Spacer()
            SecurityKeyWarningSheet(onContinue: { print("continue") }, onCancel: { print("cancel") })
                .padding(.horizontal, 24)
                .padding(.bottom, 32)
        }
    }
    .colorScheme(.dark)
}

#Preview("Security-key warning (post-detect, over progress)") {
    let vm = OnboardingV3WelcomeViewModel()
    vm.usertag = "honktheg00se"
    vm.securityKeySupported = true
    vm.phase = .creatingAccount
    vm.showSecurityKeyWarning = true
    return OnboardingV3WelcomeContentView(
        viewModel: vm,
        onSecurityKeyWarningAck: { print("ack") },
        onSecurityKeyWarningDecline: { print("decline") }
    )
}
