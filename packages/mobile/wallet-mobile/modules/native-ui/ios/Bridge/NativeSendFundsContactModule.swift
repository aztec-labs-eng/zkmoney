import ExpoModulesCore

public class NativeSendFundsContactModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeSendFundsContact")

        View(NativeSendFundsContactExpoView.self) {
            Events(
                "onBack",
                "onAmountEntered",
                "onConfirmTap",
                "onDone",
                "onRetry"
            )

            Prop("visible") { (view, visible: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.visible = visible ?? false
                }
            }

            Prop("contactName") { (view, name: String?) in
                DispatchQueue.main.async {
                    view.viewModel.contactName = name ?? ""
                }
            }

            Prop("contactTag") { (view, tag: String?) in
                DispatchQueue.main.async {
                    view.viewModel.contactTag = tag ?? ""
                }
            }

            Prop("step") { (view, step: String?) in
                DispatchQueue.main.async {
                    view.viewModel.step = step ?? "amount"
                }
            }

            Prop("amount") { (view, amount: String?) in
                DispatchQueue.main.async {
                    view.viewModel.displayAmount = amount ?? ""
                }
            }

            Prop("fee") { (view, fee: String?) in
                DispatchQueue.main.async {
                    view.viewModel.fee = fee ?? ""
                }
            }

            Prop("errorMessage") { (view, errorMessage: String?) in
                DispatchQueue.main.async {
                    view.viewModel.errorMessage = errorMessage ?? ""
                }
            }

            Prop("provingStage") { (view, stage: String?) in
                DispatchQueue.main.async {
                    view.viewModel.provingStage = stage ?? ""
                }
            }

            Prop("provingElapsed") { (view, elapsed: Int?) in
                DispatchQueue.main.async {
                    view.viewModel.provingElapsed = elapsed ?? 0
                }
            }
        }
    }
}
