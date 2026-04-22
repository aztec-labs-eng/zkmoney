import ExpoModulesCore

public class NativeOnboardingV2VerifyModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeOnboardingV2Verify")

        View(NativeOnboardingV2VerifyExpoView.self) {
            Events("onUsePasskey", "onExit")

            Prop("isLoading") { (view: NativeOnboardingV2VerifyExpoView, value: Bool) in
                view.viewModel.isLoading = value
            }
        }
    }
}
