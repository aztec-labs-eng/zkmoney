import ExpoModulesCore

public class NativeOnboardingV3TutorialModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeOnboardingV3Tutorial")

        View(NativeOnboardingV3TutorialExpoView.self) {
            Events("onComplete")

            Prop("usertag") { (view: NativeOnboardingV3TutorialExpoView, value: String) in
                view.viewModel.usertag = value
            }
        }
    }
}
