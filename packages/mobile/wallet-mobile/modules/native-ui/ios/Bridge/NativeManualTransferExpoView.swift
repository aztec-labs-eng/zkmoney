import ExpoModulesCore
import SwiftUI

class ManualTransferViewModel: ObservableObject {
    @Published var visible: Bool = false
    @Published var depositAddress: String = ""
    @Published var tokenSymbol: String = "USDC"
    @Published var networkName: String = "Ethereum (ERC20)"
    @Published var tokenLogoUrl: String?
    @Published var isGenerating: Bool = false
    /// Full string the QR should encode. Built in React as an EIP-681 URI so
    /// the QR and the Share button stay in sync. Falls back to the plain
    /// address if the React side passes just an address.
    @Published var qrPayload: String = ""
}

public final class NativeManualTransferExpoView: ExpoView {
    private var hostingController: UIHostingController<ManualTransferContentView>?
    let viewModel = ManualTransferViewModel()

    let onCopyTap = EventDispatcher()
    let onShareTap = EventDispatcher()
    let onRefreshTap = EventDispatcher()
    let onBack = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = ManualTransferContentView(
                viewModel: viewModel,
                onCopyTap: { [weak self] in self?.onCopyTap() },
                onShareTap: { [weak self] in self?.onShareTap() },
                onRefreshTap: { [weak self] in self?.onRefreshTap() },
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
