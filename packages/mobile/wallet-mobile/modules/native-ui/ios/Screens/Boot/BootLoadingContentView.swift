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
    var onRetryUnlock: (() -> Void)?

    private let titleGradient = LinearGradient(
        colors: [Color.white, Color(hex: "#DEDEDE")],
        startPoint: .topLeading,
        endPoint: .bottomTrailing
    )

    // Dismiss animation timeline (3 coordinated tracks):
    //  • Foreground content moves and fades FASTER than the background,
    //    so the title + tagline get out of the way before the gradient
    //    peaks — title rides upward, progress label rides downward, both
    //    fading as they exit through their respective edges (0.8s).
    //  • Background scale runs longer (1.2s) — the radial pool swells
    //    from 1.0 → 4.5× anchored at the bottom, sweeping the bright
    //    wash up past the top of the screen.
    //  • Background opacity holds at 1.0 until the scale-up is mostly
    //    complete, then fades out (0.95s – 1.45s) to reveal the home.
    private let contentMotionDuration: TimeInterval = 0.8
    private let scaleDuration: TimeInterval = 1.2
    private let bgFadeDuration: TimeInterval = 0.5
    private let bgFadeDelay: TimeInterval = 0.95
    private var dismissDuration: TimeInterval { bgFadeDelay + bgFadeDuration } // 1.45s
    private let backgroundScaleTarget: CGFloat = 4.5

    /// Distance to lift the title + tagline above the top edge over
    /// `contentMotionDuration`. Negative = upward.
    private let topContentOffsetTarget: CGFloat = -700

    /// Distance to push the progress block below the bottom edge over
    /// `contentMotionDuration`. Positive = downward.
    private let bottomContentOffsetTarget: CGFloat = 400

    @State private var backgroundScale: CGFloat = 1.0
    @State private var backgroundOpacity: Double = 1.0
    @State private var contentOpacity: Double = 1.0
    @State private var topContentOffset: CGFloat = 0
    @State private var bottomContentOffset: CGFloat = 0
    @State private var dismissTriggered: Bool = false

    private var hasError: Bool { !viewModel.errorMessage.isEmpty }
    private var hasStage: Bool { !viewModel.loadingStage.isEmpty }
    private var hasUnlockError: Bool { !viewModel.unlockErrorMessage.isEmpty }

    var body: some View {
        ZStack {
            RadialPurpleBackground(anchor: .bottom)
                .scaleEffect(backgroundScale, anchor: .bottom)
                .opacity(backgroundOpacity)

            VStack(spacing: 10) {
                Text("zk.money")
                    .font(.scaledSen(65, weight: .regular, relativeTo: .largeTitle))
                    .tracking(-1.8)
                    .foregroundStyle(titleGradient)

                if hasError {
                    errorBlock
                } else {
                    Text("Private money made simple")
                        .font(.scaledSen(20.2, weight: .regular, relativeTo: .title3))
                        .foregroundColor(AppTheme.secondaryText)
                        .multilineTextAlignment(.center)
                }
            }
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            .padding(.horizontal, 24)
            .offset(y: topContentOffset)
            .opacity(contentOpacity)

            if !hasError && hasUnlockError {
                retryBlock
                    .frame(maxHeight: .infinity, alignment: .bottom)
                    .padding(.bottom, 80)
                    .padding(.horizontal, 32)
                    .offset(y: bottomContentOffset)
                    .opacity(contentOpacity)
                    .transition(.opacity)
            } else if !hasError && hasStage {
                progressBlock
                    .frame(maxHeight: .infinity, alignment: .bottom)
                    .padding(.bottom, 80)
                    .offset(y: bottomContentOffset)
                    .opacity(contentOpacity)
                    .transition(.opacity)
            }
        }
        .colorScheme(.dark)
        .animation(.easeInOut(duration: 0.25), value: viewModel.loadingStage)
        .accessibilityElement(children: hasError ? .contain : .ignore)
        .accessibilityLabel(hasError ? "" : viewModel.loadingStage)
        .onChange(of: viewModel.isDismissing) { newValue in
            guard newValue, !dismissTriggered else { return }
            dismissTriggered = true

            // Foreground exits FAST and fades while moving — title +
            // tagline lift upward through the top, progress label drops
            // through the bottom. By the time the background peaks the
            // screen is clear of foreground content.
            withAnimation(.easeOut(duration: contentMotionDuration)) {
                topContentOffset = topContentOffsetTarget
                bottomContentOffset = bottomContentOffsetTarget
                contentOpacity = 0
            }

            // Background scales the full scale duration so the gradient
            // peaks AFTER the foreground has cleared.
            withAnimation(.easeOut(duration: scaleDuration)) {
                backgroundScale = backgroundScaleTarget
            }

            // Background opacity holds at 1.0 until the scale-up is
            // mostly complete, then fades out so the fully-bloomed
            // wash dissolves cleanly to reveal the home screen.
            withAnimation(.easeIn(duration: bgFadeDuration).delay(bgFadeDelay)) {
                backgroundOpacity = 0
            }

            DispatchQueue.main.asyncAfter(deadline: .now() + dismissDuration) {
                onDismissComplete?()
            }
        }
    }

    /// Shown when Face ID / unlock failed: a brief message + "Try again"
    /// button anchored at the bottom (in place of `progressBlock`). Tapping
    /// fires `onRetryUnlock` so JS can re-invoke the auth service and
    /// surface a fresh biometric prompt — the user never has to restart
    /// the app to recover from a cancelled or failed prompt.
    private var retryBlock: some View {
        VStack(spacing: 16) {
            Text(viewModel.unlockErrorMessage)
                .font(.appBody)
                .foregroundColor(AppTheme.secondaryText)
                .multilineTextAlignment(.center)
                .frame(maxWidth: 300)

            Button(action: { onRetryUnlock?() }) {
                Text("Try again")
                    .font(.appCardTitle)
                    .foregroundColor(.white)
                    .padding(.vertical, 14)
                    .padding(.horizontal, 36)
                    .background(
                        Capsule().fill(.white.opacity(0.16))
                    )
                    .overlay(
                        Capsule().strokeBorder(.white.opacity(0.32), lineWidth: 1)
                    )
            }
            .buttonStyle(ScaleButtonStyle())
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

// LaunchScreen.storyboard exports
// ───────────────────────────────
// The iOS launch screen composes the same visual from two pre-rendered
// pieces over a solid `#181818` background (matches `AppTheme.surfaceDark`):
//
//   • `SplashGlow.imageset` — bottom-anchored radial purple glow only.
//     Source: the "Launch Glow Export" preview below.
//   • `SplashWordmark.imageset` — wordmark + tagline centered against the
//     same dark fill (so the rectangular image edge blends invisibly into
//     the storyboard's `#181818` background).
//     Source: the "Launch Wordmark Export" preview below.
//
// Each layer occupies most of its preview canvas, so per-pixel text /
// gradient density is much higher than a single full-screen render
// (Option A) — keeps the wordmark crisp when the storyboard scales the
// image up to fit the device.
//
// Re-export workflow (when the wordmark, tagline, or gradient changes):
//   1. Render each "Launch * Export" preview at the highest canvas size.
//   2. Crop ~130px off the top to remove the simulator chrome
//      (Dynamic Island pill).
//   3. Replace the PNGs in the matching `.imageset/`.
#Preview("Idle") {
    BootLoadingContentView(viewModel: BootLoadingViewModel())
}

/// Bottom-anchored radial glow only — no wordmark, no progress bar.
/// Source for `Images.xcassets/SplashGlow.imageset/`.
#Preview("Launch Glow Export") {
    RadialPurpleBackground(anchor: .bottom)
}

