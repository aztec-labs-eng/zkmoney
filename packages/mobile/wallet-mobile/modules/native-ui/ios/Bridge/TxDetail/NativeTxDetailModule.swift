import ExpoModulesCore

public class NativeTxDetailModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeTxDetail")

        View(NativeTxDetailExpoView.self) {
            Events(
                "onClose",
                "onRequestRowCancel",
                "onOpenExplorer",
                "onCopyLink",
                "onShareLink",
                "onShowContact",
                "onCancelReclaim"
            )

            Prop("detail") { (view, json: String?) in
                let parsed = NativeTxDetailExpoView.decode(json)
                DispatchQueue.main.async { view.viewModel.detail = parsed }
            }
        }
    }
}
