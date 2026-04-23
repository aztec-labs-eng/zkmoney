import SwiftUI

struct StorySlide: Identifiable {
    let id = UUID()
    let imageName: String
    let title: String
    let body: String
}

extension StorySlide {
    static let onboardingReel: [StorySlide] = [
        StorySlide(
            imageName: "story-onboarding-1",
            title: "The first private\nspending account",
            body: "Balances and transactions visible only to you not the blockchain, not strangers, not anyone."
        ),
        StorySlide(
            imageName: "story-onboarding-2",
            title: "You own and\ncontrol your assets",
            body: "Full ownership of your funds. No freezes, no limits, no permission needed."
        ),
        StorySlide(
            imageName: "story-onboarding-3",
            title: "Pay anyone\nprivately",
            body: "Send funds to friends, receive salary, split bills, all without exposing your financial life."
        ),
    ]
}

struct StoryReelView: View {
    let slides: [StorySlide]
    var isActive: Bool = true
    var onExit: (() -> Void)?
    var onComplete: (() -> Void)?

    @State private var index: Int = 0
    @State private var progress: Double = 0
    @State private var isPaused: Bool = false
    @Environment(\.scenePhase) private var scenePhase

    private let slideDuration: Double = 5.0
    private let tickInterval: Double = 1.0 / 60.0
    private let timer = Timer.publish(every: 1.0 / 60.0, on: .main, in: .common).autoconnect()

    private let titleGradient = LinearGradient(
        colors: [.white, Color(hex: "#DEDEDE")],
        startPoint: .topLeading,
        endPoint: .bottomTrailing
    )

    var body: some View {
        ZStack(alignment: .top) {
            StoryReelBackground()

            VStack(spacing: 24) {
                progressBars
                    .padding(.horizontal, 24)

                heroImage

                titleBlock

                Spacer(minLength: 0)
            }
            .padding(.top, 96)
            .padding(.bottom, 40)
            .frame(maxWidth: 402)

            HStack(spacing: 0) {
                tapZone(action: goPrevious)
                tapZone(action: goNext)
            }
            .simultaneousGesture(
                LongPressGesture(minimumDuration: 0.2)
                    .onChanged { _ in isPaused = true }
                    .onEnded { _ in isPaused = false }
            )

            HStack {
                Spacer()
                GlassCircleButton(action: { onExit?() }, accessibilityLabel: "Close") {
                    Image(systemName: "xmark")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundColor(.white)
                }
                .accessibilityIdentifier("story-close")
            }
            .padding(.horizontal, 16)
            .padding(.top, 13)
        }
        .colorScheme(.dark)
        .onReceive(timer) { _ in tick() }
        .onChange(of: isActive) { newValue in
            if newValue {
                index = 0
                progress = 0
            }
        }
        .onChange(of: scenePhase) { _ in
            // Timer pause is implicit in tick() guard; no reset on background.
        }
    }

    private var progressBars: some View {
        HStack(spacing: 24) {
            ForEach(slides.indices, id: \.self) { i in
                ProgressBar(fill: fillAmount(for: i))
            }
        }
    }

    private var heroImage: some View {
        Image(slides[index].imageName, bundle: NativeUIBundle.bundle)
            .resizable()
            .aspectRatio(contentMode: .fit)
            .frame(maxWidth: .infinity, maxHeight: 380)
            .padding(.horizontal, 48)
            .id(slides[index].id)
            .transition(.opacity)
    }

    private var titleBlock: some View {
        VStack(spacing: 12) {
            Text(slides[index].title)
                .font(.system(size: 38, weight: .semibold))
                .tracking(0.3)
                .foregroundStyle(titleGradient)
                .multilineTextAlignment(.center)
                .lineSpacing(2)
                .fixedSize(horizontal: false, vertical: true)

            Text(slides[index].body)
                .font(.system(size: 18))
                .foregroundColor(Color(hex: "#C2BFBF"))
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 24)
                .padding(.vertical, 4)
        }
        .padding(.horizontal, 24)
        .id(slides[index].id)
        .transition(.opacity)
    }

    private func tapZone(action: @escaping () -> Void) -> some View {
        Color.clear
            .contentShape(Rectangle())
            .onTapGesture(perform: action)
    }

    private func fillAmount(for i: Int) -> Double {
        if i < index { return 1 }
        if i == index { return progress }
        return 0
    }

    private func tick() {
        guard isActive, !isPaused, scenePhase == .active else { return }
        progress += tickInterval / slideDuration
        if progress >= 1 {
            progress = 0
            advance()
        }
    }

    private func goNext() {
        progress = 0
        advance()
    }

    private func goPrevious() {
        progress = 0
        withAnimation(.easeInOut(duration: 0.2)) {
            index = max(0, index - 1)
        }
    }

    private func advance() {
        if index + 1 >= slides.count {
            onComplete?()
            return
        }
        withAnimation(.easeInOut(duration: 0.2)) {
            index += 1
        }
    }
}

private struct ProgressBar: View {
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

struct StoryReelBackground: View {
    var body: some View {
        ZStack {
            Color(hex: "#070707").ignoresSafeArea()

            RadialGradient(
                gradient: Gradient(stops: [
                    .init(color: Color(hex: "#9907FF"), location: 0.0),
                    .init(color: Color(hex: "#7529FF"), location: 0.35),
                    .init(color: Color(hex: "#2E6DFE"), location: 0.6),
                    .init(color: Color(hex: "#181818").opacity(0.7), location: 0.85),
                    .init(color: Color(hex: "#070707"), location: 1.0),
                ]),
                center: UnitPoint(x: 0.15, y: 0.05),
                startRadius: 0,
                endRadius: 560
            )
            .ignoresSafeArea()
        }
    }
}