/// Wordmark + tagline centred against a solid dark fill (matches the
/// storyboard's root background colour so the image edge is invisible).
/// Source for `Images.xcassets/SplashWordmark.imageset/`.
#Preview("Launch Wordmark Export") {
    ZStack {
        AppTheme.surfaceDark.ignoresSafeArea()
        VStack(spacing: 10) {
            Text("zk.money")
                .font(.scaledSen(65, weight: .regular, relativeTo: .largeTitle))
                .tracking(-1.8)
                .foregroundStyle(
                    LinearGradient(
                        colors: [Color.white, Color(hex: "#DEDEDE")],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    )
                )
            Text("Private money made simple")
                .font(.scaledSen(20.2, weight: .regular, relativeTo: .title3))
                .foregroundColor(AppTheme.secondaryText)
                .multilineTextAlignment(.center)
        }
        .padding(.horizontal, 24)
    }
    .colorScheme(.dark)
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

#Preview("Unlock failed") {
    let vm = BootLoadingViewModel()
    vm.unlockErrorMessage = "Authentication failed. Tap retry to unlock your account."
    return BootLoadingContentView(viewModel: vm, onRetryUnlock: { print("retry") })
}

#Preview("Dismiss Animation (live)") {
    DismissPreviewHost()
}

// MARK: - Dismiss animation harness

/// Live-preview harness that auto-loops the dismiss animation: shows the boot
/// screen, flips `isDismissing` true after 1.5s, replays on completion.
/// Use Xcode's Live Preview (▶︎) — a static snapshot only captures one frame.
/// The `HomeGetStartedView` below mirrors the production "Empty" preview, so
/// the fade-out reveals the same surface the user will see in the live app.
private struct DismissPreviewHost: View {
    @State private var playCount: Int = 0

    /// Wait this long with the home screen fully visible before looping
    /// the dismiss animation — gives reviewers a moment to confirm the
    /// reveal lands on the real home surface, not just a flash.
    private let homeDwellSeconds: Double = 1.8

    var body: some View {
        ZStack(alignment: .bottom) {
            homeBackdrop

            DismissPreviewIteration(onComplete: {
                DispatchQueue.main.asyncAfter(deadline: .now() + homeDwellSeconds) {
                    playCount += 1
                }
            })
            .id(playCount)
        }
    }

    private var homeBackdrop: some View {
        ZStack(alignment: .bottom) {
            HomeGetStartedView(
                userName: "Honk",
                userHandle: "@honktheg00se",
                balanceAmount: "$0.00",
                transactions: [],
                pendingTransactions: [],
                userHasFunded: false,
                hasUnviewedStory: true,
                hasUnreadNotifications: false,
                balanceError: nil,
                showInviteCard: true
            )

            TabBarShell(viewModel: previewDismissTabBarViewModel())
                .frame(height: 100)
        }
    }
}

/// Local copy of `HomeGetStartedView.swift`'s `previewTabBarViewModel` —
/// the original is `private` to that file so we can't reuse it directly.
/// Keep these in sync if tab structure changes.
private func previewDismissTabBarViewModel() -> TabBarViewModel {
    let vm = TabBarViewModel()
    vm.activeTab = "index"
    vm.tabs = [
        TabConfig(name: "index", label: "Home", icon: "house.fill"),
        TabConfig(name: "activity", label: "Activity", icon: "clock.fill"),
        TabConfig(name: "payments", label: "Payments", icon: "arrow.up.arrow.down"),
        TabConfig(name: "profile", label: "Profile", icon: "person.crop.circle.fill"),
    ]
    return vm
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
            try? await Task.sleep(nanoseconds: 4_000_000_000)
            vm.isDismissing = true
        }
    }
}
