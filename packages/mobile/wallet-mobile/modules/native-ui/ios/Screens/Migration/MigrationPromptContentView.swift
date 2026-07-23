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
                            body: "Your balance now lives on the new network. Nothing to back up — your keys carried over.",
                            primary: ("Done", onDismiss)
                        )
                    case "failed":
                        stateCard(
                            title: "Migration paused",
                            body: viewModel.errorMessage.isEmpty ? "Something interrupted the move. You can pick up where it left off." : viewModel.errorMessage,
                            primary: ("Try again", onRetry),
                            secondary: ("Not now", onDismiss)
                        )
                    case "addressUpdatePending":
                        stateCard(
                            title: "Finish updating your address",
                            body: "Your funds moved, but your address still points at the old network. Confirm to finish so payments reach you.",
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

    private var progressCard: some View {
        VStack(spacing: 16) {
            ProgressView().tint(.white)
            Text(viewModel.progressLabel)
                .font(.headline)
                .foregroundColor(.white)
                .multilineTextAlignment(.center)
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
private func migrationPreview(_ phase: String, amount: String = "", error: String = "") -> MigrationPromptContentView {
    let vm = MigrationPromptViewModel()
    vm.visible = true
    vm.phase = phase
    vm.amount = amount
    vm.errorMessage = error
    return MigrationPromptContentView(viewModel: vm, onStart: {}, onRetry: {}, onDismiss: {})
}

#Preview("Prompt") { migrationPreview("idle", amount: "500 USDC") }
#Preview("In flight") { migrationPreview("withdrawing") }
#Preview("Updating address") { migrationPreview("updatingAddress") }
#Preview("Address pending") { migrationPreview("addressUpdatePending") }
#Preview("Failed") { migrationPreview("failed", error: "L1 network was busy") }
