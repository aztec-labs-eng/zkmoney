import SwiftUI

/// Boot / unlock loading screen shown between native launch and authenticated home.
///
/// Uses `RadialPurpleBackground(anchor: .bottom)` — the same purple→cyan radial
/// glow as the V2 onboarding screens, but flipped so the bright pool sits under
/// the foot of the canvas. The wordmark + tagline read on the darker upper half;
/// the glow rises from underneath, anchoring the progress bar.
///
/// When `errorMessage` is non-empty an inline error block + Reset App CTA replaces the
/// tagline — used by PXEInitializer's failure branch. Otherwise the screen is purely
/// decorative; the brand stays put while PXE init + Face ID + account context resolve
/// underneath.
struct BootLoadingContentView: View {
    @ObservedObject var viewModel: BootLoadingViewModel
    var onResetTap: (() -> Void)?
    var onDismissComplete: (() -> Void)?

    private let titleGradient = LinearGradient(
        colors: [Color.white, Color(hex: "#DEDEDE")],
        startPoint: .topLeading,
        endPoint: .bottomTrailing
    )

    private let dismissDuration: TimeInterval = 0.6

    @State private var backgroundScale: CGFloat = 1.0
    @State private var viewOpacity: Double = 1.0
    @State private var dismissTriggered: Bool = false

    private var hasError: Bool { !viewModel.errorMessage.isEmpty }
    private var hasStage: Bool { !viewModel.loadingStage.isEmpty }

    var body: some View {
        ZStack {
            RadialPurpleBackground(anchor: .bottom)
                .scaleEffect(backgroundScale, anchor: .bottom)

            VStack(spacing: 10) {
                Text("zk.money")
                    .font(.scaledSen(65, weight: .regular, relativeTo: .largeTitle))
                    .tracking(-1.8)
                    .foregroundStyle(titleGradient)

                if hasError {
                    errorBlock
                } else {
                    Text("Private money made simple")
                        .font(.scaledSen(20, weight: .regular, relativeTo: .title3))
                        .foregroundColor(AppTheme.secondaryText)
                        .multilineTextAlignment(.center)
                }
            }
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            .padding(.horizontal, 24)

            if !hasError && hasStage {
                progressBlock
                    .frame(maxHeight: .infinity, alignment: .bottom)
                    .padding(.bottom, 80)
                    .transition(.opacity)
            }
        }
        .opacity(viewOpacity)
        .colorScheme(.dark)
        .animation(.easeInOut(duration: 0.25), value: viewModel.loadingStage)
        .accessibilityElement(children: hasError ? .contain : .ignore)
        .accessibilityLabel(hasError ? "" : viewModel.loadingStage)
        .onChange(of: viewModel.isDismissing) { newValue in
            guard newValue, !dismissTriggered else { return }
            dismissTriggered = true
            withAnimation(.easeOut(duration: dismissDuration)) {
                backgroundScale = 1.6
                viewOpacity = 0
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + dismissDuration) {
                onDismissComplete?()
            }
        }
    }

    /// Indeterminate progress bar + dim stage label anchored near the bottom
    /// of the screen, well clear of the centered wordmark + tagline. The
    /// label fades in/out as PXEInitializer / BootOverlay swap stages; the
    /// bar's traveling highlight provides continuous motion so the user sees
    /// the app is still alive even when the stage label hasn't changed.
    private var progressBlock: some View {
        VStack(spacing: 14) {
            IndeterminateProgressBar()

            Text(viewModel.loadingStage)
                .font(.appBody)
                .foregroundColor(AppTheme.secondaryText)
                .multilineTextAlignment(.center)
        }
    }

    private var errorBlock: some View {
        VStack(spacing: 20) {
            Text("Failed to initialize wallet")
                .font(.appSectionHead)
                .foregroundColor(AppTheme.accentPink)
                .multilineTextAlignment(.center)

            Text(viewModel.errorMessage)
                .font(.appBody)
                .foregroundColor(AppTheme.secondaryText)
                .multilineTextAlignment(.center)
                .frame(maxWidth: 300)

            Button(action: { onResetTap?() }) {
                Text("Reset App")
                    .font(.appCardTitle)
                    .foregroundColor(AppTheme.accentPink)
                    .padding(.vertical, 12)
                    .padding(.horizontal, 32)
                    .overlay(
                        Capsule().strokeBorder(AppTheme.accentPink, lineWidth: 1)
                    )
            }
            .buttonStyle(ScaleButtonStyle())
        }
        .padding(.top, 12)
    }
}

