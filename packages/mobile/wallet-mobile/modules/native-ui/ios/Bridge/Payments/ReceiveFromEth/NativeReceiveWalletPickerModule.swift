import ExpoModulesCore

public class NativeReceiveWalletPickerModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeReceiveWalletPicker")

        View(NativeReceiveWalletPickerExpoView.self) {
            Events(
                "onWalletTap",
                "onHelpTap",
                "onBack"
            )

            Prop("visible") { (view, visible: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.visible = visible ?? false
                }
            }

            Prop("wallets") { (view, wallets: [[String: Any]]?) in
                let decoded: [WalletItem] = (wallets ?? []).compactMap { dict in
                    guard let id = dict["id"] as? String,
                          let name = dict["name"] as? String else { return nil }
                    return WalletItem(
                        id: id,
                        name: name,
                        imageUrl: dict["imageUrl"] as? String,
                        isConnected: dict["isConnected"] as? Bool ?? false,
                        isRecent: dict["isRecent"] as? Bool ?? false,
                        logoName: dict["logoName"] as? String
                    )
                }
                DispatchQueue.main.async {
                    view.viewModel.wallets = decoded
                }
            }
        }
    }
}
