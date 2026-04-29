import ExpoModulesCore
import SwiftUI

class OnchainWithdrawViewModel: ObservableObject {
    @Published var visible: Bool = false
    @Published var recentWallets: [OnchainWithdrawRecentWallet] = []
    @Published var balanceDisplay: String = ""
    @Published var balanceRaw: Double = 0
    @Published var tokenSymbol: String = "USDC"
    @Published var etaText: String = "~15 minutes"
}

public final class NativeOnchainWithdrawExpoView: ExpoView {
    private var hostingController: UIHostingController<OnchainWithdrawContentView>?
    let viewModel = OnchainWithdrawViewModel()

    let onBack = EventDispatcher()
    let onSubmit = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = OnchainWithdrawContentView(
                viewModel: viewModel,
                onBack: { [weak self] in self?.onBack() },
                onSubmit: { [weak self] address, alias, amount, provenance in
                    self?.onSubmit([
                        "address": address,
                        "alias": alias,
                        "amount": amount,
                        "provenance": provenance,
                    ])
                }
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
