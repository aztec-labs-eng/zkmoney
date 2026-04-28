import ExpoModulesCore

public class NativeQRModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeQR")

        View(NativeQRExpoView.self) {
            Events(
                "onBack",
                "onHelp",
                "onShare",
                "onScan",
                "onScanResult"
            )

            Prop("visible") { (view, value: Bool?) in
                DispatchQueue.main.async { view.viewModel.visible = value ?? false }
            }
            Prop("userName") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.userName = value ?? "" }
            }
            Prop("userHandle") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.userHandle = value ?? "" }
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
