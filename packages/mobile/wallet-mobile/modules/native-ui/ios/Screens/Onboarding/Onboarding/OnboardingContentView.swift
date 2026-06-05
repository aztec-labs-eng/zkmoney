import SwiftUI

// MARK: - Onboarding Content View

struct OnboardingContentView: View {
    @ObservedObject var viewModel: OnboardingViewModel
    var onNext: (() -> Void)?
    var onSkip: (() -> Void)?
    var onCreateAccount: (() -> Void)?
    var onClaimTag: (() -> Void)?
    var onTagInputChanged: ((String) -> Void)?
    var onMaybeLater: (() -> Void)?

    @FocusState private var isTagFieldFocused: Bool

    private let purpleCyanGradient = AppTheme.purpleCyanGradient

    private let titleGradient = LinearGradient(
        colors: [Color.white, Color(hex: "#DEDEDE")],
        startPoint: .topLeading,
        endPoint: .bottomTrailing
    )

    /// Maps steps to visual groups so page1/page2/page3 don't trigger animation between each other.
    private var visualStep: String {
        switch viewModel.step {
        case "page1", "page2", "page3": return "introPage"
        default: return viewModel.step
        }
    }

    var body: some View {
        ZStack {
            switch viewModel.step {
            case "splash":
                splashView
            case "page1", "page2", "page3":
                singleOnboardingPage
            case "login":
                loginView
            case "createAccount":
                createAccountView
            case "claimTag":
                claimTagView
            default:
                splashView
            }
        }
        .animation(.easeInOut(duration: 0.3), value: visualStep)
    }

    // MARK: - Splash

