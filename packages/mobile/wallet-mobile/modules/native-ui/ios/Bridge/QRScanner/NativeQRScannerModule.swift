import ExpoModulesCore

public class NativeQRScannerModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeQRScanner")

        View(NativeQRScannerExpoView.self) {
            Events(
                "onClose",
                "onScanResult"
            )
        }
    }
}
