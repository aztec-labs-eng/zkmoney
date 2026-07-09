import ExpoModulesCore
import SwiftUI

public final class NativeReceiveEthAmountExpoView: ExpoView {
    private var hostingController: UIHostingController<ReceiveEthAmountContentView>?
    let viewModel = ReceiveEthAmountViewModel()

    let onSendMoney = EventDispatcher()
    let onBack = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = ReceiveEthAmountContentView(
                viewModel: viewModel,
                onSendMoney: { [weak self] amount in self?.onSendMoney(["amount": amount]) },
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
