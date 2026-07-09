import ExpoModulesCore

public class NativeContactsModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeContacts")

        View(NativeContactsExpoView.self) {
            Events("onBack", "onContactTap", "onAddContactTap", "onResolveTagRequest", "onShowMyCode")

            Prop("visible") { (view, visible: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.visible = visible ?? false
                }
            }

            Prop("resolvedTag") { (view, value: String?) in
                DispatchQueue.main.async {
                    let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines)
                    view.viewModel.resolvedTag = (trimmed?.isEmpty == false) ? trimmed : nil
                }
            }

            Prop("resolveStatus") { (view, value: String?) in
                DispatchQueue.main.async {
                    let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines)
                    view.viewModel.resolveStatus = (trimmed?.isEmpty == false) ? trimmed : nil
                }
            }

            Prop("isSavingContact") { (view, value: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.isSavingContact = value ?? false
                }
            }

            Prop("saveErrorMessage") { (view, value: String?) in
                DispatchQueue.main.async {
                    let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines)
                    view.viewModel.saveErrorMessage = (trimmed?.isEmpty == false) ? trimmed : nil
                }
            }

            Prop("contacts") { (view, json: String?) in
                guard let json = json, let data = json.data(using: .utf8) else {
                    DispatchQueue.main.async { view.viewModel.contacts = [] }
                    return
                }
                struct ContactJSON: Decodable {
                    let id: String
                    let name: String
                    let tag: String
                    let address: String?
                    let addressKind: String?
                }
                guard let items = try? JSONDecoder().decode([ContactJSON].self, from: data) else {
                    DispatchQueue.main.async { view.viewModel.contacts = [] }
                    return
                }
                DispatchQueue.main.async {
                    view.viewModel.contacts = items.map {
                        ContactOption(
                            id: $0.id,
                            name: $0.name,
                            tag: $0.tag,
                            address: $0.address,
                            addressKind: $0.addressKind
                        )
                    }
                }
            }
        }
    }
}
