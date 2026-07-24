import ExpoModulesCore

// STAGED, UNVERIFIED (needs an Xcode build). Registers the migration start
// sheet + its props/events.
public class NativeMigrationStartSheetModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeMigrationStartSheet")

        View(NativeMigrationStartSheetExpoView.self) {
            Events("onStart", "onContinue", "onLearnMore", "onDismiss")

            Prop("visible") { (view, value: Bool?) in
                DispatchQueue.main.async { view.viewModel.visible = value ?? false }
            }
            Prop("step") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.step = value ?? "pitch" }
            }
        }
    }
}
