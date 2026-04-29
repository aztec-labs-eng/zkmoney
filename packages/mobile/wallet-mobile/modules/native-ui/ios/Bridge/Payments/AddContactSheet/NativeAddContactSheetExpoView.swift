import ExpoModulesCore
import SwiftUI

public final class NativeAddContactSheetExpoView: ExpoView {
    private var hostingController: UIHostingController<AddContactSheetView>?
    let viewModel = AddContactSheetViewModel()

    let onDismiss = EventDispatcher()
    let onSubmit = EventDispatcher()
    let onContactTap = EventDispatcher()
    let onDirectoryTap = EventDispatcher()
    let onScanTap = EventDispatcher()
    let onPaymentLinkTap = EventDispatcher()
    let onOnchainTransferTap = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = AddContactSheetView(
                viewModel: viewModel,
                onDismiss: { [weak self] in self?.onDismiss() },
                onContactTap: { [weak self] id, name, tag in
                    self?.onContactTap(["id": id, "name": name, "tag": tag])
                },
                onDirectoryTap: { [weak self] id, name, tag in
                    self?.onDirectoryTap(["id": id, "name": name, "tag": tag])
                },
                onScanTap: { [weak self] in self?.onScanTap() },
                onSubmit: { [weak self] tag, name in
                    self?.onSubmit(["tag": tag, "name": name])
                },
                onPaymentLinkTap: { [weak self] in self?.onPaymentLinkTap() },
                onOnchainTransferTap: { [weak self] in self?.onOnchainTransferTap() }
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
