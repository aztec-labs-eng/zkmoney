import ExpoModulesCore

public class NativeContactPaymentHistoryModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeContactPaymentHistory")

        View(NativeContactPaymentHistoryExpoView.self) {
            Events("onBack", "onSend", "onRequest", "onMoreTap", "onSendText", "onAccept", "onBlock")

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

            // "accepted" (default) renders composer + Send/Request footer.
            // "request" hides both and shows an Accept/Block banner.
            Prop("conversationKind") { (view, kind: String?) in
                DispatchQueue.main.async {
                    view.viewModel.conversationKind = kind ?? "accepted"
                }
            }

            // "tag" (default) renders contactName + @tag.
            // "address" renders a truncated EIP-55 header and hides Send/Request
            // regardless of conversationKind (non-Obsidion peer).
            Prop("senderKind") { (view, kind: String?) in
                DispatchQueue.main.async {
                    view.viewModel.senderKind = kind ?? "tag"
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
