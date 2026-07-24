import ExpoModulesCore
import SwiftUI

// STAGED, UNVERIFIED (needs an Xcode build). Hosts MigrationToastView in a
// UIHostingController. The SwiftUI content is top-aligned with a clear
// background; React sizes this view to a top strip, unused area stays
// transparent. Mirrors NativeMigrationTerminalCardsExpoView.
public final class NativeMigrationToastExpoView: ExpoView {
    private var hostingController: UIHostingController<MigrationToastView>?
    let viewModel = MigrationToastViewModel()

    let onContinue = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = MigrationToastView(
                viewModel: viewModel,
                onContinue: { [weak self] in self?.onContinue() }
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
