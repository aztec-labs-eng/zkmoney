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

    private let purpleCyanGradient = LinearGradient(
        colors: [Color(hex: "#A000FF"), Color(hex: "#0099FF")],
        startPoint: .leading,
        endPoint: .trailing
    )

    private let titleGradient = LinearGradient(
        colors: [Color.white, Color(hex: "#DEDEDE")],
        startPoint: .topLeading,
        endPoint: .bottomTrailing
    )

    var body: some View {
        ZStack {
            switch viewModel.step {
            case "splash":
                splashView
            case "page1":
                onboardingPage(
                    imageName: "onboarding-shield",
                    title: "The first private\nspending account",
                    description: "Balances and transactions visible only to you — not the blockchain, not strangers, not anyone.",
                    buttonText: "Next",
                    showArrow: true,
                    currentPage: 0
                )
            case "page2":
                onboardingPage(
                    imageName: "onboarding-coin",
                    title: "You own your assets,\nnot the bank",
                    description: "Full ownership of your funds. No freezes, no limits, no permission needed.",
                    buttonText: "Next",
                    showArrow: true,
                    currentPage: 1
                )
            case "page3":
                onboardingPage(
                    imageName: "onboarding-safe",
                    title: "Pay anyone and\nanywhere, privately",
                    description: "Send to friends, receive salary, split bills without exposing your financial life.",
                    buttonText: "Let's go",
                    showArrow: false,
                    currentPage: 2
                )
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
        .animation(.easeInOut(duration: 0.3), value: viewModel.step)
    }

    // MARK: - Splash

    private var splashView: some View {
        ZStack {
            purpleCyanGradient
                .ignoresSafeArea()

            Text("zk.money")
                .font(.system(size: 50, weight: .light))
                .tracking(50 * 0.06)
                .foregroundStyle(titleGradient)
        }
        .onAppear {
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) {
                onNext?()
            }
        }
    }

    // MARK: - Onboarding Page (shared layout)

    private func onboardingPage(
        imageName: String,
        title: String,
        description: String,
        buttonText: String,
        showArrow: Bool,
        currentPage: Int
    ) -> some View {
        VStack(spacing: 0) {
            Spacer()

            // Illustration
            Image(imageName, bundle: NativeUIBundle.bundle)
                .resizable()
                .aspectRatio(contentMode: .fit)
                .frame(height: 280)
                .clipped()
                .padding(.horizontal, 24)

            Spacer()
                .frame(height: 24)

            // Title + Description
            VStack(alignment: .leading, spacing: 4) {
                Text(title)
                    .font(.system(size: 32, weight: .semibold))
                    .tracking(32 * 0.0094)
                    .foregroundStyle(titleGradient)
                    .lineSpacing(4)

                Text(description)
                    .font(.system(size: 14))
                    .foregroundColor(Color(hex: "#C2BFBF"))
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
                            .fill(i == currentPage ? Color.white : Color(hex: "#3D3F3E"))
                            .frame(width: i == currentPage ? 8 : 6, height: i == currentPage ? 8 : 6)
                    }
                }

                Spacer()

                // Button
                Button(action: { onNext?() }) {
                    HStack(spacing: 4) {
                        Text(buttonText)
                            .font(.system(size: 18, weight: .semibold))
                            .foregroundColor(.white)
                        if showArrow {
                            Image(systemName: "arrow.right")
                                .font(.system(size: 16, weight: .semibold))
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
                            .font(.system(size: 14))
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
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundColor(.white)
                        .padding(.vertical, 12)
                        .padding(.horizontal, 32)
                }
                .buttonStyle(ScaleButtonStyle())

                Spacer()

                // Bottom text
                HStack(spacing: 0) {
                    Text("I'll connect my email later. ")
                        .font(.system(size: 12))
                        .foregroundColor(Color(hex: "#B3B3B3"))
                    Text("Skip for now")
                        .font(.system(size: 12, weight: .bold))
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
                        .font(.system(size: 18, weight: .semibold))
                        .foregroundColor(.white)
                } else {
                    Text(icon)
                        .font(.system(size: 16, weight: .bold))
                        .foregroundColor(.white)
                        .frame(width: 20)
                }
                Text(label)
                    .font(.system(size: 16, weight: .semibold))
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
                    .font(.system(size: 32, weight: .semibold))
                    .tracking(32 * 0.0094)
                    .foregroundStyle(titleGradient)
                    .multilineTextAlignment(.center)
                    .lineSpacing(4)

                Text("Create a private wallet powered by\nzero-knowledge proofs. No email,\nno phone number required.")
                    .font(.system(size: 14))
                    .foregroundColor(Color(hex: "#C2BFBF"))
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
                            .font(.system(size: 14, weight: .medium))
                            .foregroundColor(Color(hex: "#C2BFBF"))
                            .multilineTextAlignment(.center)
                    }
                }
                .padding(.horizontal, 24)
                .padding(.bottom, 40)
            } else if !viewModel.creationError.isEmpty {
                VStack(spacing: 16) {
                    Text(viewModel.creationError)
                        .font(.system(size: 14))
                        .foregroundColor(.red)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 24)

                    Button(action: { onCreateAccount?() }) {
                        Text("Try Again")
                            .font(.system(size: 18, weight: .semibold))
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
                        .font(.system(size: 18, weight: .semibold))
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
                .font(.system(size: 32, weight: .semibold))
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
                    .font(.system(size: 18, weight: .medium))
                    .foregroundColor(Color(hex: "#B3B3B3"))

                TextField("choose your tag", text: Binding(
                    get: { viewModel.tagInput },
                    set: { newValue in
                        let lowered = newValue.lowercased()
                        onTagInputChanged?(lowered)
                    }
                ))
                .font(.system(size: 18, weight: .medium))
                .foregroundColor(.white)
                .autocapitalization(.none)
                .disableAutocorrection(true)
                .textInputAutocapitalization(.never)

                Text(".zkmoney")
                    .font(.system(size: 18, weight: .medium))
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
                    .font(.system(size: 13))
                    .foregroundColor(.red)
                    .multilineTextAlignment(.leading)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 28)
                    .padding(.top, 8)
            }

            Spacer()

            VStack(spacing: 24) {
                Button(action: { onClaimTag?() }) {
                    HStack(spacing: 8) {
                        if viewModel.isRegistering {
                            ProgressView()
                                .progressViewStyle(CircularProgressViewStyle(tint: .white))
                        }
                        Text(viewModel.isRegistering ? "Claiming..." : "Claim tag")
                            .font(.system(size: 18, weight: .semibold))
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

                Button(action: { onMaybeLater?() }) {
                    Text("Maybe later")
                        .font(.system(size: 16, weight: .medium))
                        .foregroundColor(Color(hex: "#B3B3B3"))
                }
                .buttonStyle(ScaleButtonStyle())
                .disabled(viewModel.isRegistering)
            }
            .padding(.horizontal, 24)
            .padding(.bottom, 40)
        }
        .background(onboardingBackground)
    }

    // MARK: - Shared Background

    private var onboardingBackground: some View {
        ZStack {
            Color(hex: "#070707")
                .ignoresSafeArea()

            Ellipse()
                .fill(
                    RadialGradient(
                        colors: [
                            Color(hex: "#9907FF"),
                            Color(hex: "#8718FF"),
                            Color(hex: "#7529FF"),
                            Color(hex: "#2E6DFE"),
                            Color(hex: "#181818"),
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
