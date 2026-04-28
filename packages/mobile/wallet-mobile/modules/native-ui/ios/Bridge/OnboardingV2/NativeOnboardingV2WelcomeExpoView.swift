import ExpoModulesCore
import SwiftUI

public final class NativeOnboardingV2WelcomeExpoView: ExpoView {
    let viewModel = OnboardingV2WelcomeViewModel()
    let onContinue = EventDispatcher()
    let onExit = EventDispatcher()

    private var hostingController: UIHostingController<OnboardingV2WelcomeView>?

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = OnboardingV2WelcomeView(
                viewModel: viewModel,
                onContinue: { [weak self] in self?.onContinue() },
                onExit: { [weak self] in self?.onExit() }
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
