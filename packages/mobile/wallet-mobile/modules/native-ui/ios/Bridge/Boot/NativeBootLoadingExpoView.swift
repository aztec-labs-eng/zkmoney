import ExpoModulesCore
import SwiftUI

public final class NativeBootLoadingExpoView: ExpoView {
    private var hostingController: UIHostingController<BootLoadingContentView>?
    let viewModel = BootLoadingViewModel()

    let onResetTap = EventDispatcher()
    let onDismissComplete = EventDispatcher()
    let onRetryUnlock = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = BootLoadingContentView(
                viewModel: viewModel,
                onResetTap: { [weak self] in self?.onResetTap() },
                onDismissComplete: { [weak self] in self?.onDismissComplete() },
                onRetryUnlock: { [weak self] in self?.onRetryUnlock() }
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
