import ExpoModulesCore

public class NativeBootLoadingModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeBootLoading")

        View(NativeBootLoadingExpoView.self) {
            Events("onResetTap", "onDismissComplete", "onRetryUnlock")

            Prop("errorMessage") { (view, value: String?) in
                DispatchQueue.main.async {
                    view.viewModel.errorMessage = value ?? ""
                }
            }

            Prop("loadingStage") { (view, value: String?) in
                DispatchQueue.main.async {
                    view.viewModel.loadingStage = value ?? ""
                }
            }

            Prop("isDismissing") { (view, value: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.isDismissing = value ?? false
                }
            }

            Prop("unlockErrorMessage") { (view, value: String?) in
                DispatchQueue.main.async {
                    view.viewModel.unlockErrorMessage = value ?? ""
                }
            }
        }
    }
}
