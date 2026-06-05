import ExpoModulesCore
import SwiftUI

public final class NativePaymentLinkIntroSheetExpoView: ExpoView {
    private var hostingController: UIHostingController<PaymentLinkSheet>?
    let viewModel = PaymentLinkSheetViewModel()

    let onDismiss = EventDispatcher()
    let onSendPayment = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = PaymentLinkSheet(
                viewModel: viewModel,
                onDismiss: { [weak self] in self?.onDismiss() },
                onSendPayment: { [weak self] in self?.onSendPayment() }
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
