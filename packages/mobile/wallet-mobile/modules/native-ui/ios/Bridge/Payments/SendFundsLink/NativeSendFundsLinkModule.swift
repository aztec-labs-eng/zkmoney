import ExpoModulesCore

public class NativeSendFundsLinkModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeSendFundsLink")

        View(NativeSendFundsLinkExpoView.self) {
            Events(
                "onBack",
                "onSendTap",
                "onCopyLink",
                "onShareLink",
                "onCancelPaylink",
                "onDone"
            )

            Prop("visible") { (view, visible: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.visible = visible ?? false
                }
            }

            Prop("step") { (view, step: String?) in
                DispatchQueue.main.async {
                    view.viewModel.step = step ?? "amount"
                }
            }

            Prop("amount") { (view, amount: String?) in
                DispatchQueue.main.async {
                    view.viewModel.amount = amount ?? ""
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

            Prop("paylinkUrl") { (view, url: String?) in
                DispatchQueue.main.async {
                    view.viewModel.paylinkUrl = url ?? ""
                }
            }

            Prop("createdTimestamp") { (view, timestamp: String?) in
                DispatchQueue.main.async {
                    view.viewModel.createdTimestamp = timestamp ?? ""
                }
            }

            Prop("errorMessage") { (view, errorMessage: String?) in
                DispatchQueue.main.async {
                    view.viewModel.errorMessage = errorMessage ?? ""
                }
            }
        }
    }
}
