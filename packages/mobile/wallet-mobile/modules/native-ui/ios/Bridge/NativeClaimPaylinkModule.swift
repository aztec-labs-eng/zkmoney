import ExpoModulesCore

public class NativeClaimPaylinkModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeClaimPaylink")

        View(NativeClaimPaylinkExpoView.self) {
            Events(
                "onBack",
                "onUrlPasted",
                "onClaimDirect",
                "onClaimWithApple",
                "onClaimWithGoogle",
                "onDone",
                "onRetry"
            )

            Prop("visible") { (view, visible: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.visible = visible ?? false
                }
            }

            Prop("step") { (view, step: String?) in
                DispatchQueue.main.async {
                    view.viewModel.step = step ?? "input"
                }
            }

            Prop("parsedAmount") { (view, amount: String?) in
                DispatchQueue.main.async {
                    view.viewModel.parsedAmount = amount ?? ""
                }
            }

            Prop("parsedType") { (view, type: String?) in
                DispatchQueue.main.async {
                    view.viewModel.parsedType = type ?? ""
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

            Prop("errorMessage") { (view, errorMessage: String?) in
                DispatchQueue.main.async {
                    view.viewModel.errorMessage = errorMessage ?? ""
                }
            }
        }
    }
}
