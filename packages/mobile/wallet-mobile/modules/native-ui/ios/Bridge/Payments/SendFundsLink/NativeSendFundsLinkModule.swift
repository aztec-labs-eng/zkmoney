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
                "onRefundCancel",
                "onConfirmRefund",
                "onDone",
                // React owns the amount→confirm step: the draft-carrying "Create
                // link" tap and the confirm-sheet swipe/X dismiss.
                "onCreateLink",
                "onCancelConfirm"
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

            Prop("signing") { (view, signing: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.signing = signing ?? false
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

            Prop("senderName") { (view, senderName: String?) in
                DispatchQueue.main.async {
                    view.viewModel.senderName = senderName ?? ""
                }
            }

            Prop("senderHandle") { (view, senderHandle: String?) in
                DispatchQueue.main.async {
                    view.viewModel.senderHandle = senderHandle ?? ""
                }
            }

            Prop("balance") { (view, balance: Double?) in
                DispatchQueue.main.async {
                    view.viewModel.balance = balance ?? 0
                }
            }

            Prop("userAddress") { (view, userAddress: String?) in
                DispatchQueue.main.async {
                    view.viewModel.userAddress = userAddress ?? ""
                }
            }

            Prop("successDetail") { (view, detail: [String: Any]?) in
                DispatchQueue.main.async {
                    view.viewModel.successDetail = NativeSendFundsLinkExpoView.parseSuccessDetail(detail)
                }
            }

            Prop("showTestExpiryOption") { (view, show: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.showTestExpiryOption = show ?? false
                }
            }
        }
    }
}
