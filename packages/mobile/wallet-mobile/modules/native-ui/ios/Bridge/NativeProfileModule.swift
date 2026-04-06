import ExpoModulesCore

public class NativeProfileModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeProfile")

        View(NativeProfileExpoView.self) {
            Events("onBack", "onEditTag", "onRecoverSigningKey")

            Prop("visible") { (view, visible: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.visible = visible ?? false
                }
            }

            Prop("tag") { (view, tag: String?) in
                DispatchQueue.main.async {
                    view.viewModel.tag = tag ?? ""
                }
            }

            Prop("l2Address") { (view, l2Address: String?) in
                DispatchQueue.main.async {
                    view.viewModel.l2Address = l2Address ?? ""
                }
            }

            Prop("isEditing") { (view, isEditing: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.isEditing = isEditing ?? false
                }
            }

            Prop("editError") { (view, editError: String?) in
                DispatchQueue.main.async {
                    view.viewModel.editError = editError ?? ""
                }
            }

            Prop("isRecovering") { (view, isRecovering: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.isRecovering = isRecovering ?? false
                }
            }

            Prop("recoveryStatus") { (view, recoveryStatus: String?) in
                DispatchQueue.main.async {
                    view.viewModel.recoveryStatus = recoveryStatus ?? ""
                }
            }
        }
    }
}
