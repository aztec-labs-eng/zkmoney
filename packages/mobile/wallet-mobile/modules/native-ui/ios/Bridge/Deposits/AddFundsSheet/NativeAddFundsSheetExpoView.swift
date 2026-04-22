import ExpoModulesCore
import SwiftUI

class AddFundsSheetViewModel: ObservableObject {
    @Published var visible: Bool = false
}

public final class NativeAddFundsSheetExpoView: ExpoView {
    private var hostingController: UIHostingController<AddFundsSheetWrapperView>?
    let viewModel = AddFundsSheetViewModel()

    let onDismiss = EventDispatcher()
    let onConnectWalletTap = EventDispatcher()
    let onFaucetTap = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = AddFundsSheetWrapperView(
                viewModel: viewModel,
                onDismiss: { [weak self] in self?.onDismiss() },
                onConnectWalletTap: { [weak self] in self?.onConnectWalletTap() },
                onFaucetTap: { [weak self] in self?.onFaucetTap() }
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
