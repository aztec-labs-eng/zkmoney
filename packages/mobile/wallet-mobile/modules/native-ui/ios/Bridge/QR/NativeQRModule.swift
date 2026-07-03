import ExpoModulesCore

public class NativeQRModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeQR")

        View(NativeQRExpoView.self) {
            Events(
                "onBack",
                "onShare",
                "onCopy",
                "onScanResult"
            )

            Prop("visible") { (view, value: Bool?) in
                DispatchQueue.main.async { view.viewModel.visible = value ?? false }
            }
            Prop("payload") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.payload = value ?? "" }
            }
            Prop("displayLabel") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.displayLabel = value }
            }
        }
    }
}
