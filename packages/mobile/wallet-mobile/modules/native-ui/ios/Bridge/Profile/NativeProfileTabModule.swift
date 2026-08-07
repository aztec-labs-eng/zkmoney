import ExpoModulesCore

public class NativeProfileTabModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeProfileTab")

        View(NativeProfileTabExpoView.self) {
            Events(
                "onBack",
                "onShowTagQR",
                "onReferralTap",
                "onAccountPrivacyTap",
                "onSecurityPrivacyTap",
                "onSecretKeyTap",
                "onNotificationsToggle",
                "onDevModeToggle",
                "onOpenExternalUrl",
                "onShowOnboardingTap",
                "onResetTap",
                "onFullResetTap"
            )

            Prop("visible") { (view, visible: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.visible = visible ?? false
                }
            }

            Prop("tag") { (view, tag: String?) in
                DispatchQueue.main.async {
                    // `nil` / empty string means "no tag claimed yet" — Swift renders CTA.
                    view.viewModel.tag = (tag?.isEmpty == false) ? tag : nil
                }
            }

            Prop("registrationState") { (view, value: String?) in
                DispatchQueue.main.async {
                    view.viewModel.registrationState = value ?? "none"
                }
            }

            Prop("referralEnabled") { (view, enabled: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.referralEnabled = enabled ?? false
                }
            }

            Prop("referralAmountLabel") { (view, label: String?) in
                DispatchQueue.main.async {
                    view.viewModel.referralAmountLabel = label ?? ""
                }
            }

            Prop("referralPerInviteLabel") { (view, label: String?) in
                DispatchQueue.main.async {
                    view.viewModel.referralPerInviteLabel = label ?? ""
                }
            }

            Prop("notificationsEnabled") { (view, enabled: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.notificationsEnabled = enabled ?? false
                }
            }

            Prop("devModeEnabled") { (view, enabled: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.devModeEnabled = enabled ?? false
                }
            }

            Prop("appVersion") { (view, version: String?) in
                DispatchQueue.main.async {
                    view.viewModel.appVersion = version ?? ""
                }
            }

            Prop("securityHasIssues") { (view, hasIssues: Bool?) in
                DispatchQueue.main.async {
                    view.viewModel.securityHasIssues = hasIssues ?? false
                }
            }
        }
    }
}
