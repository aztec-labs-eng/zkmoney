import ExpoModulesCore
import SwiftUI

class AddressEntrySheetViewModel: ObservableObject {
    @Published var visible: Bool = false
    @Published var title: String = "Withdraw to L1"
    @Published var subtitle: String = ""
    @Published var address: String = ""
    @Published var alias: String = ""
}

public final class NativeAddressEntrySheetExpoView: ExpoView {
    private var hostingController: UIHostingController<AddressEntrySheetWrapperView>?
    let viewModel = AddressEntrySheetViewModel()

    let onDismiss = EventDispatcher()
    let onSubmit = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = AddressEntrySheetWrapperView(
                viewModel: viewModel,
                onDismiss: { [weak self] in self?.onDismiss() },
                onSubmit: { [weak self] address, alias in
                    self?.onSubmit([
                        "address": address,
                        "alias": alias,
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
