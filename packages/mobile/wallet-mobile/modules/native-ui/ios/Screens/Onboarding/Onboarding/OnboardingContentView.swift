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
        ZStack(alignment: .top) {
            PurpleBlueGradientBackground()

            VStack(spacing: 32) {
                VStack(spacing: 24) {
                    ClaimTagHeroView()

                    VStack(spacing: 16) {
                        Text("Claim your free @tag")
                            .font(.appDisplay)
                            .tracking(0.3)
                            .foregroundStyle(titleGradient)
                            .multilineTextAlignment(.center)
                            .lineLimit(nil)
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity)

                        VStack(alignment: .leading, spacing: 8) {
                            Text("Payment tag")
                                .font(.scaledSen(14, weight: .medium, relativeTo: .body))
                                .foregroundColor(AppTheme.secondaryText)
                                .frame(maxWidth: .infinity, alignment: .leading)

                            tagInputField

                            if !viewModel.tagError.isEmpty {
                                Text(viewModel.tagError)
                                    .font(.appBodySmall)
                                    .foregroundColor(AppTheme.accentPink)
                                    .multilineTextAlignment(.leading)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                            }
                        }
                    }
                }
                .frame(maxWidth: .infinity)

                Spacer(minLength: 0)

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
                    .frame(height: 56)
                    .background(purpleCyanGradient)
                    .clipShape(Capsule())
                }
                .buttonStyle(ScaleButtonStyle())
                .disabled(viewModel.tagInput.count < 3 || viewModel.isRegistering)
                .opacity(viewModel.tagInput.count < 3 || viewModel.isRegistering ? 0.4 : 1.0)
                .frame(width: 354)
            }
            .padding(.horizontal, 24)
            .padding(.top, 64)
            .padding(.bottom, 40)

            // Top-right close button — skips the tag-claim step.
            HStack {
                Spacer()
                GlassCircleButton(action: {
                    isTagFieldFocused = false
                    onMaybeLater?()
                }, accessibilityLabel: "Close") {
                    Image(systemName: "xmark")
                        .font(.appBodySemibold)
                        .foregroundColor(.white)
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 13)
        }
        .colorScheme(.dark)
        .onAppear {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
                isTagFieldFocused = true
            }
        }
    }

    private var tagInputField: some View {
        let hasError = !viewModel.tagError.isEmpty
        let tagColor = hasError ? AppTheme.accentPink : AppTheme.primaryText

        return HStack(spacing: 0) {
            HStack(spacing: 4) {
                Text("@")
                    .font(.appCardTitleMedium)
                    .foregroundColor(tagColor)

                TextField("", text: Binding(
                    get: { viewModel.tagInput },
                    set: { newValue in onTagInputChanged?(newValue.lowercased()) }
                ))
                .font(.appCardTitleMedium)
                .foregroundColor(tagColor)
                .tint(AppTheme.cardGradientStart)
                .autocapitalization(.none)
                .disableAutocorrection(true)
                .textInputAutocapitalization(.never)
                .focused($isTagFieldFocused)
            }

            Spacer(minLength: 8)

            Text(".zk.money")
                .font(.appCardTitleMedium)
                .foregroundColor(AppTheme.secondaryText)
        }
        .padding(.vertical, 4)
        .padding(12)
        .background(hasError ? AppTheme.accentPink.opacity(0.1) : Color.white.opacity(0.05))
        .overlay(
            RoundedRectangle(cornerRadius: 12)
                .strokeBorder(hasError ? AppTheme.accentPink : Color.clear, lineWidth: 1)
        )
        .clipShape(RoundedRectangle(cornerRadius: 12))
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

// MARK: - Claim Tag Hero (glassy @ speech bubble)

/// The Figma claim-tag hero: a clear-glass speech bubble — a faintly lifted
/// translucent fill so the background gradient reads straight through it, a
/// bright top-left edge, and a white `@` glyph in its upper-left. Rendered as
/// SwiftUI shapes (rather than a flat asset). Natural size 261.858 × 104.805
/// (matches the Figma node, whose fill is `white` at 10% opacity).
private struct ClaimTagHeroView: View {
    var body: some View {
        ZStack(alignment: .topLeading) {
            // Clear glass: a faint white lift so the gradient shows through
            // (matches the Figma fill of white @ 10% — no heavy frosting).
            ClaimTagBubbleShape()
                .fill(Color.white.opacity(0.10))

            // Bright top-left → faint bottom-right glass edge.
            ClaimTagBubbleShape()
                .stroke(
                    LinearGradient(
                        colors: [Color.white.opacity(0.45), Color.white.opacity(0.08)],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    ),
                    lineWidth: 1
                )

            // White `@` glyph, upper-left (Figma offset within the bubble).
            ClaimTagAtShape()
                .stroke(
                    Color.white,
                    style: StrokeStyle(lineWidth: 3.2151, lineCap: .round, lineJoin: .round)
                )
                .frame(width: 39.7039, height: 41.0611)
                .offset(x: 21.7, y: 19.2)
        }
        .frame(width: 261.858, height: 104.805)
        .accessibilityHidden(true)
    }
}

/// Speech-bubble outline (rounded rect + bottom-right tail), transcribed from
/// the Figma vector. Coordinates are in the 261.858 × 104.805 design space and
/// scaled to fit whatever rect the shape is drawn into.
private struct ClaimTagBubbleShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 261.858
        let sy = rect.height / 104.805
        func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
            CGPoint(x: rect.minX + x * sx, y: rect.minY + y * sy)
        }
        var path = Path()
        path.move(to: p(0, 9.64532))
        path.addCurve(to: p(9.64539, 0), control1: p(0, 4.31837), control2: p(4.31844, 0))
        path.addLine(to: p(252.212, 0))
        path.addCurve(to: p(261.858, 9.64531), control1: p(257.539, 0), control2: p(261.858, 4.31835))
        path.addLine(to: p(261.858, 69.6768))
        path.addCurve(to: p(252.212, 79.3221), control1: p(261.858, 75.0038), control2: p(257.539, 79.3221))
        path.addLine(to: p(229.638, 79.3221))
        path.addCurve(to: p(226.511, 83.2843), control1: p(227.56, 79.3221), control2: p(226.028, 81.2634))
        path.addLine(to: p(230.046, 98.083))
        path.addCurve(to: p(225.476, 101.703), control1: p(230.681, 100.742), control2: p(227.919, 102.93))
        path.addLine(to: p(182.273, 80.0061))
        path.addCurve(to: p(179.387, 79.3221), control1: p(181.378, 79.5563), control2: p(180.39, 79.3221))
        path.addLine(to: p(9.6454, 79.3221))
        path.addCurve(to: p(0, 69.6768), control1: p(4.31844, 79.3221), control2: p(0, 75.0038))
        path.addLine(to: p(0, 9.64532))
        path.closeSubpath()
        return path
    }
}

