import ExpoModulesCore
import SwiftUI

class MessagesInboxViewModel: ObservableObject {
    @Published var visible: Bool = false
    @Published var accepted: [InboxConversationItem] = []
    @Published var requests: [InboxConversationItem] = []
}

public final class NativeMessagesInboxExpoView: ExpoView {
    private var hostingController: UIHostingController<MessagesInboxContentView>?
    let viewModel = MessagesInboxViewModel()

    let onClose = EventDispatcher()
    let onAccept = EventDispatcher()
    let onBlock = EventDispatcher()
    let onConversationTap = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = MessagesInboxContentView(
                viewModel: viewModel,
                onClose: { [weak self] in self?.onClose() },
                onAccept: { [weak self] id in
                    self?.onAccept(["conversationId": id])
                },
                onBlock: { [weak self] id in
                    self?.onBlock(["conversationId": id])
                },
                onConversationTap: { [weak self] item, bucket in
                    self?.onConversationTap([
                        "conversationId": item.id,
                        "peerXmtpAddress": item.peerXmtpAddress ?? "",
                        "labelKind": item.labelKind,
                        "display": item.display,
                        "bucket": bucket,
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
