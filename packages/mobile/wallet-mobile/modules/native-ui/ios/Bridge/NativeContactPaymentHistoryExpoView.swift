import ExpoModulesCore
import SwiftUI

class ContactPaymentHistoryViewModel: ObservableObject {
    @Published var visible: Bool = false
    @Published var contactName: String = ""
    @Published var contactTag: String = ""
    @Published var items: [NativeConversationItem] = []
    @Published var conversationKind: String = "accepted"
    @Published var senderKind: String = "tag"
}

public final class NativeContactPaymentHistoryExpoView: ExpoView {
    private var hostingController: UIHostingController<ContactPaymentHistoryContentView>?
    let viewModel = ContactPaymentHistoryViewModel()

    let onBack = EventDispatcher()
    let onSend = EventDispatcher()
    let onRequest = EventDispatcher()
    let onMoreTap = EventDispatcher()
    let onSendText = EventDispatcher()
    let onAccept = EventDispatcher()
    let onBlock = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = ContactPaymentHistoryContentView(
                viewModel: viewModel,
                onBack: { [weak self] in self?.onBack() },
                onSend: { [weak self] in self?.onSend() },
                onRequest: { [weak self] in self?.onRequest() },
                onMoreTap: { [weak self] in self?.onMoreTap() },
                onSendText: { [weak self] body in
                    self?.onSendText(["body": body])
                },
                onAccept: { [weak self] in self?.onAccept() },
                onBlock: { [weak self] in self?.onBlock() }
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
