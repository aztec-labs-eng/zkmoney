import ExpoModulesCore

public class NativeReceiveDetailModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeReceiveDetail")

        View(NativeReceiveDetailExpoView.self) {
            Events("onClose")

            Prop("visible") { (view, visible: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.visible = visible ?? false
                }
            }

            Prop("status") { (view, status: String?) in
                DispatchQueue.main.async {
                    view.viewModel.status = status ?? "pending"
                }
            }

            Prop("amount") { (view, amount: String?) in
                DispatchQueue.main.async {
                    view.viewModel.amount = amount ?? ""
                }
            }

            Prop("fromAddress") { (view, address: String?) in
                DispatchQueue.main.async {
                    view.viewModel.fromAddress = address ?? ""
                }
            }

            Prop("dateText") { (view, date: String?) in
                DispatchQueue.main.async {
                    view.viewModel.dateText = date ?? ""
                }
            }

            Prop("feeText") { (view, fee: String?) in
                DispatchQueue.main.async {
                    view.viewModel.feeText = fee ?? "Free"
                }
            }

            Prop("estimatedTime") { (view, time: String?) in
                DispatchQueue.main.async {
                    view.viewModel.estimatedTime = time ?? "~15 minutes"
                }
            }

            Prop("statusRemaining") { (view, remaining: String?) in
                DispatchQueue.main.async {
                    view.viewModel.statusRemaining = remaining ?? ""
                }
            }

            Prop("currency") { (view, currency: String?) in
                DispatchQueue.main.async {
                    view.viewModel.currency = currency ?? "USDC"
                }
            }

            Prop("networkName") { (view, name: String?) in
                DispatchQueue.main.async {
                    view.viewModel.networkName = name ?? "Ethereum (ERC20)"
                }
            }
        }
    }
}
