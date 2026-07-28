import SwiftUI

/// "Upgrade to a faster zk.money" bottom sheet: upgrade pitch → address-binding
/// explainer → passkey-in-flight spinner, with a cancel/failure retry step.
/// One system sheet; the step is pushed from React. Dismissal locks only while
/// the passkey is up ("signing").
struct MigrationStartSheetView: View {
    @ObservedObject var viewModel: MigrationStartSheetViewModel
    var onStart: () -> Void = {}
    var onContinue: () -> Void = {}
    var onLearnMore: () -> Void = {}
    var onDismiss: () -> Void = {}

    /// Local mirror of `viewModel.visible` so a user swipe-dismiss (which flips
    /// this to false while React still thinks the sheet is open) can be told
    /// apart from a React-driven hide — only the former fires `onDismiss`.
    @State private var shown = false

    var body: some View {
        Color.clear
            .onAppear { shown = viewModel.visible }
            .onChange(of: viewModel.visible) { shown = $0 }
            .onChange(of: shown) { newValue in
                if !newValue && viewModel.visible { onDismiss() }
            }
            .sheet(isPresented: $shown) {
                MigrationStartSheetContentView(
                    step: viewModel.step,
                    onStart: onStart,
                    onContinue: onContinue,
                    onLearnMore: onLearnMore,
                    onDismiss: onDismiss
                )
                .appSheetPresentation(
                    detentHeight: 430,
                    interactiveDismissDisabled: viewModel.step == "signing"
                )
            }
    }
}

/// Figma-style centered modal: hero icon, centered title/body, gradient CTA,
/// small text link, X close top-right (hidden while signing).
struct MigrationStartSheetContentView: View {
    let step: String
    var onStart: () -> Void = {}
    var onContinue: () -> Void = {}
    var onLearnMore: () -> Void = {}
    var onDismiss: () -> Void = {}

    var body: some View {
        ZStack(alignment: .topTrailing) {
            stepBody
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                .padding(.horizontal, 24)
                .padding(.top, 36)
                .padding(.bottom, 24)

            if step != "signing" {
                closeButton
            }
        }
        .colorScheme(.dark)
    }

    @ViewBuilder
    private var stepBody: some View {
        switch step {
        case "explainer":
            layout(
                title: "First, secure your new address",
                body: "Before your funds move, you'll sign once with your passkey to bind your address to the new network — so everything you move is delivered to you.",
                identifier: "migration-start-explainer"
            ) { badge } actions: {
                ctaStack(primary: ("Continue", onContinue), secondary: ("Not now", onDismiss))
            }
        case "signing":
            layout(
                title: "Secure your new address",
                body: "Confirm with your passkey…",
                identifier: "migration-start-signing"
            ) {
                ProgressView().tint(.white).scaleEffect(1.6).frame(height: 96)
            } actions: {
                EmptyView()
            }
        case "retry":
            layout(
                title: "Finish securing your address",
                body: "The signature didn't complete. Your funds haven't moved.",
                identifier: "migration-start-retry"
            ) {
                Image(systemName: "xmark")
                    .font(.system(size: 34, weight: .bold))
                    .foregroundColor(AppTheme.accentPink)
                    .frame(height: 96)
            } actions: {
                ctaStack(primary: ("Try again", onContinue), secondary: ("Not now", onDismiss))
            }
        default: // pitch
            layout(
                title: "Upgrade to a faster zk.money",
                body: "The upgrade is quick and your funds stay under your control the whole way. It takes about a minute — just keep the app open while it runs.",
                identifier: "migration-start-pitch"
            ) { badge } actions: {
                VStack(spacing: 12) {
                    PrimaryGradientButton(title: "Upgrade now", action: onStart)
                    textButton("Learn more", action: onLearnMore)
                }
            }
        }
    }

    private var badge: some View {
        Image("migration-badge", bundle: NativeUIBundle.bundle)
            .resizable()
            .scaledToFit()
            .frame(width: 96, height: 96)
    }

    private func layout<Hero: View, Actions: View>(
        title: String,
        body: String,
        identifier: String,
        @ViewBuilder hero: () -> Hero,
        @ViewBuilder actions: () -> Actions
    ) -> some View {
        VStack(spacing: 0) {
            hero()
            Text(title)
                .font(.appTitleMedium)
                .foregroundColor(.white)
                .multilineTextAlignment(.center)
                .padding(.top, 16)
            Text(body)
                .font(.appBody)
                .foregroundColor(AppTheme.secondaryText)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 12)
            Spacer(minLength: 16)
            actions()
        }
        .accessibilityIdentifier(identifier)
    }

    private func ctaStack(
        primary: (String, () -> Void),
        secondary: (String, () -> Void)
    ) -> some View {
        VStack(spacing: 12) {
            PrimaryGradientButton(title: primary.0, action: primary.1)
            textButton(secondary.0, action: secondary.1)
        }
    }

    private func textButton(_ title: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.appCaptionMedium)
                .foregroundColor(.white.opacity(0.7))
                .underline()
                .padding(.vertical, 6)
        }
    }

    private var closeButton: some View {
        Button(action: onDismiss) {
            Image(systemName: "xmark")
                .font(.system(size: 13, weight: .semibold))
                .foregroundColor(.white.opacity(0.85))
                .frame(width: 30, height: 30)
                .background(Circle().fill(Color.white.opacity(0.12)))
        }
        .padding(.top, 20)
        .padding(.trailing, 20)
        .accessibilityLabel("Close")
    }
}

// MARK: - Previews

private func startSheetPreview(_ step: String) -> some View {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        VStack {
            Spacer()
            MigrationStartSheetContentView(step: step)
                .frame(height: 430)
                .background(AppTheme.sheetSurface)
                .clipShape(TopRoundedRectangle(radius: 24))
        }
        .ignoresSafeArea(edges: .bottom)
    }
}

#Preview("Pitch") { startSheetPreview("pitch") }

#Preview("Explainer") { startSheetPreview("explainer") }

#Preview("Signing") { startSheetPreview("signing") }

#Preview("Retry") { startSheetPreview("retry") }
