import ExpoModulesCore
import SwiftUI

public final class NativeOnboardingV3WelcomeExpoView: ExpoView {
    let viewModel = OnboardingV3WelcomeViewModel()
    private var hostingController: UIHostingController<OnboardingV3WelcomeContentView>?

    let onLetsGo = EventDispatcher()
    let onSelectAccount = EventDispatcher()
    let onDismissAccountPicker = EventDispatcher()
    let onShowAllPasskeys = EventDispatcher()
    let onCreateWithSecurityKey = EventDispatcher()
    let onRecoverWithSecurityKey = EventDispatcher()
    let onSecurityKeyWarningAck = EventDispatcher()
    let onSecurityKeyWarningDecline = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = OnboardingV3WelcomeContentView(
                viewModel: viewModel,
                onLetsGo: { [weak self] in self?.onLetsGo() },
                onSelectAccount: { [weak self] tag in self?.onSelectAccount(["usertag": tag]) },
                onDismissAccountPicker: { [weak self] in self?.onDismissAccountPicker() },
                onShowAllPasskeys: { [weak self] in self?.onShowAllPasskeys() },
                onCreateWithSecurityKey: { [weak self] in self?.onCreateWithSecurityKey() },
                onRecoverWithSecurityKey: { [weak self] in self?.onRecoverWithSecurityKey() },
                onSecurityKeyWarningAck: { [weak self] in self?.onSecurityKeyWarningAck() },
                onSecurityKeyWarningDecline: { [weak self] in self?.onSecurityKeyWarningDecline() }
            )
            let hc = UIHostingController(rootView: contentView)
            hc.view.backgroundColor = .clear
            hc.view.isUserInteractionEnabled = true
            addSubview(hc.view)
            hc.view.translatesAutoresizingMaskIntoConstraints = false
            NSLayoutConstraint.activate([
                hc.view.topAnchor.constraint(equalTo: topAnchor),
                hc.view.bottomAnchor.constraint(equalTo: bottomAnchor),
                hc.view.leadingAnchor.constraint(equalTo: leadingAnchor),
                hc.view.trailingAnchor.constraint(equalTo: trailingAnchor),
            ])
            hostingController = hc

            if let parentVC = self.parentViewController {
                parentVC.addChild(hc)
                hc.didMove(toParent: parentVC)
            }
        }
    }
}
