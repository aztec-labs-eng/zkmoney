import ExpoModulesCore
import SwiftUI

public final class NativeOnboardingV2VerifyExpoView: ExpoView {
    let viewModel = OnboardingV2VerifyViewModel()
    private var hostingController: UIHostingController<OnboardingV2VerifyPasskeyView>?

    let onUsePasskey = EventDispatcher()
    let onExit = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = OnboardingV2VerifyPasskeyView(
                viewModel: viewModel,
                onUsePasskey: { [weak self] in self?.onUsePasskey() },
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
