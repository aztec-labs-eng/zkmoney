import ExpoModulesCore
import SwiftUI

class SendFundsContactViewModel: ObservableObject {
    @Published var visible: Bool = false
    @Published var contactName: String = ""
    @Published var contactTag: String = ""
}

public final class NativeSendFundsContactExpoView: ExpoView {
    private var hostingController: UIHostingController<SendFundsContactContentView>?
    let viewModel = SendFundsContactViewModel()

    let onBack = EventDispatcher()
    let onRequestTap = EventDispatcher()
    let onSendTap = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = SendFundsContactContentView(
                viewModel: viewModel,
                onBack: { [weak self] in self?.onBack() },
                onRequestTap: { [weak self] in self?.onRequestTap() },
                onSendTap: { [weak self] in self?.onSendTap() }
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
