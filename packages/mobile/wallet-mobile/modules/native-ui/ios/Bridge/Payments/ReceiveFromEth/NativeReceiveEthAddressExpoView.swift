import ExpoModulesCore
import SwiftUI

public final class NativeReceiveEthAddressExpoView: ExpoView {
    private var hostingController: UIHostingController<ReceiveEthAddressContentView>?
    let viewModel = ReceiveEthAddressViewModel()

    let onCopyTap = EventDispatcher()
    let onRefreshTap = EventDispatcher()
    let onShareTap = EventDispatcher()
    let onConnectWalletTap = EventDispatcher()
    let onHelpTap = EventDispatcher()
    let onBack = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = ReceiveEthAddressContentView(
                viewModel: viewModel,
                onCopyTap: { [weak self] in self?.onCopyTap() },
                onRefreshTap: { [weak self] in self?.onRefreshTap() },
                onShareTap: { [weak self] in self?.onShareTap() },
                onConnectWalletTap: { [weak self] in self?.onConnectWalletTap() },
                onHelpTap: { [weak self] in self?.onHelpTap() },
                onBack: { [weak self] in self?.onBack() }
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
