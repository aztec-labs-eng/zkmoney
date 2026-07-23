import ExpoModulesCore
import SwiftUI

public final class NativeContactsExpoView: ExpoView {
    private var hostingController: UIHostingController<ContactsView>?
    let viewModel = ContactsViewModel()

    let onBack = EventDispatcher()
    let onContactTap = EventDispatcher()
    let onAddContactTap = EventDispatcher()
    let onResolveTagRequest = EventDispatcher()
    let onShowMyCode = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = ContactsView(
                viewModel: viewModel,
                onBack: { [weak self] in self?.onBack() },
                onContactTap: { [weak self] contact in
                    self?.onContactTap([
                        "id": contact.id,
                        "name": contact.name,
                        "tag": contact.tag,
                        "address": contact.address ?? "",
                        "addressKind": contact.addressKind ?? "aztec-l2"
                    ])
                },
                onAddContactTap: { [weak self] tag in self?.onAddContactTap(["tag": tag]) },
                onResolveTagRequest: { [weak self] tag in self?.onResolveTagRequest(["tag": tag]) },
                onShowMyCode: { [weak self] in self?.onShowMyCode() }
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
