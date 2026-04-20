import ExpoModulesCore

public class NativeContactPaymentHistoryModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeContactPaymentHistory")

        View(NativeContactPaymentHistoryExpoView.self) {
            Events("onBack", "onSend", "onRequest", "onMoreTap", "onSendText")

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

            // JSON array of `NativeConversationItem` — union of transactions,
            // verified payment metadata, and text messages. Replaces the
            // single-purpose `transactions` prop so the chat surface can
            // interleave XMTP messages with PXE transactions.
            Prop("items") { (view, json: String?) in
                guard let json = json,
                      let data = json.data(using: .utf8),
                      let items = try? JSONDecoder().decode([NativeConversationItem].self, from: data) else {
                    DispatchQueue.main.async { view.viewModel.items = [] }
                    return
                }
                DispatchQueue.main.async { view.viewModel.items = items }
            }
        }
    }
}
