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
                    detentHeight: 420,
                    interactiveDismissDisabled: viewModel.step == "signing"
                )
            }
    }
}

struct MigrationStartSheetContentView: View {
    let step: String
    var onStart: () -> Void = {}
    var onContinue: () -> Void = {}
    var onLearnMore: () -> Void = {}
    var onDismiss: () -> Void = {}

    var body: some View {
        switch step {
        case "explainer":
            shell(
                title: "First, secure your new address",
                body: "Before your funds move, you'll sign once with your passkey to bind your address to the new network — so everything you move is delivered to you.",
                identifier: "migration-start-explainer"
            ) {
                ctaStack(primary: ("Continue", onContinue), secondary: ("Not now", onDismiss))
            }
        case "signing":
            ConfirmationSheetShell(
                title: "Secure your new address",
                onClose: nil,
                accessibilityIdentifier: "migration-start-signing"
            ) {
                VStack(spacing: 16) {
                    ProgressView().tint(.white).scaleEffect(1.4)
                    Text("Confirm with your passkey…")
                        .font(.appBody)
                        .foregroundColor(AppTheme.secondaryText)
                }
                .frame(maxWidth: .infinity)
                .padding(.top, 32)
            } primaryAction: {
                EmptyView()
            }
        case "retry":
            shell(
                title: "Finish securing your address",
                body: "The signature didn't complete. Your funds haven't moved.",
                identifier: "migration-start-retry"
            ) {
                ctaStack(primary: ("Try again", onContinue), secondary: ("Not now", onDismiss))
            }
        default: // pitch
            shell(
                title: "Upgrade to a faster zk.money",
                body: "The upgrade is quick and your funds stay under your control the whole way. It takes about a minute — just keep the app open while it runs.",
                identifier: "migration-start-pitch"
            ) {
                VStack(spacing: 12) {
                    PrimaryGradientButton(title: "Upgrade now", action: onStart)
                    textButton("Learn more", action: onLearnMore)
                }
            }
        }
    }

    private func shell<Actions: View>(
        title: String,
        body: String,
        identifier: String,
        @ViewBuilder actions: @escaping () -> Actions
    ) -> some View {
        ConfirmationSheetShell(
            title: title,
            onClose: onDismiss,
            accessibilityIdentifier: identifier
        ) {
            Text(body)
                .font(.appBody)
                .foregroundColor(AppTheme.secondaryText)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
        } primaryAction: {
            actions()
        }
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
                .font(.appBodyMedium)
                .foregroundColor(.white.opacity(0.7))
                .padding(.vertical, 8)
        }
    }
}

// MARK: - Previews

private func startSheetPreview(_ step: String) -> some View {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        VStack {
            Spacer()
            MigrationStartSheetContentView(step: step)
                .frame(height: 420)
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
