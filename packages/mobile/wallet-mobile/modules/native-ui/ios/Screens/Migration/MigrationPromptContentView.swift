import SwiftUI

// STAGED, UNVERIFIED (needs an Xcode/simulator build to render). The
// "Move your funds to the new network" prompt + progress/done/error states,
// driven by phase pushed from React (MigrationProgressOverlay → useMigrationFlow
// → advanceMigration). Copy states key continuity: nothing to back up.
struct MigrationPromptContentView: View {
    @ObservedObject var viewModel: MigrationPromptViewModel
    let onStart: () -> Void
    let onRetry: () -> Void
    let onDismiss: () -> Void

    var body: some View {
        if viewModel.visible {
            ZStack {
                Color.black.opacity(0.6).ignoresSafeArea()
                VStack(spacing: 20) {
                    switch viewModel.phase {
                    case "done":
                        stateCard(
                            title: "You're all set",
                            body: doneBody,
                            primary: ("Done", onDismiss)
                        )
                    case "failed":
                        stateCard(
                            title: "Migration paused",
                            body: viewModel.errorMessage.isEmpty ? "Something interrupted the move. You can pick up where it left off." : viewModel.errorMessage,
                            primary: ("Try again", onRetry),
                            secondary: ("Not now", onDismiss)
                        )
                    case "addressUpdatePrompt":
                        stateCard(
                            title: "First, secure your new address",
                            body: "Before your funds move, sign once with your passkey to bind your address to the new network. This makes sure everything you move is delivered to you — then the transfer begins.",
                            primary: ("Continue", onRetry),
                            secondary: ("Not now", onDismiss)
                        )
                    case "addressUpdatePending":
                        stateCard(
                            title: "Finish updating your address",
                            body: "Your address still points at the old network. Confirm with your passkey so funds and payments reach you on the new one.",
                            primary: ("Update address", onRetry),
                            secondary: ("Not now", onDismiss)
                        )
                    default:
                        if viewModel.isInFlight {
                            progressCard
                        } else {
                            stateCard(
                                title: "Move your funds to the new network",
                                body: "The old network is closing. Move your \(viewModel.amount) balance now — one tap, no app update, your keys stay the same.",
                                primary: ("Move funds", onStart)
                            )
                        }
                    }
                }
                .padding(24)
                .background(RoundedRectangle(cornerRadius: 20).fill(Color(white: 0.12)))
                .padding(24)
            }
        }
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

    private var progressCard: some View {
        VStack(spacing: 16) {
            ProgressView().tint(.white)
            Text(viewModel.progressLabel)
                .font(.headline)
                .foregroundColor(.white)
                .multilineTextAlignment(.center)
            if !viewModel.progressDetail.isEmpty {
                Text(viewModel.progressDetail)
                    .font(.subheadline)
                    .foregroundColor(.white.opacity(0.8))
                    .multilineTextAlignment(.center)
            }
            // Only the phases the app drives can be given a duration. Once the transfer is
            // published, completion is another party's transaction, so the copy promises that it
            // is safe to leave rather than that it will be quick.
            Text(
                viewModel.isWaitingOnThirdParty
                    ? "Your funds are on their way. You can keep using your wallet — this finishes on its own."
                    : "This can take a few minutes. You can leave the app — it resumes automatically."
            )
            .font(.footnote)
            .foregroundColor(.white.opacity(0.6))
            .multilineTextAlignment(.center)
        }
    }

    private func stateCard(
        title: String,
        body: String,
        primary: (String, () -> Void),
        secondary: (String, () -> Void)? = nil
    ) -> some View {
        VStack(spacing: 16) {
            Text(title).font(.title2.bold()).foregroundColor(.white).multilineTextAlignment(.center)
            Text(body).font(.body).foregroundColor(.white.opacity(0.8)).multilineTextAlignment(.center)
            Button(action: primary.1) {
                Text(primary.0).fontWeight(.semibold).frame(maxWidth: .infinity).padding(.vertical, 14)
            }
            .background(Color.blue).foregroundColor(.white).clipShape(RoundedRectangle(cornerRadius: 12))
            if let secondary = secondary {
                Button(action: secondary.1) { Text(secondary.0).foregroundColor(.white.opacity(0.7)) }
            }
        }
    }
}

// Statements + return are legal in a plain function; the #Preview body stays a
// single expression (ViewBuilder result builders reject explicit `return`).
private func migrationPreview(
    _ phase: String,
    amount: String = "",
    error: String = "",
    operations: Int = 0,
    planned: Int = 0,
    residuals: Int = 0
) -> MigrationPromptContentView {
    let vm = MigrationPromptViewModel()
    vm.visible = true
    vm.phase = phase
    vm.amount = amount
    vm.errorMessage = error
    vm.operationCount = operations
    vm.plannedOperations = planned
    vm.residualCount = residuals
    return MigrationPromptContentView(viewModel: vm, onStart: {}, onRetry: {}, onDismiss: {})
}

#Preview("Prompt") { migrationPreview("idle", amount: "500 USDC") }
#Preview("Proving") { migrationPreview("exiting", amount: "500 USDC") }
#Preview("In flight") { migrationPreview("withdrawing", amount: "500 USDC", operations: 1, planned: 3) }
#Preview("Done") { migrationPreview("done", amount: "500 USDC") }
#Preview("Done with residuals") { migrationPreview("done", amount: "500 USDC", residuals: 1) }
#Preview("Address prompt") { migrationPreview("addressUpdatePrompt") }
#Preview("Updating address") { migrationPreview("updatingAddress") }
#Preview("Address pending") { migrationPreview("addressUpdatePending") }
#Preview("Failed") { migrationPreview("failed", error: "L1 network was busy") }
