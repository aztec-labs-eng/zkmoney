import ExpoModulesCore
import SwiftUI

public final class NativeErrorModalExpoView: ExpoView {
    private var hostingController: UIHostingController<ErrorModalContentView>?
    let viewModel = ErrorModalViewModel()

    let onDismiss = EventDispatcher()
    let onReport = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = ErrorModalContentView(
                viewModel: viewModel,
                onDismiss: { [weak self] in self?.onDismiss() },
                onReport: { [weak self] in self?.onReport() }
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
