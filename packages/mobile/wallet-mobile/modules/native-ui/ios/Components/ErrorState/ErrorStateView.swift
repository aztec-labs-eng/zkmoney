import SwiftUI

/// Reusable full-screen error surface matching Figma frame 3536:6648
/// ("Enter App / X API Error"). Caller supplies copy + handlers; the
/// visuals (background gradient, shield icon, button gradient) are fixed.
///
/// When `onDismiss` is `nil` the top-trailing close affordance is hidden,
/// matching the same handler-presence pattern used by the existing
/// `NativeAddressEntrySheet` / `NativeAddFundsSheet` views.
struct ErrorStateView: View {
    let primaryText: String
    let secondaryText: String
    let buttonLabel: String
    let onAction: () -> Void
    var onDismiss: (() -> Void)? = nil

    var body: some View {
        ZStack(alignment: .topTrailing) {
            RadialPurpleBackground()

            VStack(spacing: 0) {
                Spacer(minLength: 0)

                VStack(spacing: 32) {
                    Image("error-state-shield", bundle: NativeUIBundle.bundle)
                        .resizable()
                        .aspectRatio(190.0 / 241.0, contentMode: .fit)
                        .frame(width: 189)
                        .accessibilityHidden(true)

                    VStack(spacing: 12) {
                        Text(primaryText)
                            .font(.custom("Sen-Regular", size: 32, relativeTo: .largeTitle).weight(.semibold))
                            .tracking(0.3)
                            .multilineTextAlignment(.center)
                            .foregroundStyle(AppTheme.titleTextGradient)
                            .frame(maxWidth: 280)

                        if !secondaryText.isEmpty {
                            Text(secondaryText)
                                .font(.custom("Sen-Regular", size: 16, relativeTo: .body))
                                .multilineTextAlignment(.center)
                                .foregroundColor(AppTheme.secondaryText)
                                .frame(maxWidth: 282)
                        }
                    }
                }
                .padding(.horizontal, 24)

                Spacer(minLength: 0)

                PrimaryGradientButton(title: buttonLabel, action: onAction)
                    .padding(.horizontal, 24)
                    .padding(.bottom, 40)
            }

            if let onDismiss {
                GlassCircleButton(action: onDismiss, accessibilityLabel: "Dismiss") {
                    Image(systemName: "xmark")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundColor(.white)
                }
                .padding(.top, 16)
                .padding(.trailing, 16)
                .accessibilitySortPriority(-1)
            }
        }
        .onAppear { FontLoader.register() }
    }
}

#Preview("Figma copy") {
    ErrorStateView(
        primaryText: "Couldn't connect to X",
        secondaryText: "We weren't able to verify your X account. This is usually temporary, please try again later.",
        buttonLabel: "Try again",
        onAction: {}
    )
}

#Preview("With dismiss") {
    ErrorStateView(
        primaryText: "Couldn't connect to X",
        secondaryText: "We weren't able to verify your X account. This is usually temporary, please try again later.",
        buttonLabel: "Try again",
        onAction: {},
        onDismiss: {}
    )
}

#Preview("No body text") {
    ErrorStateView(
        primaryText: "Something went wrong",
        secondaryText: "",
        buttonLabel: "OK",
        onAction: {},
        onDismiss: {}
    )
}

#Preview("Long copy") {
    ErrorStateView(
        primaryText: "We couldn't connect to the verification service for your X account",
        secondaryText: "This usually means there's a temporary outage. Please wait a few moments and try again. If the problem persists, you can skip this step for now and verify your account later from the profile screen.",
        buttonLabel: "Try again",
        onAction: {},
        onDismiss: {}
    )
}
