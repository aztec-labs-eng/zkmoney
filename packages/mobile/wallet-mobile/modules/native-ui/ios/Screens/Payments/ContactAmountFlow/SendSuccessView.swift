import SwiftUI

/// Success screen shown after a Send transaction confirms or a request is
/// recorded. Auto-dismisses after `autoDismissSeconds`; the CTA also shows the
/// live countdown. Falls back to the existing `home-empty-coins` asset if
/// `send-success-coin` is not bundled.
struct SendSuccessView: View {
    var title: String = "Funds sent!"
    var subtitle: String = "Transaction complete, the funds should arrive in seconds"
    var autoDismissSeconds: Int = 5
    var onDone: () -> Void = {}

    @State private var remaining: Int

    init(
        title: String = "Funds sent!",
        subtitle: String = "Transaction complete, the funds should arrive in seconds",
        autoDismissSeconds: Int = 5,
        onDone: @escaping () -> Void = {}
    ) {
        self.title = title
        self.subtitle = subtitle
        self.autoDismissSeconds = autoDismissSeconds
        self.onDone = onDone
        _remaining = State(initialValue: autoDismissSeconds)
    }

    var body: some View {
        ZStack(alignment: .bottom) {
            AuroraBackground()

            VStack(spacing: 32) {
                Spacer(minLength: 0)

                VStack(spacing: 32) {
                    coinTile

                    VStack(spacing: 12) {
                        Text(title)
                            .font(.appDisplay)
                            .tracking(0.3)
                            .multilineTextAlignment(.center)
                            .foregroundStyle(
                                LinearGradient(
                                    colors: [.white, Color(hex: "#DEDEDE")],
                                    startPoint: .topLeading,
                                    endPoint: .bottomTrailing
                                )
                            )

                        Text(subtitle)
                            .font(.system(size: 16))
                            .foregroundColor(AppTheme.secondaryText)
                            .multilineTextAlignment(.center)
                            .frame(maxWidth: 282)
                    }
                }

                Spacer(minLength: 0)

                PrimaryGradientButton(title: "Done (\(remaining)s)", action: onDone)
                    .padding(.horizontal, 24)
            }
            .padding(.top, 100)
            .padding(.bottom, 24)
        }
        .colorScheme(.dark)
        .onReceive(Timer.publish(every: 1, on: .main, in: .common).autoconnect()) { _ in
            guard remaining > 0 else { return }
            remaining -= 1
            if remaining == 0 { onDone() }
        }
    }

    private var coinTile: some View {
        Image("home-empty-coins", bundle: NativeUIBundle.bundle)
            .resizable()
            .aspectRatio(contentMode: .fit)
            .frame(width: 201, height: 207)
    }
}

// MARK: - Preview

#Preview("Sent") {
    SendSuccessView(
        title: "Funds sent!",
        subtitle: "Transaction complete, the funds should arrive in seconds",
        autoDismissSeconds: 5,
        onDone: { print("done") }
    )
}

#Preview("Requested") {
    SendSuccessView(
        title: "Request sent!",
        subtitle: "Your request has been delivered. You'll be notified once it's fulfilled.",
        autoDismissSeconds: 5,
        onDone: { print("done") }
    )
}