    private var splashView: some View {
        ZStack {
            AppTheme.launchBackgroundGradient.ignoresSafeArea()

            VStack(spacing: 10) {
                Text("zk.money")
                    .font(.system(size: 72, weight: .regular))
                    .tracking(-1.8)
                    .foregroundStyle(titleGradient)

                Text("The waitlist is over. You're in.")
                    .font(.appSectionHead)
                    .foregroundColor(AppTheme.secondaryText)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: 274)
            }
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        }
        .colorScheme(.dark)
        .accessibilityHidden(true)
        .onAppear {
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) {
                onNext?()
            }
        }
    }

    // MARK: - Onboarding Intro Pages (page1/page2/page3)
    // Single view identity — content swaps based on step, no SwiftUI view insert/remove.

    private var introPageImageName: String {
        switch viewModel.step {
        case "page2": return "onboarding-coin"
        case "page3": return "onboarding-safe"
        default: return "onboarding-shield"
        }
    }

    private var introPageTitle: String {
        switch viewModel.step {
        case "page2": return "You own your assets,\nnot the bank"
        case "page3": return "Pay anyone and\nanywhere, privately"
        default: return "The first private\nspending account"
        }
    }

    private var introPageDescription: String {
        switch viewModel.step {
        case "page2": return "Full ownership of your funds. No freezes, no limits, no permission needed."
        case "page3": return "Send to friends, receive salary, split bills without exposing your financial life."
        default: return "Balances and transactions visible only to you — not the blockchain, not strangers, not anyone."
        }
    }

    private var introPageButtonText: String {
        viewModel.step == "page3" ? "Let's go" : "Next"
    }

    private var introPageShowArrow: Bool {
        viewModel.step != "page3"
    }

    private var introPageCurrentPage: Int {
        switch viewModel.step {
        case "page2": return 1
        case "page3": return 2
        default: return 0
        }
    }

    private var singleOnboardingPage: some View {
        VStack(spacing: 0) {
            Spacer()

            // Illustration
            Image(introPageImageName, bundle: NativeUIBundle.bundle)
                .resizable()
                .aspectRatio(contentMode: .fit)
                .frame(height: 280)
                .clipped()
                .padding(.horizontal, 24)

            Spacer()
                .frame(height: 24)

            // Title + Description
            VStack(alignment: .leading, spacing: 4) {
                Text(introPageTitle)
                    .font(.appDisplay)
                    .tracking(32 * 0.0094)
                    .foregroundStyle(titleGradient)
                    .lineSpacing(4)

                Text(introPageDescription)
                    .font(.appBody)
                    .foregroundColor(AppTheme.secondaryText)
                    .lineSpacing(2)
                    .padding(.top, 4)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 24)

            Spacer()
                .frame(height: 32)

            // Dots + Button
            HStack(alignment: .center) {
                // Pagination dots
                HStack(spacing: 6) {
                    ForEach(0..<3, id: \.self) { i in
                        Circle()
                            .fill(i == introPageCurrentPage ? Color.white : Color(hex: "#3D3F3E"))
                            .frame(width: i == introPageCurrentPage ? 8 : 6, height: i == introPageCurrentPage ? 8 : 6)
                    }
                }

                Spacer()

                // Button
                Button(action: { onNext?() }) {
                    HStack(spacing: 4) {
                        Text(introPageButtonText)
                            .font(.appSectionHead)
                            .foregroundColor(.white)
                        if introPageShowArrow {
                            Image(systemName: "arrow.right")
                                .font(.appCardTitle)
                                .foregroundColor(.white)
                        }
                    }
                    .padding(.vertical, 16)
                    .padding(.horizontal, 58)
                    .background(purpleCyanGradient)
                    .clipShape(Capsule())
                }
                .buttonStyle(ScaleButtonStyle())
            }
            .padding(.horizontal, 24)
            .padding(.bottom, 40)
        }
        .background(onboardingBackground)
    }

    // MARK: - Login

    private var loginView: some View {
        VStack(spacing: 0) {
            Spacer()

            // Heading
            Text("Powering your\nprivacy with\nzk.money")
                    .font(.system(size: 40, weight: .medium))
                    .tracking(40 * -0.0375)
                    .foregroundStyle(titleGradient)
                    .multilineTextAlignment(.center)
                    .lineSpacing(2)

                Spacer()
                    .frame(height: 48)

                // Social buttons
                VStack(spacing: 0) {
                    socialButton(icon: "𝕏", label: "Sign in with X")

                    // Divider with "or"
                    HStack(spacing: 24) {
                        Rectangle().fill(Color(hex: "#2A2A2A")).frame(height: 1)
                        Text("or")
                            .font(.appBody)
                            .foregroundColor(Color(hex: "#B3B3B3"))
                        Rectangle().fill(Color(hex: "#2A2A2A")).frame(height: 1)
                    }
                    .padding(.vertical, 16)

                    socialButton(icon: "G", label: "Continue with Google")
                        .padding(.bottom, 12)

                    socialButton(icon: "", label: "Continue with Apple")
                }
                .padding(.horizontal, 24)

                Spacer()
                    .frame(height: 24)

                // Skip button
                Button(action: { onSkip?() }) {
                    Text("Skip")
                        .font(.appCardTitle)
                        .foregroundColor(.white)
                        .padding(.vertical, 12)
                        .padding(.horizontal, 32)
                }
                .buttonStyle(ScaleButtonStyle())

                Spacer()

                // Bottom text
                HStack(spacing: 0) {
                    Text("I'll connect my email later. ")
                        .font(.appCaption)
                        .foregroundColor(Color(hex: "#B3B3B3"))
                    Text("Skip for now")
                        .font(.appCaptionMedium)
                        .foregroundColor(Color(hex: "#B3B3B3"))
                }
                .padding(.bottom, 40)
        }
        .background(onboardingBackground)
    }

    private func socialButton(icon: String, label: String) -> some View {
        Button(action: {}) {
            HStack(spacing: 8) {
                if icon == "" {
                    Image(systemName: "apple.logo")
                        .font(.appSectionHead)
                        .foregroundColor(.white)
                } else {
                    Text(icon)
                        .font(.appCardTitle)
                        .foregroundColor(.white)
                        .frame(width: 20)
                }
                Text(label)
                    .font(.appCardTitle)
                    .foregroundColor(.white)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 16)
            .background(Color(hex: "#1A1A1A"))
            .overlay(
                Capsule()
                    .strokeBorder(Color(hex: "#2A2A2A"), lineWidth: 1)
            )
            .clipShape(Capsule())
        }
        .buttonStyle(ScaleButtonStyle())
    }

    // MARK: - Create Account

    private var createAccountView: some View {
        VStack(spacing: 0) {
            Spacer()

            Image("onboarding-shield", bundle: NativeUIBundle.bundle)
                .resizable()
                .aspectRatio(contentMode: .fit)
                .frame(height: 260)
                .clipped()
                .padding(.horizontal, 24)

            Spacer()
                .frame(height: 32)

            VStack(spacing: 12) {
                Text("Your wallet,\nyour rules")
                    .font(.appDisplay)
                    .tracking(32 * 0.0094)
                    .foregroundStyle(titleGradient)
                    .multilineTextAlignment(.center)
                    .lineSpacing(4)

                Text("Create a private wallet powered by\nzero-knowledge proofs. No email,\nno phone number required.")
                    .font(.appBody)
                    .foregroundColor(AppTheme.secondaryText)
                    .multilineTextAlignment(.center)
                    .lineSpacing(3)
            }
            .padding(.horizontal, 24)

            Spacer()
                .frame(height: 40)

            if viewModel.isCreating {
                VStack(spacing: 12) {
                    ProgressView()
                        .progressViewStyle(CircularProgressViewStyle(tint: .white))
                    if !viewModel.creationStatus.isEmpty {
                        Text(viewModel.creationStatus)
                            .font(.appBodyMedium)
                            .foregroundColor(AppTheme.secondaryText)
                            .multilineTextAlignment(.center)
                    }
                }
                .padding(.horizontal, 24)
                .padding(.bottom, 40)
            } else if !viewModel.creationError.isEmpty {
                VStack(spacing: 16) {
                    Text(viewModel.creationError)
                        .font(.appBody)
                        .foregroundColor(.red)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 24)

                    Button(action: { onCreateAccount?() }) {
                        Text("Try Again")
                            .font(.appSectionHead)
                            .foregroundColor(.white)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 16)
                            .background(purpleCyanGradient)
                            .clipShape(Capsule())
                    }
                    .buttonStyle(ScaleButtonStyle())
                    .padding(.horizontal, 24)
                }
                .padding(.bottom, 40)
            } else {
                Button(action: { onCreateAccount?() }) {
                    Text("Create Account")
                        .font(.appSectionHead)
                        .foregroundColor(.white)
                        .padding(.vertical, 16)
                        .padding(.horizontal, 58)
                        .background(purpleCyanGradient)
                        .clipShape(Capsule())
                }
                .buttonStyle(ScaleButtonStyle())
                .padding(.bottom, 40)
            }
        }
        .background(onboardingBackground)
    }

    // MARK: - Claim Tag

    private var claimTagView: some View {
        VStack(spacing: 0) {
            Spacer()

            Image("onboarding-diamond", bundle: NativeUIBundle.bundle)
                .resizable()
                .aspectRatio(contentMode: .fit)
                .frame(height: 240)
                .clipped()
                .padding(.horizontal, 24)

            Spacer()
                .frame(height: 24)

            Text("Claim your free\nzk.money @tag")
                .font(.appDisplay)
                .tracking(32 * 0.0094)
                .foregroundStyle(titleGradient)
                .multilineTextAlignment(.center)
                .lineSpacing(4)
                .padding(.horizontal, 24)

            Spacer()
                .frame(height: 24)

            // Tag input field
            HStack(spacing: 0) {
                Text("@")
                    .font(.appSectionHeadMedium)
                    .foregroundColor(Color(hex: "#B3B3B3"))

                TextField("choose your tag", text: Binding(
                    get: { viewModel.tagInput },
                    set: { newValue in
                        let lowered = newValue.lowercased()
                        onTagInputChanged?(lowered)
                    }
                ))
                .font(.appSectionHeadMedium)
                .foregroundColor(.white)
                .autocapitalization(.none)
                .disableAutocorrection(true)
                .textInputAutocapitalization(.never)
                .focused($isTagFieldFocused)

                Text(".zk.money")
                    .font(.appSectionHeadMedium)
                    .foregroundColor(Color(hex: "#B3B3B3"))
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 14)
            .background(Color(hex: "#1A1A1A"))
            .overlay(
                RoundedRectangle(cornerRadius: 12)
                    .strokeBorder(
                        !viewModel.tagError.isEmpty ? Color.red : Color(hex: "#2A2A2A"),
                        lineWidth: 1
                    )
            )
            .clipShape(RoundedRectangle(cornerRadius: 12))
            .padding(.horizontal, 24)

            // Error text
            if !viewModel.tagError.isEmpty {
                Text(viewModel.tagError)
                    .font(.appBodySmall)
                    .foregroundColor(.red)
                    .multilineTextAlignment(.leading)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 28)
                    .padding(.top, 8)
            }

            Spacer()

            VStack(spacing: 24) {
                Button(action: {
                    // Drop focus before navigating away so the keyboard
                    // dismisses with the screen transition.
                    isTagFieldFocused = false
                    onClaimTag?()
                }) {
                    HStack(spacing: 8) {
                        if viewModel.isRegistering {
                            ProgressView()
                                .progressViewStyle(CircularProgressViewStyle(tint: .white))
                        }
                        Text(viewModel.isRegistering ? "Claiming..." : "Claim tag")
                            .font(.appSectionHead)
                            .foregroundColor(.white)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 16)
                    .background(purpleCyanGradient)
                    .clipShape(Capsule())
                }
                .buttonStyle(ScaleButtonStyle())
                .disabled(viewModel.tagInput.count < 3 || viewModel.isRegistering)
                .opacity(viewModel.tagInput.count < 3 || viewModel.isRegistering ? 0.4 : 1.0)

                Button(action: {
                    isTagFieldFocused = false
                    onMaybeLater?()
                }) {
                    Text("Maybe later")
                        .font(.appCardTitleMedium)
                        .foregroundColor(Color(hex: "#B3B3B3"))
                }
                .buttonStyle(ScaleButtonStyle())
                .disabled(viewModel.isRegistering)
            }
            .padding(.horizontal, 24)
            .padding(.bottom, 40)
        }
        .background(onboardingBackground)
        .onAppear {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
                isTagFieldFocused = true
            }
        }
    }

    // MARK: - Shared Background

    private var onboardingBackground: some View {
        ZStack {
            AppTheme.surfaceDark
                .ignoresSafeArea()

            Ellipse()
                .fill(
                    RadialGradient(
                        colors: [
                            Color(hex: "#9907FF"),
                            Color(hex: "#8718FF"),
                            Color(hex: "#7529FF"),
                            Color(hex: "#2E6DFE"),
                            AppTheme.background,
                        ],
                        center: UnitPoint(x: 0.3, y: 0.36),
                        startRadius: 0,
                        endRadius: 365
                    )
                )
                .frame(width: 650, height: 729)
                .blur(radius: 130)
                .offset(x: -249, y: -254)
                .ignoresSafeArea()
        }
    }
}

