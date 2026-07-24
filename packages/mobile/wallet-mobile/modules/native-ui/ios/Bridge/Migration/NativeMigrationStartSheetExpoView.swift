import ExpoModulesCore
import SwiftUI

// STAGED, UNVERIFIED (needs an Xcode build). Hosts MigrationStartSheetView in a
// UIHostingController and wires the EventDispatchers to closures. Mirrors
// NativeMigrationTerminalCardsExpoView; the ViewModel lives beside the ContentView.
public final class NativeMigrationStartSheetExpoView: ExpoView {
    private var hostingController: UIHostingController<MigrationStartSheetView>?
    let viewModel = MigrationStartSheetViewModel()

    let onStart = EventDispatcher()
    let onContinue = EventDispatcher()
    let onLearnMore = EventDispatcher()
    let onDismiss = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = MigrationStartSheetView(
                viewModel: viewModel,
                onStart: { [weak self] in self?.onStart() },
                onContinue: { [weak self] in self?.onContinue() },
                onLearnMore: { [weak self] in self?.onLearnMore() },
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
