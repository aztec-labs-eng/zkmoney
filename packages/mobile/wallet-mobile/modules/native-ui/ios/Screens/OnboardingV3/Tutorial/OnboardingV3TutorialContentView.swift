import SwiftUI

private struct OnboardingV3Slide {
    let imageName: String
    let title: String
}

/// Post-onboarding tutorial carousel (Figma 7227:1366 / 7006:11992 / 7006:12034).
/// The active indicator pill fills over 5s then auto-advances; any manual
/// navigation (swipe, indicator tap, Next button) permanently disables
/// auto-advance. The last slide never auto-exits — only "Let's go!" does.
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
            imageName: "onboarding-v3-shield",
            title: "Your @tag is public, but not your money"
        ),
        OnboardingV3Slide(
            imageName: "onboarding-v3-lock",
            title: "Privacy by default in every payment"
        ),
        OnboardingV3Slide(
            imageName: "onboarding-v3-lock",
            title: "Privacy by default in every payment"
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
                    // `.id(index)` + `.transition` wrap the image AND the text so
                    // both crossfade together on slide changes — slides now use
                    // distinct images (shield vs lock), so a swap that skipped the
                    // image would hard-cut it while the text faded.
                    VStack(spacing: 12) {
                        Image(slides[index].imageName, bundle: NativeUIBundle.bundle)
                            .resizable()
                            .aspectRatio(contentMode: .fit)
                            .frame(width: 268)

                        VStack(spacing: 12) {
                            Text(slides[index].title)
                                .font(.scaledSen(32, weight: .semibold, relativeTo: .largeTitle))
                                .tracking(0.3)
                                .foregroundStyle(titleGradient)
                                .multilineTextAlignment(.center)
                                .lineSpacing(2)
                                .fixedSize(horizontal: false, vertical: true)

                            bodyText(for: index)
                                .font(.scaledSen(18, weight: .regular, relativeTo: .body))
                                .multilineTextAlignment(.center)
                                .fixedSize(horizontal: false, vertical: true)
                                .padding(.horizontal, 12)
                        }
                    }
                    .id(index)
                    .transition(.opacity)

                    indicators
                }

                Spacer(minLength: 0)

                PrimaryGradientButton(
                    title: isLast ? "Let's go!" : "Next",
                    trailingIcon: isLast ? nil : "arrow.right"
                ) {
                    if isLast {
                        onComplete?()
                    } else {
                        manualGo(to: index + 1)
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

    /// Slide bodies. The first names the user's public address with the
    /// "@<tag>.zk.money" run emphasized in white; the rest are plain secondary
    /// text. Built as concatenated `Text` so the mid-sentence emphasis flows
    /// with wrapping.
    private func bodyText(for i: Int) -> Text {
        switch i {
        case 0:
            return Text("Anyone can send to ").foregroundColor(AppTheme.secondaryText)
                + Text("@\(viewModel.usertag).zk.money").foregroundColor(.white)
                + Text(", but no one can see the amount, or who sent it.")
                    .foregroundColor(AppTheme.secondaryText)
        case 1:
            return Text("We guarantee full privacy by generating a fresh address for each new payment.")
                .foregroundColor(AppTheme.secondaryText)
        default:
            return Text("Only you and the sender can see a transaction. Not the blockchain. Not us.")
                .foregroundColor(AppTheme.secondaryText)
        }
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

#Preview("Default") {
    let vm = OnboardingV3TutorialViewModel()
    vm.usertag = "honktheg00se"
    return OnboardingV3TutorialContentView(
        viewModel: vm,
        onComplete: { print("complete") }
    )
}
