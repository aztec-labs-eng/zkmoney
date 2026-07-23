import ExpoModulesCore

public class NativeReceiveMoneyLinkModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeReceiveMoneyLink")

        View(NativeReceiveMoneyLinkExpoView.self) {
            Events(
                "onCreateLink",
                "onCopyLink",
                "onShareLink",
                "onBack"
            )

            Prop("visible") { (view, visible: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.visible = visible ?? false
                }
            }

            Prop("step") { (view, step: String?) in
                DispatchQueue.main.async {
                    view.viewModel.step = step ?? "form"
                }
            }

            Prop("userAddress") { (view, value: String?) in
                DispatchQueue.main.async {
                    view.viewModel.userAddress = value ?? ""
                }
            }

            Prop("linkUrl") { (view, value: String?) in
                DispatchQueue.main.async {
                    view.viewModel.linkUrl = value ?? ""
                }
            }

            Prop("linkDisplay") { (view, value: String?) in
                DispatchQueue.main.async {
                    view.viewModel.linkDisplay = value ?? ""
                }
            }

            Prop("amountLabel") { (view, value: String?) in
                DispatchQueue.main.async {
                    view.viewModel.amountLabel = value ?? ""
                }
            }

            Prop("note") { (view, value: String?) in
                DispatchQueue.main.async {
                    view.viewModel.note = value ?? ""
                }
            }

            Prop("showTestExpiryOption") { (view, show: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.showTestExpiryOption = show ?? false
                }
            }

            Prop("expiryLabel") { (view, value: String?) in
                DispatchQueue.main.async {
                    view.viewModel.expiryLabel = value ?? ""
                }
            }
        }
    }
}
