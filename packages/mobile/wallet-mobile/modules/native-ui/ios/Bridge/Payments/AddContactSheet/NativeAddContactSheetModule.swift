import ExpoModulesCore

public class NativeAddContactSheetModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeAddContactSheet")

        View(NativeAddContactSheetExpoView.self) {
            Events(
                "onDismiss",
                "onSubmit",
                "onContactTap",
                "onDirectoryTap",
                "onScanTap",
                "onPaymentLinkTap",
                "onOnchainTransferTap"
            )

            Prop("visible") { (view, visible: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.visible = visible ?? false
                }
            }

            Prop("initialTag") { (view, initialTag: String?) in
                DispatchQueue.main.async {
                    view.viewModel.setInitialTag(initialTag ?? "")
                }
            }

            Prop("isResolving") { (view, isResolving: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.isResolving = isResolving ?? false
                }
            }

            Prop("errorMessage") { (view, errorMessage: String?) in
                DispatchQueue.main.async {
                    view.viewModel.errorMessage = errorMessage ?? ""
                }
            }

            Prop("savedContacts") { (view, json: String?) in
                let parsed = decodeContactList(json)
                DispatchQueue.main.async { view.viewModel.savedContacts = parsed }
            }

            Prop("directoryContacts") { (view, json: String?) in
                let parsed = decodeContactList(json)
                DispatchQueue.main.async { view.viewModel.directoryContacts = parsed }
            }
        }
    }
}

// JSON helper — same shape used by NativeNewPaymentView and NativeContactsView.
private func decodeContactList(_ json: String?) -> [ContactOption] {
    guard let json = json, let data = json.data(using: .utf8) else { return [] }
    struct ContactJSON: Decodable {
        let id: String
        let name: String
        let tag: String
        let address: String?
        let addressKind: String?
    }
    guard let items = try? JSONDecoder().decode([ContactJSON].self, from: data) else {
        return []
    }
    return items.map {
        ContactOption(
            id: $0.id,
            name: $0.name,
            tag: $0.tag,
            address: $0.address,
            addressKind: $0.addressKind
        )
    }
}
