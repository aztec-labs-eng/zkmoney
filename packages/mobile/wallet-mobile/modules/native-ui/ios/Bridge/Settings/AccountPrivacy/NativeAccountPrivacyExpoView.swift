import ExpoModulesCore
import SwiftUI

public final class NativeAccountPrivacyExpoView: ExpoView {
    private var hostingController: UIHostingController<AccountPrivacyContentView>?
    let viewModel = AccountPrivacyViewModel()

    let onBack = EventDispatcher()
    let onEditAvatar = EventDispatcher()
    let onEditTag = EventDispatcher()
    let onEditEmail = EventDispatcher()
    let onZkPassportTap = EventDispatcher()
    let onLinkXAccount = EventDispatcher()
    let onUnlinkXAccount = EventDispatcher()
    let onDiscoverabilityToggle = EventDispatcher()
    let onUsageMetricsToggle = EventDispatcher()
    let onResetMetricsIdTap = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = AccountPrivacyContentView(
                viewModel: viewModel,
                onBack: { [weak self] in self?.onBack() },
                onEditAvatar: { [weak self] in self?.onEditAvatar() },
                onEditTag: { [weak self] in self?.onEditTag() },
                onEditEmail: { [weak self] in self?.onEditEmail() },
                onZkPassportTap: { [weak self] in self?.onZkPassportTap() },
                onLinkXAccount: { [weak self] in self?.onLinkXAccount() },
                onUnlinkXAccount: { [weak self] in self?.onUnlinkXAccount() },
                onDiscoverabilityToggle: { [weak self] enabled in
                    self?.onDiscoverabilityToggle(["enabled": enabled])
                },
                onUsageMetricsToggle: { [weak self] enabled in
                    self?.onUsageMetricsToggle(["enabled": enabled])
                },
                onResetMetricsIdTap: { [weak self] in self?.onResetMetricsIdTap() }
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
