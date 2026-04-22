import ExpoModulesCore
import SwiftUI

class SendFundsLinkViewModel: ObservableObject {
    @Published var visible: Bool = false
    @Published var step: String = "amount"
    @Published var amount: String = ""
    @Published var provingStage: String = ""
    @Published var provingElapsed: Int = 0
    @Published var paylinkUrl: String = ""
    @Published var createdTimestamp: String = ""
    @Published var errorMessage: String = ""
}

public final class NativeSendFundsLinkExpoView: ExpoView {
    private var hostingController: UIHostingController<SendFundsLinkContentView>?
    let viewModel = SendFundsLinkViewModel()

    let onBack = EventDispatcher()
    let onSendTap = EventDispatcher()
    let onCopyLink = EventDispatcher()
    let onShareLink = EventDispatcher()
    let onCancelPaylink = EventDispatcher()
    let onDone = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = SendFundsLinkContentView(
                viewModel: viewModel,
                onBack: { [weak self] in self?.onBack() },
                onSendTap: { [weak self] amount, expirationDays, protectionEnabled, validationType, validationValue in
                    self?.onSendTap([
                        "amount": amount,
                        "expirationDays": expirationDays,
                        "protectionEnabled": protectionEnabled,
                        "validationType": validationType,
                        "validationValue": validationValue,
                    ])
                },
                onCopyLink: { [weak self] in self?.onCopyLink() },
                onShareLink: { [weak self] in self?.onShareLink() },
                onCancelPaylink: { [weak self] in self?.onCancelPaylink() },
                onDone: { [weak self] in self?.onDone() }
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
