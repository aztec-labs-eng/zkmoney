import ExpoModulesCore

public class NativeAddressEntrySheetModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeAddressEntrySheet")

        View(NativeAddressEntrySheetExpoView.self) {
            Events("onDismiss", "onSubmit")

            Prop("visible") { (view, visible: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.visible = visible ?? false
                }
            }

            Prop("title") { (view, title: String?) in
                DispatchQueue.main.async {
                    view.viewModel.title = title ?? "Withdraw to L1"
                }
            }

            Prop("subtitle") { (view, subtitle: String?) in
                DispatchQueue.main.async {
                    view.viewModel.subtitle = subtitle ?? ""
                }
            }

            Prop("initialAddress") { (view, initialAddress: String?) in
                DispatchQueue.main.async {
                    view.viewModel.address = initialAddress ?? ""
                }
            }

            Prop("initialAlias") { (view, initialAlias: String?) in
                DispatchQueue.main.async {
                    view.viewModel.alias = initialAlias ?? ""
                }
            }
        }
    }
}
