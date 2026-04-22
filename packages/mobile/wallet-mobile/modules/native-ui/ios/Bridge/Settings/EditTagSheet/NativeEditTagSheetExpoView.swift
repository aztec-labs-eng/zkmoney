import ExpoModulesCore
import SwiftUI

public final class NativeEditTagSheetExpoView: ExpoView {
    private var hostingController: UIHostingController<EditTagSheetContentView>?
    let viewModel = EditTagSheetViewModel()

    let onDismiss = EventDispatcher()
    let onSubmit = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = EditTagSheetContentView(
                viewModel: viewModel,
                onDismiss: { [weak self] in self?.onDismiss() },
                onSubmit: { [weak self] tag in self?.onSubmit(["tag": tag]) }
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
