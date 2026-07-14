import ExpoModulesCore
import SwiftUI

public final class NativeContactAmountFlowExpoView: ExpoView {
    private var hostingController: UIHostingController<ContactAmountFlowContentView>?
    let viewModel = ContactAmountFlowViewModel()

    let onBack = EventDispatcher()
    let onAmountEntered = EventDispatcher()
    let onConfirmTap = EventDispatcher()
    let onCancelConfirm = EventDispatcher()
    let onDone = EventDispatcher()
    let onRetry = EventDispatcher()
    let onRequestLocalCancel = EventDispatcher()
    let onViewActivity = EventDispatcher()
    let onRetryCancel = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = ContactAmountFlowContentView(
                viewModel: viewModel,
                onBack: { [weak self] in self?.onBack() },
                onAmountEntered: { [weak self] amount in
                    self?.onAmountEntered(["amount": String(amount)])
                },
                onConfirmTap: { [weak self] in self?.onConfirmTap() },
                onCancelConfirm: { [weak self] in self?.onCancelConfirm() },
                onDone: { [weak self] in self?.onDone() },
                onRetry: { [weak self] in self?.onRetry() },
                onRequestLocalCancel: { [weak self] in self?.onRequestLocalCancel() },
                onViewActivity: { [weak self] in self?.onViewActivity() },
                onRetryCancel: { [weak self] in self?.onRetryCancel() }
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
