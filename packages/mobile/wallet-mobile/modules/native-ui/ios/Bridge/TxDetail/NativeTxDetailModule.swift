import ExpoModulesCore

public class NativeTxDetailModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeTxDetail")

        View(NativeTxDetailExpoView.self) {
            Events(
                "onClose",
                "onDelete",
                "onRequestRowCancel",
                "onOpenExplorer"
            )

            Prop("detail") { (view, json: String?) in
                let parsed = NativeTxDetailExpoView.decode(json)
                DispatchQueue.main.async { view.viewModel.detail = parsed }
            }
        }
    }
}