/// The `@` glyph as two open stroke subpaths, transcribed from the Figma
/// vector. Design space 39.7039 × 41.0611.
private struct ClaimTagAtShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 39.7039
        let sy = rect.height / 41.0611
        func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
            CGPoint(x: rect.minX + x * sx, y: rect.minY + y * sy)
        }
        var path = Path()
        // Inner hook of the "a".
        path.move(to: p(26.2828, 15.4011))
        path.addCurve(to: p(19.7171, 11.4095), control1: p(24.8598, 13.3457), control2: p(22.2052, 11.6342))
        path.addCurve(to: p(13.0959, 14.2083), control1: p(17.2289, 11.1848), control2: p(14.627, 12.2333))
        path.addCurve(to: p(11.2707, 20.3718), control1: p(11.7589, 15.9337), control2: p(11.2929, 18.1916))
        path.addCurve(to: p(13.3816, 27.4868), control1: p(11.2457, 22.8933), control2: p(11.8116, 25.5118))
        path.addCurve(to: p(20.086, 29.9111), control1: p(14.9516, 29.4618), control2: p(17.6173, 30.4298))
        path.addCurve(to: p(26.2828, 22.126), control1: p(25.6087, 28.7461), control2: p(25.9194, 23.99))
        // Outer ring + stem.
        path.move(to: p(27.6367, 12.8279))
        path.addCurve(to: p(26.5436, 23.5202), control1: p(25.7994, 17.9314), control2: p(25.9667, 20.0779))
        path.addCurve(to: p(29.4201, 28.81), control1: p(26.8876, 25.5701), control2: p(27.6005, 27.8031))
        path.addCurve(to: p(34.8402, 28.0194), control1: p(31.1177, 29.7503), control2: p(33.3534, 29.2677))
        path.addCurve(to: p(37.6307, 23.0182), control1: p(36.327, 26.7712), control2: p(37.1675, 24.9044))
        path.addCurve(to: p(33.1121, 6.86046), control1: p(39.026, 17.3429), control2: p(37.2174, 11.0157))
        path.addCurve(to: p(17.0154, 1.9119), control1: p(29.0013, 2.70245), control2: p(22.7573, 0.82178))
        path.addCurve(to: p(3.66487, 12.2667), control1: p(11.2736, 3.00203), control2: p(6.1863, 6.99361))
        path.addCurve(to: p(2.88542, 28.8599), control1: p(1.14344, 17.5398), control2: p(1.00752, 23.3288))
        path.addCurve(to: p(29.0318, 38.0719), control1: p(7.03788, 41.0926), control2: p(22.7074, 40.438))
        return path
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

#Preview("Claim Tag — Error") {
    let vm = OnboardingViewModel()
    vm.step = "claimTag"
    vm.tagInput = "mary"
    vm.tagError = "Tag already taken, choose another"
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
