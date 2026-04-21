import ExpoModulesCore
import SwiftUI

public final class NativeEmailAuthSheetExpoView: ExpoView {
    private var hostingController: UIHostingController<EmailAuthSheetContentView>?
    let viewModel = EmailAuthSheetViewModel()

    let onDismiss = EventDispatcher()
    let onSubmit = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = EmailAuthSheetContentView(
                viewModel: viewModel,
                onDismiss: { [weak self] in self?.onDismiss() },
                onSubmit: { [weak self] email in self?.onSubmit(["email": email]) }
            )
            let hc = UIHostingController(rootView: contentView)
            hc.view.backgroundColor = .clear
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
