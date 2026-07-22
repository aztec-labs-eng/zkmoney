import SwiftUI

/// Payment-request review sheet (Figma 7787-4728) + the follow-on
/// sending/success/declined/error steps. The unified accept surface for
/// intercepted request links and stored incoming requests; send execution is
/// driven by the React side (usePaymentFlow) — this view only renders steps.
struct RequestPayContentView: View {
    @ObservedObject var viewModel: RequestPayViewModel
    var onBack: () -> Void
    var onSendTap: () -> Void
    var onDeclineTap: () -> Void
    var onCancelSending: () -> Void
    var onRetry: () -> Void
    var onFinished: () -> Void

    var body: some View {
        Group {
            if viewModel.visible {
                switch viewModel.step {
                case "sending":
                    PaylinkProvingSheet(
                        title: "Sending...",
                        paused: viewModel.signing,
                        cancelAccessibilityId: "request-pay-cancel-during-sending",
                        onCancel: onCancelSending
                    )
                    .transition(.opacity)
                case "success":
                    PaylinkLinkReadySheet(title: "Money sent!", onFinished: onFinished)
                        .transition(.opacity)
                case "declined":
                    RequestDeclinedSheet(title: "Request declined", onFinished: onFinished)
                        .transition(.opacity)
                default: // review | error
                    reviewOverlay
                }
            }
        }
        .animation(.easeInOut(duration: 0.25), value: viewModel.step)
        .animation(.easeInOut(duration: 0.25), value: viewModel.visible)
    }

    private var reviewOverlay: some View {
        ZStack {
            // Same scrim as the sending/success/declined sheets so step swaps
            // don't jump the backdrop luminance.
            Color(hex: "#030303").opacity(0.75)
                .ignoresSafeArea()
                .onTapGesture { onBack() }

            VStack(spacing: 0) {
                Spacer(minLength: 0)
                SheetSurface(showsHandle: false) {
                    Group {
                        if viewModel.step == "error" {
                            errorBody
                        } else {
                            reviewBody
                        }
                    }
                    .padding(24)
                }
                .padding(.horizontal, 24)
                .padding(.bottom, 24)
            }
        }
        .colorScheme(.dark)
    }

    private var reviewBody: some View {
        VStack(spacing: 16) {
            header

            VStack(spacing: 12) {
                youOwePill
                Text(viewModel.amountLabel)
                    .font(.scaledSen(50, weight: .semibold))
                    .foregroundColor(AppTheme.primaryText)

                VStack(spacing: 8) {
                    Text("Payment requested")
                        .font(.scaledSen(24, weight: .bold))
                        .foregroundColor(AppTheme.primaryText)
                        .multilineTextAlignment(.center)
                    Text("Review the details below, then tap send.")
                        .font(.scaledSen(15))
                        .foregroundColor(AppTheme.secondaryText)
                        .multilineTextAlignment(.center)
                        .lineSpacing(3)
                        .frame(maxWidth: .infinity)
                }
            }

            requestFromCard
            detailsCard
            buttonRow
        }
    }

    private var errorBody: some View {
        VStack(spacing: 16) {
            header
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.system(size: 40))
                .foregroundColor(.orange)
            Text(viewModel.errorMessage.isEmpty ? "Something went wrong." : viewModel.errorMessage)
                .font(.scaledSen(14))
                .foregroundColor(AppTheme.secondaryText)
                .multilineTextAlignment(.center)
            HStack(spacing: 12) {
                capsuleButton("Close", gradient: false, action: onBack)
                capsuleButton("Retry", gradient: true, action: onRetry)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 8)
    }

    private var header: some View {
        HStack {
            GlassCircleButton(action: onBack, accessibilityLabel: "Back") {
                BackArrowShape()
                    .fill(Color.white)
                    .frame(width: 13, height: 11.25)
            }
            Spacer()
        }
        .frame(height: 40)
    }

    /// Gold "You owe" pill — same treatment as the claim sheet's "Owes you".
    private var youOwePill: some View {
        HStack(spacing: 4) {
            Text("You owe")
                .font(.appMicro)
                .foregroundColor(AppTheme.accentGold)
            ClockIconShape()
                .fill(AppTheme.accentGold, style: FillStyle(eoFill: true))
                .frame(width: 12, height: 12)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 2)
        .background(Capsule().fill(AppTheme.accentGold.opacity(0.03)))
        .shadow(color: .black.opacity(0.1), radius: 5)
    }

