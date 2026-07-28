import SwiftUI

// Terminal migration cards — success and failure — bottom-anchored and non-blocking; the wallet
// stays visible and usable behind them. Every other phase renders nothing: the start prompt lives
// in the sheet, progress in the toast, address updates in the sheet/banner.
struct MigrationTerminalCardsView: View {
    @ObservedObject var viewModel: MigrationTerminalCardsViewModel
    let onRetry: () -> Void
    let onDismiss: () -> Void

    var body: some View {
        VStack(spacing: 0) {
            Spacer()
            if viewModel.visible {
                switch viewModel.phase {
                case "done":
                    card(
                        icon: ("checkmark", AppTheme.accentGreen),
                        title: "Upgrade successful!",
                        body: doneBody,
                        secondary: ("Done", onDismiss)
                    )
                case "failed":
                    card(
                        icon: ("xmark", AppTheme.accentPink),
                        title: "Something interrupted your upgrade",
                        body: viewModel.errorMessage.isEmpty
                            ? "Your account and funds are safe. We'll pick up where you left off."
                            : viewModel.errorMessage,
                        primary: ("Resume upgrade", onRetry),
                        secondary: ("Not now", onDismiss)
                    )
                default:
                    EmptyView()
                }
            }
        }
        .animation(.easeInOut(duration: 0.25), value: viewModel.visible)
        .animation(.easeInOut(duration: 0.25), value: viewModel.phase)
    }

    // Deposits at `done` sit at the user's new-network deposit addresses; relayers sweep them in.
    private var doneBody: String {
        let value = viewModel.amount.isEmpty ? "Your balance" : "Your \(viewModel.amount)"
        var text = "\(value) has left the old network. Relayers finish the last step automatically — your funds arrive on the new network with nothing more to do. Your keys carried over, nothing to back up."
        if viewModel.residualCount > 0 {
            let deposits = viewModel.residualCount == 1 ? "1 deposit" : "\(viewModel.residualCount) deposits"
            text += " \(deposits) couldn't be moved automatically — those funds are not lost, and you can recover them with your recovery kit."
        }
        return text
    }

    // Figma layout: hero glyph on top, centered title/body, gradient CTA, small text link.
    private func card(
        icon: (String, Color),
        title: String,
        body: String,
        primary: (String, () -> Void)? = nil,
        secondary: (String, () -> Void)? = nil
    ) -> some View {
        VStack(spacing: 0) {
            Image(systemName: icon.0)
                .font(.system(size: 30, weight: .bold))
                .foregroundColor(icon.1)
            Text(title)
                .font(.appTitleSmall)
                .foregroundColor(.white)
                .multilineTextAlignment(.center)
                .padding(.top, 20)
            Text(body)
                .font(.appCaptionMedium)
                .foregroundColor(AppTheme.secondaryText)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 10)
            if let primary = primary {
                PrimaryGradientButton(title: primary.0, action: primary.1)
                    .padding(.top, 24)
            }
            if let secondary = secondary {
                Button(action: secondary.1) {
                    Text(secondary.0)
                        .font(.appCaptionMedium)
                        .foregroundColor(.white.opacity(0.7))
                        .padding(.vertical, 8)
                }
                .padding(.top, primary == nil ? 16 : 8)
            }
        }
        .padding(24)
        .frame(maxWidth: .infinity)
        .background(RoundedRectangle(cornerRadius: 28).fill(AppTheme.sheetSurface))
        .padding(.horizontal, 12)
        .padding(.bottom, 12)
        .transition(.move(edge: .bottom).combined(with: .opacity))
    }
}

// Statements + return are legal in a plain function; the #Preview body stays a
// single expression (ViewBuilder result builders reject explicit `return`).
private func terminalCardsPreview(
    _ phase: String,
    amount: String = "",
    error: String = "",
    residuals: Int = 0
) -> MigrationTerminalCardsView {
    let vm = MigrationTerminalCardsViewModel()
    vm.visible = true
    vm.phase = phase
    vm.amount = amount
    vm.errorMessage = error
    vm.residualCount = residuals
    return MigrationTerminalCardsView(viewModel: vm, onRetry: {}, onDismiss: {})
}

#Preview("Done") { terminalCardsPreview("done", amount: "500 USDC") }
#Preview("Done with residuals") { terminalCardsPreview("done", amount: "500 USDC", residuals: 1) }
#Preview("Failed") { terminalCardsPreview("failed", error: "L1 network was busy") }
