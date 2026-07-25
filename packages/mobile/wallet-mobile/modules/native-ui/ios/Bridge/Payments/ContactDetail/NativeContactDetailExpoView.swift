import ExpoModulesCore
import SwiftUI

public final class NativeContactDetailExpoView: ExpoView {
    private var hostingController: UIHostingController<ContactDetailContentView>?
    let viewModel = ContactDetailViewModel()

    let onBack = EventDispatcher()
    let onSend = EventDispatcher()
    let onRequest = EventDispatcher()
    let onDeposit = EventDispatcher()
    let onWithdraw = EventDispatcher()
    let onCancelRequest = EventDispatcher()
    let onCancelPayment = EventDispatcher()
    let onIncomingRequestTap = EventDispatcher()
    let onBridgeTxTap = EventDispatcher()
    let onDeleteContact = EventDispatcher()
    let onSeeAllTransactions = EventDispatcher()
    let onOpenExplorer = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = ContactDetailContentView(
                viewModel: viewModel,
                onBack: { [weak self] in self?.onBack() },
                onSend: { [weak self] in self?.onSend() },
                onRequest: { [weak self] in self?.onRequest() },
                onDeposit: { [weak self] in self?.onDeposit() },
                onWithdraw: { [weak self] in self?.onWithdraw() },
                onCancelRequest: { [weak self] id in self?.onCancelRequest(["id": id]) },
                onCancelPayment: { [weak self] id in self?.onCancelPayment(["id": id]) },
                onIncomingRequestTap: { [weak self] id in self?.onIncomingRequestTap(["id": id]) },
                onBridgeTxTap: { [weak self] id in self?.onBridgeTxTap(["id": id]) },
                onDeleteContact: { [weak self] in self?.onDeleteContact() },
                onSeeAllTransactions: { [weak self] in self?.onSeeAllTransactions() },
                onOpenExplorer: { [weak self] url in self?.onOpenExplorer(["url": url]) }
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
