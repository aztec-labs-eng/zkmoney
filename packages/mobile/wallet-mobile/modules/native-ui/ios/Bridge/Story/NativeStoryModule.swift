import ExpoModulesCore

public class NativeStoryModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeStory")

        View(NativeStoryExpoView.self) {
            Events(
                "onExit",
                "onComplete"
            )

            Prop("isActive") { (view, value: Bool?) in
                DispatchQueue.main.async { view.viewModel.isActive = value ?? false }
            }
        }
    }
}
