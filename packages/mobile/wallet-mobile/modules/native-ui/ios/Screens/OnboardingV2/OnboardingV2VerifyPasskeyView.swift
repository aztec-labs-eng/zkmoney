import SwiftUI

// MARK: - Verify Waitlist Spot

final class OnboardingV2VerifyViewModel: ObservableObject {
    @Published var isLoading: Bool = false
}

struct OnboardingV2VerifyPasskeyView: View {
    @ObservedObject var viewModel: OnboardingV2VerifyViewModel
    var onUsePasskey: (() -> Void)?
    var onExit: (() -> Void)?

    private let titleGradient = LinearGradient(
        colors: [Color.white, Color(hex: "#DEDEDE")],
        startPoint: .topLeading,
        endPoint: .bottomTrailing
    )

    var body: some View {
        ZStack(alignment: .top) {
            RadialPurpleBackground()

            VStack(spacing: 32) {
                VStack(spacing: 24) {
                    Image("onboarding-v2-verify-hero", bundle: NativeUIBundle.bundle)
                        .resizable()
                        .aspectRatio(242.0 / 197.0, contentMode: .fit)
                        .frame(width: 242)

                    VStack(spacing: 12) {
                        Text("Verify your\nwaitlist spot")
                            .font(.system(size: 38, weight: .semibold))
                            .tracking(0.3)
                            .foregroundStyle(titleGradient)
                            .multilineTextAlignment(.center)
                            .lineSpacing(2)
                            .lineLimit(nil)
                            .fixedSize(horizontal: false, vertical: true)

                        Text("Use the passkey you saved when you claimed your @tag confirm it's you and create an account.")
                            .font(.system(size: 18))
                            .foregroundColor(Color(hex: "#C2BFBF"))
                            .multilineTextAlignment(.center)
                            .lineLimit(nil)
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: 330)
                    }

                    BulletPanel()
                        .padding(.top, 4)
                }
                .frame(maxWidth: .infinity)

                Spacer(minLength: 0)

                PrimaryGradientButton(title: "Use passkey", isLoading: viewModel.isLoading) {
                    onUsePasskey?()
                }
                .frame(width: 354)
            }
            .padding(.horizontal, 24)
            .padding(.top, 64)
            .padding(.bottom, 40)

            // Top-right close button overlay
            HStack {
                Spacer()
                GlassCircleButton(action: { onExit?() }, accessibilityLabel: "Close") {
                    Image(systemName: "xmark")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundColor(.white)
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 13)
        }
        .colorScheme(.dark)
    }

}

// MARK: - Bullet Panel

private struct BulletPanel: View {
    private struct Bullet: Identifiable {
        let id = UUID()
        let icon: String
        let copy: String
    }

    private let bullets: [Bullet] = [
        Bullet(icon: "onboarding-v2-bullet-key", copy: "Use this passkey to enter zkMoney. Nothing to remember, nothing to lose."),
        Bullet(icon: "onboarding-v2-bullet-lock", copy: "Passkeys can't be phished or stolen the way passwords can."),
        Bullet(icon: "onboarding-v2-bullet-shield", copy: "Built for self-custody. Only you can access your account."),
    ]

    var body: some View {
        VStack(spacing: 12) {
            ForEach(bullets) { bullet in
                HStack(spacing: 16) {
                    Image(bullet.icon, bundle: NativeUIBundle.bundle)
                        .resizable()
                        .aspectRatio(contentMode: .fit)
                        .frame(width: 24, height: 24)

                    Text(bullet.copy)
                        .font(.system(size: 12, weight: .medium))
                        .foregroundColor(Color(hex: "#FDFDFD"))
                        .lineLimit(nil)
                        .fixedSize(horizontal: false, vertical: true)

                    Spacer(minLength: 0)
                }
                .padding(.vertical, 4)
            }
        }
        .padding(24)
        .frame(maxWidth: .infinity)
        .background(Color(hex: "#181818"))
        .clipShape(RoundedRectangle(cornerRadius: 24))
    }
}

// MARK: - Preview

#Preview {
    OnboardingV2VerifyPasskeyView(
        viewModel: OnboardingV2VerifyViewModel(),
        onUsePasskey: { print("use passkey") },
        onExit: { print("exit") }
    )
}
