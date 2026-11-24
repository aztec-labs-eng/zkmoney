import ExpoModulesCore
internal import React
import UIKit

/// Keeps the launch screen over the app's root view until React Native shows the app's first
/// content, so the brand tile goes straight into it, with no fade to the system background between.
public class LaunchScreenAppDelegateSubscriber: ExpoAppDelegateSubscriber {
  public func customizeRootView(_ rootView: UIView) {
    LaunchScreen.hold(over: rootView)
  }
}

enum LaunchScreen {
  static let launches = LaunchHold { delay, run in
    DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: run)
  }

  /// React Native posts it on the main queue once a root view has mounted its first content.
  private static let contentAppeared = NotificationCenter.default.addObserver(
    forName: Notification.Name("RCTContentDidAppearNotification"), object: nil, queue: .main
  ) { _ in launches.release() }

  /// The launch storyboard's view, as React Native's loading view of `rootView`, until the hold ends.
  static func hold(over rootView: UIView) {
    guard let host = rootView as? RCTSurfaceHostingProxyRootView,
      let name = Bundle.main.object(forInfoDictionaryKey: "UILaunchStoryboardName") as? String,
      let launch = UIStoryboard(name: name, bundle: nil).instantiateInitialViewController()?.view
    else { return }
    _ = contentAppeared
    launch.frame = rootView.bounds
    launch.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    host.disableActivityIndicatorAutoHide(true)
    host.loadingView = launch
    launches.hold {
      launch.isHidden = true
      launch.removeFromSuperview()
    }
  }
}