// MARK: - Preview

#Preview("Splash") {
    let vm = OnboardingViewModel()
    vm.step = "splash"
    return OnboardingContentView(
        viewModel: vm,
        onNext: { print("next") },
        onSkip: { print("skip") },
        onCreateAccount: { print("create_account") },
        onClaimTag: { print("claim_tag") },
        onTagInputChanged: { v in print("tag_\(v)") },
        onMaybeLater: { print("maybe_later") }
    )
}

#Preview("Intro Page 1") {
    let vm = OnboardingViewModel()
    vm.step = "page1"
    return OnboardingContentView(
        viewModel: vm,
        onNext: { print("next") },
        onSkip: { print("skip") },
        onCreateAccount: { print("create_account") },
        onClaimTag: { print("claim_tag") },
        onTagInputChanged: { v in print("tag_\(v)") },
        onMaybeLater: { print("maybe_later") }
    )
}

#Preview("Login") {
    let vm = OnboardingViewModel()
    vm.step = "login"
    return OnboardingContentView(
        viewModel: vm,
        onNext: { print("next") },
        onSkip: { print("skip") },
        onCreateAccount: { print("create_account") },
        onClaimTag: { print("claim_tag") },
        onTagInputChanged: { v in print("tag_\(v)") },
        onMaybeLater: { print("maybe_later") }
    )
}

#Preview("Create Account") {
    let vm = OnboardingViewModel()
    vm.step = "createAccount"
    return OnboardingContentView(
        viewModel: vm,
        onNext: { print("next") },
        onSkip: { print("skip") },
        onCreateAccount: { print("create_account") },
        onClaimTag: { print("claim_tag") },
        onTagInputChanged: { v in print("tag_\(v)") },
        onMaybeLater: { print("maybe_later") }
    )
}

#Preview("Claim Tag") {
    let vm = OnboardingViewModel()
    vm.step = "claimTag"
    vm.tagInput = "honktheg00se"
    return OnboardingContentView(
        viewModel: vm,
        onNext: { print("next") },
        onSkip: { print("skip") },
        onCreateAccount: { print("create_account") },
        onClaimTag: { print("claim_tag") },
        onTagInputChanged: { v in print("tag_\(v)") },
        onMaybeLater: { print("maybe_later") }
    )
}
