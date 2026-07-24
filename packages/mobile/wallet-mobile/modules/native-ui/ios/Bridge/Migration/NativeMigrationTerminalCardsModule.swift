import ExpoModulesCore

// STAGED, UNVERIFIED (needs an Xcode build). Registers the terminal migration cards
// view + its props/events. Add "NativeMigrationTerminalCardsModule" to expo-module.config.json.
public class NativeMigrationTerminalCardsModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeMigrationTerminalCards")

        View(NativeMigrationTerminalCardsExpoView.self) {
            Events("onRetry", "onDismiss")

            Prop("visible") { (view, value: Bool?) in
                DispatchQueue.main.async { view.viewModel.visible = value ?? false }
            }
            Prop("phase") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.phase = value ?? "idle" }
            }
            Prop("amount") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.amount = value ?? "" }
            }
            Prop("residualCount") { (view, value: Int?) in
                DispatchQueue.main.async { view.viewModel.residualCount = value ?? 0 }
            }
            Prop("errorMessage") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.errorMessage = value ?? "" }
            }
        }
    }
}
