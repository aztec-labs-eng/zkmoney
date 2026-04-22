import ExpoModulesCore
import SwiftUI

public final class NativeTabBarExpoView: ExpoView {
    private var hostingController: UIHostingController<TabBarContentView>?
    let viewModel = TabBarViewModel()

    let onTabPress = EventDispatcher()

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil && hostingController == nil {
            let contentView = TabBarContentView(
                viewModel: viewModel,
                onTabPress: { [weak self] tab in
                    self?.onTabPress(["tab": tab])
                }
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
