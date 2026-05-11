import ExpoModulesCore
import SwiftUI

struct WalletItem: Identifiable {
    let id: String
    let name: String
    let imageUrl: String?
    let isConnected: Bool
    let isRecent: Bool
}

class ConnectWalletViewModel: ObservableObject {
    @Published var visible: Bool = false
    @Published var wallets: [WalletItem] = []
    @Published var connectionStatus: String = "disconnected"
    @Published var connectedWalletId: String?
}

public final class NativeConnectWalletExpoView: ExpoView {
    private var hostingController: UIHostingController<ConnectWalletContentView>?
    let viewModel = ConnectWalletViewModel()

    let onWalletTap = EventDispatcher()
    let onOtherWalletsTap = EventDispatcher()
    let onTransferManuallyTap = EventDispatcher()
    let onBack = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = ConnectWalletContentView(
                viewModel: viewModel,
                onWalletTap: { [weak self] id in self?.onWalletTap(["id": id]) },
                onOtherWalletsTap: { [weak self] in self?.onOtherWalletsTap() },
                onTransferManuallyTap: { [weak self] in self?.onTransferManuallyTap() },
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
