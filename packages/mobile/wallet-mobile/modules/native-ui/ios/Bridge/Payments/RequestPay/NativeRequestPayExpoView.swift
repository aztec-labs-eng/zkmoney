import ExpoModulesCore
import SwiftUI

public final class NativeRequestPayExpoView: ExpoView {
    private var hostingController: UIHostingController<RequestPayContentView>?
    let viewModel = RequestPayViewModel()

    let onBack = EventDispatcher()
    let onSendTap = EventDispatcher()
    let onDeclineTap = EventDispatcher()
    let onCancelSending = EventDispatcher()
    let onRetry = EventDispatcher()
    let onFinished = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = RequestPayContentView(
                viewModel: viewModel,
                onBack: { [weak self] in self?.onBack() },
                onSendTap: { [weak self] in self?.onSendTap() },
                onDeclineTap: { [weak self] in self?.onDeclineTap() },
                onCancelSending: { [weak self] in self?.onCancelSending() },
                onRetry: { [weak self] in self?.onRetry() },
                onFinished: { [weak self] in self?.onFinished() }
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
