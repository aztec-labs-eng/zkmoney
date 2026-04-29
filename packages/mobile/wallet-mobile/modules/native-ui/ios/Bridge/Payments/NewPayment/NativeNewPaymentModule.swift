import ExpoModulesCore

public class NativeNewPaymentModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeNewPayment")

        View(NativeNewPaymentExpoView.self) {
            Events(
                "onBack",
                "onContactTap",
                "onAddContactTap",
                "onGoToContactsTap",
                "onPaymentMethodTap",
                "onDepositTap"
            )

            Prop("visible") { (view, visible: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.visible = visible ?? false
                }
            }

            Prop("showBack") { (view, showBack: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.showBack = showBack ?? true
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
