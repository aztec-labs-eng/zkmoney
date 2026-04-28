import ExpoModulesCore

public class NativeOnboardingV2WelcomeModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeOnboardingV2Welcome")

        View(NativeOnboardingV2WelcomeExpoView.self) {
            Events("onContinue", "onExit")

            Prop("handle") { (view: NativeOnboardingV2WelcomeExpoView, value: String) in
                view.viewModel.handle = value
            }

            Prop("displayName") { (view: NativeOnboardingV2WelcomeExpoView, value: String) in
                view.viewModel.displayName = value
            }
        }
    }
}
