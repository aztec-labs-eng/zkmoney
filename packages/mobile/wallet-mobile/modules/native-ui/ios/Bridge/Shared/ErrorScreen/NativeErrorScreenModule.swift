import ExpoModulesCore

public class NativeErrorScreenModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeErrorScreen")

        View(NativeErrorScreenExpoView.self) {
            Events("onAction", "onDismiss")

            Prop("primaryText") { (view, primaryText: String?) in
                DispatchQueue.main.async {
                    view.viewModel.primaryText = primaryText ?? ""
                }
            }

            Prop("secondaryText") { (view, secondaryText: String?) in
                DispatchQueue.main.async {
                    view.viewModel.secondaryText = secondaryText ?? ""
                }
            }

            Prop("buttonLabel") { (view, buttonLabel: String?) in
                DispatchQueue.main.async {
                    view.viewModel.buttonLabel = buttonLabel ?? ""
                }
            }

            // Stand-in for Swift's `onDismiss != nil` semantics. Expo Modules
            // can't introspect whether the JS callback is wired, so callers
            // pass `dismissable={true}` explicitly to render the close button.
            Prop("dismissable") { (view, dismissable: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.dismissable = dismissable ?? false
                }
            }
        }
    }
}
