import ExpoModulesCore

public class NativeOnboardingV3WelcomeModule: Module {
    public func definition() -> ModuleDefinition {
        Name("NativeOnboardingV3Welcome")

        View(NativeOnboardingV3WelcomeExpoView.self) {
            Events(
                "onLetsGo",
                "onCreateAccount",
                "onJoinWaitlist",
                "onLogIn",
                "onSelectAccount",
                "onTypeTagManually",
                "onSubmitTag",
                "onClaimTag",
                "onDismissAccountPicker",
                "onShowAllPasskeys",
                "onSecurityKeyWarningAck",
                "onSecurityKeyWarningDecline"
            )

            Prop("variant") { (view: NativeOnboardingV3WelcomeExpoView, value: String) in
                view.viewModel.variant = OnboardingV3WelcomeVariant(rawValue: value) ?? .createAccount
            }

            Prop("usertag") { (view: NativeOnboardingV3WelcomeExpoView, value: String) in
                view.viewModel.usertag = value
            }

            Prop("loginUsertag") { (view: NativeOnboardingV3WelcomeExpoView, value: String) in
                view.viewModel.loginUsertag = value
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

            Prop("showSecurityKeyWarning") { (view: NativeOnboardingV3WelcomeExpoView, value: Bool) in
                view.viewModel.showSecurityKeyWarning = value
            }
        }
    }
}
