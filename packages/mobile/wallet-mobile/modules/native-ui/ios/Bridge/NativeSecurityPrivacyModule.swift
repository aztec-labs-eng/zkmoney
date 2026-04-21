import ExpoModulesCore

public class NativeSecurityPrivacyModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeSecurityPrivacy")

        View(NativeSecurityPrivacyExpoView.self) {
            Events("onBack", "onItemTap", "onBiometricsToggle", "onBackupAccountTap")

            Prop("visible") { (view, visible: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.visible = visible ?? false
                }
            }

            Prop("level") { (view, level: String?) in
                DispatchQueue.main.async {
                    view.viewModel.level = SecurityLevelValue.from(level)
                }
            }

            Prop("authenticationItems") { (view, itemsJson: String?) in
                DispatchQueue.main.async {
                    view.viewModel.authenticationItems = SecurityItemData.parse(itemsJson)
                }
            }

            Prop("backupItems") { (view, itemsJson: String?) in
                DispatchQueue.main.async {
                    view.viewModel.backupItems = SecurityItemData.parse(itemsJson)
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
