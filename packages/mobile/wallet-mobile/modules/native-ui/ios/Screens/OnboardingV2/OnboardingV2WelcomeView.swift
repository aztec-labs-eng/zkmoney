import SwiftUI

// MARK: - ViewModel

final class OnboardingV2WelcomeViewModel: ObservableObject {
    @Published var handle: String = ""
    @Published var displayName: String = ""
}

// MARK: - Welcome

struct OnboardingV2WelcomeView: View {
    @ObservedObject var viewModel: OnboardingV2WelcomeViewModel
    var onContinue: (() -> Void)?
    var onExit: (() -> Void)?

    var body: some View {
        ZStack(alignment: .top) {
            PurpleBlueGradientBackground()
                .ignoresSafeArea()

            VStack(spacing: 32) {
                Spacer(minLength: 0)

                VStack(spacing: 40) {
                    VStack(spacing: 10) {
                        Text("Waitlist · Early Access")
                            .font(.appBody)
                            .foregroundColor(AppTheme.secondaryText)

                        Text("Welcome\nto zk.money!")
                            .font(.system(size: 40, weight: .regular))
                            .tracking(-1)
                            .foregroundStyle(AppTheme.titleTextGradient)
                            .multilineTextAlignment(.center)
                            .lineSpacing(4)
                    }

                    VStack(spacing: 12) {
                        avatar

                        VStack(spacing: 2) {
                            Text("@\(viewModel.handle)")
                                .font(.appDisplay)
                                .tracking(0.3)
                                .foregroundStyle(AppTheme.titleTextGradient)
                                .multilineTextAlignment(.center)

                            Text(".zk.money")
                                .font(.appSectionHeadMedium)
                                .tracking(-0.198)
                                .foregroundColor(AppTheme.secondaryText)
                        }
                    }
                }
                .frame(maxWidth: .infinity)

                Spacer(minLength: 0)

                PrimaryGradientButton(
                    title: "Let's go",
                    trailingIcon: "arrow.right"
                ) { onContinue?() }
                    .frame(width: 354)
            }
            .padding(.horizontal, 24)
            .padding(.top, 64)
            .padding(.bottom, 40)

            HStack {
                Spacer()
                GlassCircleButton(action: { onExit?() }, accessibilityLabel: "Close") {
                    Image(systemName: "xmark")
                        .font(.appBodySemibold)
                        .foregroundColor(.white)
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 13)
        }
        .colorScheme(.dark)
    }

    // MARK: - Avatar

    private var avatar: some View {
        ZStack {
            Circle()
                .strokeBorder(
                    LinearGradient(
                        colors: [AppTheme.cardGradientStart, AppTheme.cardGradientEnd],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    ),
                    lineWidth: 4
                )
                .frame(width: 180, height: 180)

            Image(systemName: "person.crop.circle.fill")
                .resizable()
                .scaledToFit()
                .foregroundColor(Color.white.opacity(0.25))
                .frame(width: 166, height: 166)
                .clipShape(Circle())

            Image("onboarding-v2-welcome-avatar", bundle: NativeUIBundle.bundle)
                .resizable()
                .scaledToFill()
                .frame(width: 166, height: 166)
                .clipShape(Circle())
        }
    }
}

// MARK: - Preview

#Preview {
    let vm = OnboardingV2WelcomeViewModel()
    vm.handle = "honktheg00se"
    vm.displayName = "Honk"
    return OnboardingV2WelcomeView(
        viewModel: vm,
        onContinue: { print("continue") },
        onExit: { print("exit") }
    )
}
