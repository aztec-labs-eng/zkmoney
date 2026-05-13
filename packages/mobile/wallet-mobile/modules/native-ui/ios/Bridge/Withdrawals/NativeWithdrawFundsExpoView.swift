import ExpoModulesCore
import SwiftUI

public final class NativeWithdrawFundsExpoView: ExpoView {
    private var hostingController: UIHostingController<WithdrawFundsContentView>?
    let viewModel = WithdrawFundsViewModel()

    let onBack = EventDispatcher()
    let onAmountEntered = EventDispatcher()
    let onConfirmTap = EventDispatcher()
    let onDone = EventDispatcher()
    let onRetry = EventDispatcher()
    // Smoke-feedback round-1: dedicated Cancel-during-proving event.
    // Distinct from `onBack` (which dismisses the modal entirely);
    // `onRequestLocalCancel` fires React's `withdrawFlow.cancel()` and
    // leaves the modal mounted to render the cleaning-up indicator.
    let onRequestLocalCancel = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = WithdrawFundsContentView(
                viewModel: viewModel,
                onBack: { [weak self] in self?.onBack() },
                onAmountEntered: { [weak self] amount in self?.onAmountEntered(["amount": amount]) },
                onConfirmTap: { [weak self] in self?.onConfirmTap() },
                onDone: { [weak self] in self?.onDone() },
                onRetry: { [weak self] in self?.onRetry() },
                onRequestLocalCancel: { [weak self] in self?.onRequestLocalCancel() }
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
