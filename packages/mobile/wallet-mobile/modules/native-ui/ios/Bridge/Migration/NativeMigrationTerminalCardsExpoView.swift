import ExpoModulesCore
import SwiftUI

// STAGED, UNVERIFIED (needs an Xcode build). Hosts MigrationTerminalCardsView in
// a UIHostingController and wires the EventDispatchers to closures. Mirrors the
// withdrawal ExpoView pattern; the ViewModel lives beside the ContentView.
public final class NativeMigrationTerminalCardsExpoView: ExpoView {
    private var hostingController: UIHostingController<MigrationTerminalCardsView>?
    let viewModel = MigrationTerminalCardsViewModel()

    let onRetry = EventDispatcher()
    let onDismiss = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = MigrationTerminalCardsView(
                viewModel: viewModel,
                onRetry: { [weak self] in self?.onRetry() },
                onDismiss: { [weak self] in self?.onDismiss() }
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
