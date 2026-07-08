import ExpoModulesCore

public class NativeRequestResultSheetModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeRequestResultSheet")

        View(NativeRequestResultSheetExpoView.self) {
            Events("onFinished")

            Prop("visible") { (view, value: Bool?) in
                DispatchQueue.main.async { view.viewModel.visible = value ?? false }
            }
            Prop("title") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.title = value ?? "" }
            }
            Prop("variant") { (view, value: String?) in
                DispatchQueue.main.async { view.viewModel.variant = value ?? "sent" }
            }
        }
    }
}
