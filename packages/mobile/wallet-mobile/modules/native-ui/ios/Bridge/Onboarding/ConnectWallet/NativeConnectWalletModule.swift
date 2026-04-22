import ExpoModulesCore

public class NativeConnectWalletModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeConnectWallet")

        View(NativeConnectWalletExpoView.self) {
            Events(
                "onWalletTap",
                "onOtherWalletsTap",
                "onTransferManuallyTap",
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
                        isRecent: dict["isRecent"] as? Bool ?? false
                    )
                }
                DispatchQueue.main.async {
                    view.viewModel.wallets = decoded
                }
            }

            Prop("connectionStatus") { (view, status: String?) in
                DispatchQueue.main.async {
                    view.viewModel.connectionStatus = status ?? "disconnected"
                }
            }

            Prop("connectedWalletId") { (view, walletId: String?) in
                DispatchQueue.main.async {
                    view.viewModel.connectedWalletId = walletId
                }
            }
        }
    }
}
