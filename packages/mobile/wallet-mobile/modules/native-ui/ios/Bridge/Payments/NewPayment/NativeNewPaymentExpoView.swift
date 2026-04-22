import ExpoModulesCore
import SwiftUI

class NewPaymentViewModel: ObservableObject {
    @Published var visible: Bool = false
    @Published var contacts: [ContactOption] = []
    @Published var addContactState: String = "idle" // idle | resolving | success | error
    @Published var addContactError: String = ""
}

public final class NativeNewPaymentExpoView: ExpoView {
    private var hostingController: UIHostingController<NewPaymentContentView>?
    let viewModel = NewPaymentViewModel()

    let onBack = EventDispatcher()
    let onContactTap = EventDispatcher()
    let onNewContactTap = EventDispatcher()
    let onGoToContactsTap = EventDispatcher()
    let onPaymentMethodTap = EventDispatcher()
    let onDepositTap = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = NewPaymentContentView(
                viewModel: viewModel,
                onBack: { [weak self] in self?.onBack() },
                onContactTap: { [weak self] id, name, tag in self?.onContactTap(["id": id, "name": name, "tag": tag]) },
                onNewContactTap: { [weak self] tag, name in self?.onNewContactTap(["tag": tag, "name": name]) },
                onGoToContactsTap: { [weak self] in self?.onGoToContactsTap() },
                onPaymentMethodTap: { [weak self] id in self?.onPaymentMethodTap(["id": id]) },
                onDepositTap: { [weak self] in self?.onDepositTap() }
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
