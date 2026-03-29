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
        }
    }
}
