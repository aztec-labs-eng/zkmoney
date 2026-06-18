import ExpoModulesCore
import SwiftUI

public final class NativeReceiveWalletPickerExpoView: ExpoView {
    private var hostingController: UIHostingController<ReceiveWalletPickerContentView>?
    let viewModel = ReceiveWalletPickerViewModel()

    let onWalletTap = EventDispatcher()
    let onHelpTap = EventDispatcher()
    let onBack = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = ReceiveWalletPickerContentView(
                viewModel: viewModel,
                onWalletTap: { [weak self] id in self?.onWalletTap(["id": id]) },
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
