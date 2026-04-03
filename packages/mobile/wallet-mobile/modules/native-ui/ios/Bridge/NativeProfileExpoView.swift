import ExpoModulesCore
import SwiftUI

public final class NativeProfileExpoView: ExpoView {
    private var hostingController: UIHostingController<ProfileContentView>?
    let viewModel = ProfileViewModel()

    let onBack = EventDispatcher()
    let onEditTag = EventDispatcher()
    let onRecoverSigningKey = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = ProfileContentView(
                viewModel: viewModel,
                onBack: { [weak self] in self?.onBack() },
                onEditTag: { [weak self] in self?.onEditTag() },
                onRecoverSigningKey: { [weak self] in self?.onRecoverSigningKey() }
            )
            let hc = UIHostingController(rootView: contentView)
            hc.view.backgroundColor = .clear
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
