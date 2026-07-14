import ExpoModulesCore

public class NativeWithdrawFundsModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeWithdrawFunds")

        View(NativeWithdrawFundsExpoView.self) {
            Events(
                "onBack",
                "onAmountEntered",
                "onConfirmTap",
                "onDone",
                "onRetry",
                "onRequestLocalCancel"
            )

            Prop("visible") { (view, visible: Bool?) in
                DispatchQueue.main.async { view.viewModel.visible = visible ?? false }
            }

            Prop("recipientAddress") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.recipientAddress = value ?? "" }
            }

            Prop("recipientAlias") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.recipientAlias = value ?? "" }
            }

            Prop("recipientProvenance") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.recipientProvenance = value ?? "saved-recipient" }
            }

            Prop("step") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.step = value ?? "amount" }
            }

            Prop("amount") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.amount = value ?? "" }
            }

            Prop("balance") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.balanceDisplay = value ?? "" }
            }

            Prop("balanceRaw") { (view, value: Double?) in
                DispatchQueue.main.async { view.viewModel.balanceRaw = value ?? 0 }
            }

            Prop("tokenSymbol") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.tokenSymbol = value ?? "USDC" }
            }

            Prop("etaText") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.etaText = value ?? "" }
            }

            Prop("errorMessage") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.errorMessage = value ?? "" }
            }

            Prop("l1TxHash") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.l1TxHash = value ?? "" }
            }

            Prop("currentUserName") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.currentUserName = value ?? "You" }
            }

            Prop("currentUserHandle") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.currentUserHandle = value ?? "@" }
            }

            // Freezes the SwiftUI-local 40s "Cancel (Ns)" countdown while the
            // passkey/WebAuthn modal is up (manual signature is user-paced).
            Prop("signing") { (view, value: Bool?) in
                DispatchQueue.main.async { view.viewModel.signing = value ?? false }
            }

            // Sent-transfer detail status (Figma 7585-9703 / 7585-9891):
            // "pending" | "completed" | "failed".
            Prop("txStatus") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.txStatus = value ?? "pending" }
            }

            // Best-effort pending ETA text ("3 minutes...") on the detail Status row.
            Prop("statusRemaining") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.statusRemaining = value ?? "" }
            }
        }
    }
}
