import ExpoModulesCore

public class NativeOnboardingV3WelcomeModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeOnboardingV3Welcome")

        View(NativeOnboardingV3WelcomeExpoView.self) {
            Events(
                "onLetsGo",
                "onSelectAccount",
                "onDismissAccountPicker",
                "onShowAllPasskeys",
                "onCreateWithSecurityKey",
                "onRecoverWithSecurityKey",
                "onSecurityKeyWarningAck",
                "onSecurityKeyWarningDecline"
            )

            Prop("usertag") { (view: NativeOnboardingV3WelcomeExpoView, value: String) in
                view.viewModel.usertag = value
            }

            Prop("securityKeySupported") { (view: NativeOnboardingV3WelcomeExpoView, value: Bool) in
                view.viewModel.securityKeySupported = value
            }

            Prop("showSecurityKeyWarning") { (view: NativeOnboardingV3WelcomeExpoView, value: Bool) in
                view.viewModel.showSecurityKeyWarning = value
            }

            Prop("savedUsertags") { (view: NativeOnboardingV3WelcomeExpoView, value: [String]) in
                view.viewModel.savedUsertags = value
            }

            Prop("phase") { (view: NativeOnboardingV3WelcomeExpoView, value: String) in
                view.viewModel.phase = OnboardingV3Phase(rawValue: value) ?? .idle
            }

            Prop("errorMessage") { (view: NativeOnboardingV3WelcomeExpoView, value: String) in
                view.viewModel.errorMessage = value
            }
        }
    }
}