// MARK: - Indeterminate progress bar

/// Material-style indeterminate progress bar: a short bright capsule slides
/// continuously left-to-right across a dim track, looping forever. Used on
/// the boot loading screen to communicate "still working" without committing
/// to a specific percentage.
private struct IndeterminateProgressBar: View {
    @State private var animating = false

    private let trackWidth: CGFloat = 200
    private let barWidth: CGFloat = 80
    private let trackHeight: CGFloat = 3

    var body: some View {
        ZStack(alignment: .leading) {
            Capsule()
                .fill(Color.white.opacity(0.08))

            Capsule()
                .fill(
                    LinearGradient(
                        colors: [
                            Color.white.opacity(0),
                            Color.white.opacity(0.75),
                            Color.white.opacity(0),
                        ],
                        startPoint: .leading,
                        endPoint: .trailing
                    )
                )
                .frame(width: barWidth)
                .offset(x: animating ? trackWidth : -barWidth)
        }
        .frame(width: trackWidth, height: trackHeight)
        .clipShape(Capsule())
        .onAppear {
            withAnimation(
                .linear(duration: 1.4).repeatForever(autoreverses: false)
            ) {
                animating = true
            }
        }
    }
}

// MARK: - Preview

#Preview("Idle") {
    BootLoadingContentView(viewModel: BootLoadingViewModel())
}

#Preview("Loading – Initializing") {
    let vm = BootLoadingViewModel()
    vm.loadingStage = "Initializing wallet…"
    return BootLoadingContentView(viewModel: vm)
}

#Preview("Loading – Account") {
    let vm = BootLoadingViewModel()
    vm.loadingStage = "Loading account…"
    return BootLoadingContentView(viewModel: vm)
}

#Preview("Error") {
    let vm = BootLoadingViewModel()
    vm.errorMessage = "TestModeResidueDetected: Reset App before running production-mode on this install"
    return BootLoadingContentView(viewModel: vm, onResetTap: { print("reset") })
}

#Preview("Dismiss Animation (live)") {
    DismissPreviewHost()
}

// MARK: - Dismiss animation harness

/// Live-preview harness that auto-loops the dismiss animation: shows the boot
/// screen, flips `isDismissing` true after 1.2s, replays on completion.
/// Use Xcode's Live Preview (▶︎) — a static snapshot only captures one frame.
/// The mock "home screen" below the boot view exists so the fade-out has
/// something visible to reveal.
private struct DismissPreviewHost: View {
    @State private var playCount: Int = 0

    var body: some View {
        ZStack {
            mockHomeScreen

            DismissPreviewIteration(onComplete: { playCount += 1 })
                .id(playCount)
        }
    }

    private var mockHomeScreen: some View {
        ZStack {
            AppTheme.surfaceDark.ignoresSafeArea()
            VStack(spacing: 8) {
                Text("Home")
                    .font(.scaledSen(40, weight: .semibold, relativeTo: .largeTitle))
                    .foregroundColor(.white)
                Text("(revealed once the boot screen fades)")
                    .font(.appCaption)
                    .foregroundColor(AppTheme.secondaryText)
            }
        }
    }
}

/// One play of the dismiss animation. Recreating this view (via `.id` on the
/// host) gives us a fresh `BootLoadingViewModel` + fresh internal `@State`
/// (`backgroundScale`, `viewOpacity`, `dismissTriggered`) so the loop replays
/// from a clean baseline rather than being blocked by the one-shot guard.
private struct DismissPreviewIteration: View {
    @StateObject private var vm: BootLoadingViewModel = {
        let vm = BootLoadingViewModel()
        vm.loadingStage = "Loading account…"
        return vm
    }()

    var onComplete: () -> Void

    var body: some View {
        BootLoadingContentView(
            viewModel: vm,
            onDismissComplete: onComplete
        )
        .task {
            try? await Task.sleep(nanoseconds: 1_200_000_000)
            vm.isDismissing = true
        }
    }
}
