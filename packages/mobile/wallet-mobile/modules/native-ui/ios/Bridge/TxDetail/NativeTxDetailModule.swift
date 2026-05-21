import ExpoModulesCore

public class NativeTxDetailModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeTxDetail")

        View(NativeTxDetailExpoView.self) {
            Events(
                "onClose",
                "onDelete",
                "onRequestRowCancel",
                "onOpenExplorer",
                "onCopyLink",
                "onShareLink"
            )

            Prop("detail") { (view, json: String?) in
                let parsed = NativeTxDetailExpoView.decode(json)
                DispatchQueue.main.async { view.viewModel.detail = parsed }
            }
        }
    }
}
