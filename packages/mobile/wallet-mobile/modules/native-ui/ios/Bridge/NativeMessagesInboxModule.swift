import ExpoModulesCore

public class NativeMessagesInboxModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeMessagesInbox")

        View(NativeMessagesInboxExpoView.self) {
            Events("onClose", "onAccept", "onBlock", "onConversationTap")

            Prop("visible") { (view, visible: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.visible = visible ?? false
                }
            }

            Prop("acceptedJson") { (view, json: String?) in
                let parsed = Self.decode(json)
                DispatchQueue.main.async { view.viewModel.accepted = parsed }
            }

            Prop("requestsJson") { (view, json: String?) in
                let parsed = Self.decode(json)
                DispatchQueue.main.async { view.viewModel.requests = parsed }
            }
        }
    }

    private static func decode(_ json: String?) -> [InboxConversationItem] {
        guard let json = json,
              let data = json.data(using: .utf8),
              let items = try? JSONDecoder().decode([InboxConversationItem].self, from: data)
        else {
            return []
        }
        return items
    }
}
