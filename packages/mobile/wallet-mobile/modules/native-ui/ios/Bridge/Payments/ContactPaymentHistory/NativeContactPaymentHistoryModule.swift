import ExpoModulesCore

public class NativeContactPaymentHistoryModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeContactPaymentHistory")

        View(NativeContactPaymentHistoryExpoView.self) {
            Events("onBack", "onSend", "onRequest", "onMoreTap")

            Prop("visible") { (view, visible: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.visible = visible ?? false
                }
            }

            Prop("contactName") { (view, name: String?) in
                DispatchQueue.main.async {
                    view.viewModel.contactName = name ?? ""
                }
            }

            Prop("contactTag") { (view, tag: String?) in
                DispatchQueue.main.async {
                    view.viewModel.contactTag = tag ?? ""
                }
            }

            Prop("transactions") { (view, json: String?) in
                guard let json = json,
                      let data = json.data(using: .utf8),
                      let items = try? JSONDecoder().decode([NativeTransactionItem].self, from: data) else {
                    DispatchQueue.main.async { view.viewModel.transactions = [] }
                    return
                }
                DispatchQueue.main.async { view.viewModel.transactions = items }
            }
        }
    }
}
