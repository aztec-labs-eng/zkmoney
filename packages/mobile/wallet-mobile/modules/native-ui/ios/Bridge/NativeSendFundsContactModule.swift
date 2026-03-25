import ExpoModulesCore

public class NativeSendFundsContactModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeSendFundsContact")

        View(NativeSendFundsContactExpoView.self) {
            Events(
                "onBack",
                "onRequestTap",
                "onSendTap"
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
        }
    }
}
