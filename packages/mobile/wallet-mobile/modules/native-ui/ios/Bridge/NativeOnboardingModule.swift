import ExpoModulesCore

public class NativeOnboardingModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeOnboarding")

        View(NativeOnboardingExpoView.self) {
            Events(
                "onNext",
                "onSkip",
                "onCreateAccount",
                "onClaimTag",
                "onMaybeLater"
            )

            Prop("step") { (view, step: String?) in
                DispatchQueue.main.async {
                    view.viewModel.step = step ?? "splash"
                }
            }

            Prop("isCreating") { (view, value: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.isCreating = value ?? false
                }
            }

            Prop("creationStatus") { (view, value: String?) in
                DispatchQueue.main.async {
                    view.viewModel.creationStatus = value ?? ""
                }
            }

            Prop("creationError") { (view, value: String?) in
                DispatchQueue.main.async {
                    view.viewModel.creationError = value ?? ""
                }
            }
        }
    }
}
