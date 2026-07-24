import SwiftUI

// STAGED, UNVERIFIED (needs a device build to render). Terminal migration cards —
// success and failure — bottom-anchored and non-blocking; the wallet stays visible
// and usable behind them. Every other phase renders nothing: the start prompt lives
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
                        title: "Upgrade successful",
                        icon: "checkmark.circle.fill",
                        body: doneBody,
                        primary: ("Done", onDismiss)
                    )
                case "failed":
                    card(
                        title: "Something interrupted your upgrade",
                        body: viewModel.errorMessage.isEmpty
                            ? "Your funds are safe. You can pick up where it left off."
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

    private func card(
        title: String,
        icon: String? = nil,
        body: String,
        primary: (String, () -> Void),
        secondary: (String, () -> Void)? = nil
    ) -> some View {
        VStack(spacing: 16) {
            HStack(spacing: 8) {
                if let icon = icon {
                    Image(systemName: icon).foregroundColor(.green).font(.title3)
                }
                Text(title).font(.title3.bold()).foregroundColor(.white)
            }
            .multilineTextAlignment(.center)
            Text(body).font(.body).foregroundColor(.white.opacity(0.8)).multilineTextAlignment(.center)
            Button(action: primary.1) {
                Text(primary.0).fontWeight(.semibold).frame(maxWidth: .infinity).padding(.vertical, 14)
            }
            .background(Color.blue).foregroundColor(.white).clipShape(RoundedRectangle(cornerRadius: 12))
            if let secondary = secondary {
                Button(action: secondary.1) { Text(secondary.0).foregroundColor(.white.opacity(0.7)) }
            }
        }
        .padding(24)
        .frame(maxWidth: .infinity)
        .background(RoundedRectangle(cornerRadius: 24).fill(Color(white: 0.12)))
        .padding(.horizontal, 16)
        .padding(.bottom, 16)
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
