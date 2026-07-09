import ExpoModulesCore

public class NativeOnchainWithdrawModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeOnchainWithdraw")

        View(NativeOnchainWithdrawExpoView.self) {
            Events("onBack", "onSubmit", "onEditWallet", "onDeleteWallet", "onConnectWallet")

            Prop("visible") { (view, visible: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.visible = visible ?? false
                }
            }

            Prop("startMode") { (view, value: String?) in
                DispatchQueue.main.async {
                    view.viewModel.startMode = value ?? "recent"
                }
            }

            Prop("recentWallets") { (view, json: String?) in
                let wallets = parseRecentWallets(json)
                DispatchQueue.main.async {
                    view.viewModel.recentWallets = wallets
                }
            }

            Prop("balance") { (view, value: String?) in
                DispatchQueue.main.async {
                    view.viewModel.balanceDisplay = value ?? ""
                }
            }

            Prop("balanceRaw") { (view, value: Double?) in
                DispatchQueue.main.async {
                    view.viewModel.balanceRaw = value ?? 0
                }
            }

            Prop("tokenSymbol") { (view, value: String?) in
                DispatchQueue.main.async {
                    view.viewModel.tokenSymbol = value ?? "USDC"
                }
            }

            Prop("etaText") { (view, value: String?) in
                DispatchQueue.main.async {
                    view.viewModel.etaText = value ?? "~15 minutes"
                }
            }

            Prop("prefillAddress") { (view, value: String?) in
                DispatchQueue.main.async {
                    view.viewModel.prefillAddress = value ?? ""
                }
            }

            Prop("prefillAlias") { (view, value: String?) in
                DispatchQueue.main.async {
                    view.viewModel.prefillAlias = value ?? ""
                }
            }

            Prop("prefillProvenance") { (view, value: String?) in
                DispatchQueue.main.async {
                    view.viewModel.prefillProvenance = value ?? "deposit-attested"
                }
            }
        }
    }
}

private struct RecentWalletJSON: Decodable {
    let id: String
    let address: String
    let provider: String?
    let alias: String?
    let imageUrl: String?
    let provenance: String?
}

private func parseRecentWallets(_ json: String?) -> [OnchainWithdrawRecentWallet] {
    guard let json = json, let data = json.data(using: .utf8) else {
        return []
    }
    guard let items = try? JSONDecoder().decode([RecentWalletJSON].self, from: data) else {
        return []
    }
    return items.map {
        OnchainWithdrawRecentWallet(
            id: $0.id,
            address: $0.address,
            provider: $0.provider ?? "unknown",
            alias: $0.alias ?? "",
            imageUrl: $0.imageUrl,
            provenance: $0.provenance ?? "deposit-attested"
        )
    }
}
