import ExpoModulesCore

public class NativeOnboardingV2VerifyModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeOnboardingV2Verify")

        View(NativeOnboardingV2VerifyExpoView.self) {
            Events("onUsePasskey", "onExit")
        }
    }
}
