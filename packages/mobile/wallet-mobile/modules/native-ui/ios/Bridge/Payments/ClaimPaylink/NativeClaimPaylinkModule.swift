import ExpoModulesCore

public class NativeClaimPaylinkModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeClaimPaylink")

        View(NativeClaimPaylinkExpoView.self) {
            Events(
                "onBack",
                "onUrlPasted",
                "onClaimDirect",
                "onClaimCached",
                "onClaimWithApple",
                "onClaimWithGoogle",
                "onCancelClaim",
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

            Prop("parsedEmail") { (view, email: String?) in
                DispatchQueue.main.async {
                    view.viewModel.parsedEmail = email ?? ""
                }
            }

            Prop("parsedMemo") { (view, memo: String?) in
                DispatchQueue.main.async {
                    view.viewModel.parsedMemo = memo ?? ""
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

            Prop("signing") { (view, signing: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.signing = signing ?? false
                }
            }

            Prop("errorMessage") { (view, errorMessage: String?) in
                DispatchQueue.main.async {
                    view.viewModel.errorMessage = errorMessage ?? ""
                }
            }

            Prop("hasCachedProof") { (view, hasCachedProof: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.hasCachedProof = hasCachedProof ?? false
                }
            }

            Prop("cachedEmail") { (view, cachedEmail: String?) in
                DispatchQueue.main.async {
                    view.viewModel.cachedEmail = cachedEmail ?? ""
                }
            }

            Prop("counterparty") { (view, counterparty: String?) in
                DispatchQueue.main.async {
                    view.viewModel.counterparty = counterparty ?? ""
                }
            }
        }
    }
}
