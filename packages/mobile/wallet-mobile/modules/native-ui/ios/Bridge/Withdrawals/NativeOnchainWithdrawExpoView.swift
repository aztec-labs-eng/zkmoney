import ExpoModulesCore
import SwiftUI

public final class NativeOnchainWithdrawExpoView: ExpoView {
    private var hostingController: UIHostingController<OnchainWithdrawContentView>?
    let viewModel = OnchainWithdrawViewModel()

    let onBack = EventDispatcher()
    let onSubmit = EventDispatcher()
    let onEditWallet = EventDispatcher()
    let onDeleteWallet = EventDispatcher()
    let onConnectWallet = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = OnchainWithdrawContentView(
                viewModel: viewModel,
                onBack: { [weak self] in self?.onBack() },
                onSubmit: { [weak self] address, alias, provenance in
                    self?.onSubmit([
                        "address": address,
                        "alias": alias,
                        "provenance": provenance,
                    ])
                },
                onEditWallet: { [weak self] originalAddress, provider, provenance, address, alias in
                    self?.onEditWallet([
                        "originalAddress": originalAddress,
                        "provider": provider,
                        "provenance": provenance,
                        "address": address,
                        "alias": alias,
                    ])
                },
                onDeleteWallet: { [weak self] address, provider in
                    self?.onDeleteWallet([
                        "address": address,
                        "provider": provider,
                    ])
                },
                onConnectWallet: { [weak self] in self?.onConnectWallet() }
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
