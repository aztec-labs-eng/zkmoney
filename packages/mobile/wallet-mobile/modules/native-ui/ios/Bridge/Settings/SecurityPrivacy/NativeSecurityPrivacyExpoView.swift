import ExpoModulesCore
import SwiftUI

public final class NativeSecurityPrivacyExpoView: ExpoView {
    private var hostingController: UIHostingController<SecurityPrivacyContentView>?
    let viewModel = SecurityPrivacyViewModel()

    let onBack = EventDispatcher()
    let onItemTap = EventDispatcher()
    let onBiometricsToggle = EventDispatcher()
    let onBackupAccountTap = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = SecurityPrivacyContentView(
                viewModel: viewModel,
                onBack: { [weak self] in self?.onBack() },
                onItemTap: { [weak self] key in self?.onItemTap(["key": key]) },
                onBiometricsToggle: { [weak self] enabled in
                    self?.onBiometricsToggle(["enabled": enabled])
                },
                onBackupAccountTap: { [weak self] in self?.onBackupAccountTap() }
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
