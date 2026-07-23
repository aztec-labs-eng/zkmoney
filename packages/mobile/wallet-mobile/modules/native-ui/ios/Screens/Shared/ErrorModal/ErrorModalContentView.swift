import SwiftUI

/// Unified error/info modal card, shown over every screen via the global
/// React-side host. OK dismisses; Report (shown only when `showReport`) opens
/// the share sheet with a pre-filled diagnostic report.
struct ErrorModalContentView: View {
    @ObservedObject var viewModel: ErrorModalViewModel
    var onDismiss: () -> Void
    var onReport: () -> Void

    private let brandGradient = AppTheme.purpleCyanGradient

    var body: some View {
        ZStack {
            if viewModel.visible {
                Color.black.opacity(0.45)
                    .ignoresSafeArea()
                    .onTapGesture { onDismiss() }

                card
                    .padding(.horizontal, 24)
                    .transition(.opacity)
            }
        }
        .animation(.easeInOut(duration: 0.2), value: viewModel.visible)
    }

    private var card: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text(viewModel.title)
                .font(.appSectionHead)
                .foregroundColor(AppTheme.primaryText)

            Text(viewModel.message)
                .font(.appBody)
                .foregroundColor(AppTheme.secondaryText)
                .fixedSize(horizontal: false, vertical: true)

            if !viewModel.detail.isEmpty {
                Text(viewModel.detail)
                    .font(.appCaption)
                    .foregroundColor(AppTheme.secondaryText.opacity(0.7))
                    .lineLimit(6)
                    .fixedSize(horizontal: false, vertical: true)
            }

            HStack(spacing: 12) {
                Button(action: onDismiss) {
                    Text("OK")
                        .font(.appBodySemibold)
                        .foregroundColor(.white)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 8)
                        .background(
                            Capsule()
                                .fill(Color.white.opacity(0.05))
                        )
                        .shadow(color: .black.opacity(0.05), radius: 22, x: 0, y: 0)
                }
                .buttonStyle(ScaleButtonStyle())
                .accessibilityIdentifier("error-modal-ok")

                if viewModel.showReport {
                    Button(action: onReport) {
                        Text("Report")
                            .font(.appBodySemibold)
                            .foregroundColor(.white)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 8)
                            .background(Capsule().fill(brandGradient))
                    }
                    .buttonStyle(ScaleButtonStyle())
                    .accessibilityIdentifier("error-modal-report")
                }
            }
        }
        .padding(24)
        .background(
            RoundedRectangle(cornerRadius: 28)
                .fill(Color(hex: "#141420"))
                .overlay(
                    RoundedRectangle(cornerRadius: 28)
                        .strokeBorder(Color(hex: "#633AFF").opacity(0.5), lineWidth: 1)
                )
        )
    }
}

// MARK: - Preview

#Preview("With Report") {
    let vm = ErrorModalViewModel()
    vm.visible = true
    vm.showReport = true
    vm.title = "Transaction error"
    vm.message = "Could not find an Account to execute with this Action."
    vm.detail = "Oracle aztec_prv_callPrivateFunction failed in entrypoint_setup_with_intent: Assertion failed: Balance too low"
    return ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        ErrorModalContentView(viewModel: vm, onDismiss: {}, onReport: {})
    }
}

#Preview("Without Report") {
    let vm = ErrorModalViewModel()
    vm.visible = true
    vm.title = "Recovered"
    vm.message = "Funds sent to your wallet."
    return ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        ErrorModalContentView(viewModel: vm, onDismiss: {}, onReport: {})
    }
}
