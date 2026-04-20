import ExpoModulesCore
import SwiftUI

public final class NativeHomeExpoView: ExpoView {
    private var hostingController: UIHostingController<HomeContentView>?
    let viewModel = HomeViewModel()

    let onSearchTap = EventDispatcher()
    let onScanTap = EventDispatcher()
    let onNotificationTap = EventDispatcher()
    let onProfileTap = EventDispatcher()
    let onMessagesTap = EventDispatcher()
    let onAddFundsTap = EventDispatcher()
    let onSendFundsTap = EventDispatcher()
    let onCardTap = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = HomeContentView(
                viewModel: viewModel,
                onSearchTap: { [weak self] in self?.onSearchTap() },
                onScanTap: { [weak self] in self?.onScanTap() },
                onNotificationTap: { [weak self] in self?.onNotificationTap() },
                onProfileTap: { [weak self] in self?.onProfileTap() },
                onMessagesTap: { [weak self] in self?.onMessagesTap() },
                onAddFundsTap: { [weak self] in self?.onAddFundsTap() },
                onSendFundsTap: { [weak self] in self?.onSendFundsTap() },
                onCardTap: { [weak self] id in self?.onCardTap(["id": id]) }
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

            // Keep the hosting controller in the responder chain
            if let parentVC = self.parentViewController {
                parentVC.addChild(hc)
                hc.didMove(toParent: parentVC)
            }
        }
    }
}