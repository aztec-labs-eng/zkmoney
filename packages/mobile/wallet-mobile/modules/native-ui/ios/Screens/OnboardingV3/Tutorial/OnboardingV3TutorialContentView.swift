import SwiftUI

private struct OnboardingV3Slide {
    let title: String
    let body: String
}

/// Post-onboarding tutorial carousel (Figma 7006:11992 / 7006:12034 / 7006:12068).
/// The active indicator pill fills over 5s then auto-advances; any manual
/// navigation (swipe, indicator tap, Next button) permanently disables
/// auto-advance. The last slide never auto-exits — only "Get started!" does.
struct OnboardingV3TutorialContentView: View {
    @ObservedObject var viewModel: OnboardingV3TutorialViewModel
    var onComplete: (() -> Void)?

    @State private var index: Int = 0
    @State private var progress: Double = 0
    @State private var autoAdvanceEnabled: Bool = true

    private let slideDuration: Double = 5.0
    private let timer = Timer.publish(every: 1.0 / 30.0, on: .main, in: .common).autoconnect()

    private let slides: [OnboardingV3Slide] = [
        OnboardingV3Slide(
            title: "The first private\nspending account",
            body: "Only you can see your balance and transactions. Not the blockchain, not anyone."
        ),
        OnboardingV3Slide(
            title: "You own and\ncontrol your assets",
            body: "Full ownership of your funds. No freezes, no limits, no permission needed."
        ),
        OnboardingV3Slide(
            title: "Get your first\nfunds in",
            body: "The fastest way to get started, ask a friend or receive from a wallet you already have."
        ),
    ]

    private var isLast: Bool { index == slides.count - 1 }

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
                    VStack(spacing: 12) {
                        Image("onboarding-v3-lock", bundle: NativeUIBundle.bundle)
                            .resizable()
                            .aspectRatio(contentMode: .fit)
                            .frame(width: 268)

                        VStack(spacing: 12) {
                            Text(slides[index].title)
                                .font(.scaledSen(38, weight: .semibold, relativeTo: .largeTitle))
                                .tracking(0.3)
                                .foregroundStyle(titleGradient)
                                .multilineTextAlignment(.center)
                                .lineSpacing(2)
                                .fixedSize(horizontal: false, vertical: true)

                            Text(slides[index].body)
                                .font(.scaledSen(18, weight: .regular, relativeTo: .body))
                                .foregroundColor(AppTheme.secondaryText)
                                .multilineTextAlignment(.center)
                                .fixedSize(horizontal: false, vertical: true)
                                .padding(.horizontal, 24)
                        }
                        .id(index)
                        .transition(.opacity)
                    }

                    indicators
                }

                Spacer(minLength: 0)

                VStack(spacing: 24) {
                    PrimaryGradientButton(
                        title: isLast ? "Get started!" : "Next",
                        trailingIcon: isLast ? nil : "arrow.right"
                    ) {
                        if isLast {
                            onComplete?()
                        } else {
                            manualGo(to: index + 1)
                        }
                    }

                    if !isLast {
                        Button(action: { onComplete?() }) {
                            Text("Skip")
                                .font(.scaledSen(12, weight: .regular, relativeTo: .caption))
                                .foregroundColor(Color(hex: "#FDFDFD"))
                                .padding(.vertical, 4)
                        }
                    }
                }
                .frame(width: 354)
            }
            .padding(.horizontal, 24)
            .padding(.bottom, 32)
        }
        .contentShape(Rectangle())
        .gesture(
            DragGesture(minimumDistance: 30)
                .onEnded { value in
                    if value.translation.width < -40 {
                        manualGo(to: index + 1)
                    } else if value.translation.width > 40 {
                        manualGo(to: index - 1)
                    }
                }
        )
        .onReceive(timer) { _ in tick() }
        .animation(.easeInOut(duration: 0.2), value: index)
        .colorScheme(.dark)
    }

    private var indicators: some View {
        HStack(spacing: 16) {
            ForEach(slides.indices, id: \.self) { i in
                IndicatorPill(fill: fillAmount(for: i))
                    .contentShape(Rectangle())
                    .onTapGesture { manualGo(to: i) }
            }
        }
        .frame(width: 168, height: 8)
    }

    private func fillAmount(for i: Int) -> Double {
        if i < index { return 1 }
        if i > index { return 0 }
        return autoAdvanceEnabled ? progress : 1
    }

    private func tick() {
        guard autoAdvanceEnabled else { return }
        progress += (1.0 / 30.0) / slideDuration
        if progress >= 1 {
            if isLast {
                progress = 1
            } else {
                progress = 0
                index += 1
            }
        }
    }

    /// Any manual navigation disables auto-advance for good — even an
    /// out-of-range target (e.g. swiping back on the first slide).
    private func manualGo(to target: Int) {
        autoAdvanceEnabled = false
        progress = 0
        guard target >= 0, target < slides.count, target != index else { return }
        index = target
    }
}

private struct IndicatorPill: View {
    let fill: Double

    var body: some View {
        GeometryReader { geo in
            ZStack(alignment: .leading) {
                Capsule().fill(Color(hex: "#FDFDFD").opacity(0.25))
                Capsule()
                    .fill(Color(hex: "#FDFDFD"))
                    .frame(width: geo.size.width * max(0, min(1, fill)))
            }
        }
        .frame(height: 8)
    }
}

// MARK: - Previews

#Preview {
    OnboardingV3TutorialContentView(
        viewModel: OnboardingV3TutorialViewModel(),
        onComplete: { print("complete") }
    )
}