    private var requestFromCard: some View {
        HStack(spacing: 8) {
            Text("Request from")
                .font(.scaledSen(14, weight: .bold))
                .foregroundColor(AppTheme.primaryText)
            Spacer(minLength: 8)
            Text("@\(viewModel.requesterTag)")
                .font(.scaledSen(14, weight: .medium))
                .foregroundColor(AppTheme.primaryText)
                .lineLimit(1)
                .truncationMode(.middle)
        }
        .padding(24)
        .frame(maxWidth: .infinity)
        .background(AppTheme.cardSurface)
        .clipShape(RoundedRectangle(cornerRadius: 16))
        .overlay(
            RoundedRectangle(cornerRadius: 16)
                .strokeBorder(AppTheme.purpleCyanGradient, lineWidth: 1.5)
        )
    }

    private var detailsCard: some View {
        VStack(spacing: 20) {
            detailRow("Date", viewModel.dateLabel)
            detailRow("Amount", viewModel.amountLabel)
            if !viewModel.note.isEmpty {
                detailRow("Note", viewModel.note)
            }
            if !viewModel.expiryLabel.isEmpty {
                detailRow("Expiry duration", viewModel.expiryLabel)
            }
            Rectangle().fill(Color.white.opacity(0.1)).frame(height: 1)
            HStack(spacing: 8) {
                Text("Status")
                    .font(.scaledSen(14))
                    .foregroundColor(AppTheme.secondaryText)
                Spacer(minLength: 8)
                HStack(spacing: 6) {
                    Circle().fill(AppTheme.accentGold).frame(width: 8, height: 8)
                    Text("Pending")
                        .font(.scaledSen(14, weight: .semibold))
                        .foregroundColor(AppTheme.accentGold)
                }
            }
        }
        .padding(24)
        .frame(maxWidth: .infinity)
        .background(AppTheme.cardSurface)
        .clipShape(RoundedRectangle(cornerRadius: 16))
        .overlay(
            RoundedRectangle(cornerRadius: 16)
                .strokeBorder(Color.white.opacity(0.1), lineWidth: 1)
        )
    }

    private func detailRow(_ label: String, _ value: String) -> some View {
        HStack(spacing: 8) {
            Text(label)
                .font(.scaledSen(14))
                .foregroundColor(AppTheme.secondaryText)
            Spacer(minLength: 8)
            Text(value)
                .font(.scaledSen(14, weight: .semibold))
                .foregroundColor(AppTheme.primaryText)
                .lineLimit(2)
                .multilineTextAlignment(.trailing)
        }
    }

    private var buttonRow: some View {
        HStack(spacing: 12) {
            capsuleButton("Decline", gradient: false, action: onDeclineTap)
            capsuleButton("Send", gradient: true, action: onSendTap)
        }
    }

    private func capsuleButton(_ title: String, gradient: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.scaledSen(18, weight: .semibold))
                .foregroundColor(.white)
                .frame(maxWidth: .infinity)
                .frame(height: 56)
                .background(
                    Group {
                        if gradient {
                            Capsule().fill(AppTheme.purpleCyanGradient)
                        } else {
                            Capsule()
                                .fill(Color.white.opacity(0.1))
                                .overlay(Capsule().strokeBorder(Color.white.opacity(0.1), lineWidth: 1))
                        }
                    }
                )
        }
        .buttonStyle(ScaleButtonStyle())
    }
}

#Preview("Review — full details") {
    let vm = RequestPayViewModel()
    vm.visible = true
    vm.step = "review"
    vm.requesterTag = "cyphergirl"
    vm.amountLabel = "$50.25"
    vm.dateLabel = "Today, 14:32"
    vm.note = "Pizza dinner"
    vm.expiryLabel = "7 days"
    return ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        RequestPayContentView(
            viewModel: vm,
            onBack: { print("back") },
            onSendTap: { print("send") },
            onDeclineTap: { print("decline") },
            onCancelSending: { print("cancel") },
            onRetry: { print("retry") },
            onFinished: { print("finished") }
        )
    }
}

#Preview("Review — minimal") {
    let vm = RequestPayViewModel()
    vm.visible = true
    vm.step = "review"
    vm.requesterTag = "theo"
    vm.amountLabel = "$10.00"
    vm.dateLabel = "27 Feb, 18:00"
    return ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        RequestPayContentView(
            viewModel: vm,
            onBack: {}, onSendTap: {}, onDeclineTap: {},
            onCancelSending: {}, onRetry: {}, onFinished: {}
        )
    }
}
