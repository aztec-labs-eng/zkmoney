import ExpoModulesCore
import SwiftUI

public final class NativeProfileTabExpoView: ExpoView {
    private var hostingController: UIHostingController<ProfileTabContentView>?
    let viewModel = ProfileTabViewModel()

    let onBack = EventDispatcher()
    let onShowTagQR = EventDispatcher()
    let onReferralTap = EventDispatcher()
    let onAccountPrivacyTap = EventDispatcher()
    let onSecurityPrivacyTap = EventDispatcher()
    let onSecretKeyTap = EventDispatcher()
    let onNotificationsToggle = EventDispatcher()
    let onDevModeToggle = EventDispatcher()
    let onOpenExternalUrl = EventDispatcher()
    let onShowOnboardingTap = EventDispatcher()
    let onResetTap = EventDispatcher()
    let onFullResetTap = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = ProfileTabContentView(
                viewModel: viewModel,
                onBack: { [weak self] in self?.onBack() },
                onShowTagQR: { [weak self] in self?.onShowTagQR() },
                onReferralTap: { [weak self] in self?.onReferralTap() },
                onAccountPrivacyTap: { [weak self] in self?.onAccountPrivacyTap() },
                onSecurityPrivacyTap: { [weak self] in self?.onSecurityPrivacyTap() },
                onSecretKeyTap: { [weak self] in self?.onSecretKeyTap() },
                onNotificationsToggle: { [weak self] enabled in
                    self?.onNotificationsToggle(["enabled": enabled])
                },
                onDevModeToggle: { [weak self] enabled in
                    self?.onDevModeToggle(["enabled": enabled])
                },
                onOpenExternalUrl: { [weak self] kind in
                    self?.onOpenExternalUrl(["kind": kind])
                },
                onShowOnboardingTap: { [weak self] in self?.onShowOnboardingTap() },
                onResetTap: { [weak self] in self?.onResetTap() },
                onFullResetTap: { [weak self] in self?.onFullResetTap() }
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
