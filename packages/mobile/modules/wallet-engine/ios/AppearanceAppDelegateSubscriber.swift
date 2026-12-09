import ExpoModulesCore
import UIKit

/// Opens the app in the theme its Settings force: the app's window takes it as React Native makes
/// its root view, before anything draws, the held launch screen included. From then on the app's
/// JavaScript sets it through React Native's `Appearance`.
public class AppearanceAppDelegateSubscriber: ExpoAppDelegateSubscriber {
  public func customizeRootView(_ rootView: UIView) {
    let style: UIUserInterfaceStyle =
      switch AppearanceChoice.theme(of: AppearanceChoice.read()) {
      case .light: .light
      case .dark: .dark
      case nil: .unspecified
      }
    // The scene's window, which Expo also gives the app delegate before it starts React Native.
    let windows =
      UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
      + [UIApplication.shared.delegate?.window ?? nil].compactMap { $0 }
    for window in windows {
      window.overrideUserInterfaceStyle = style
    }
  }
}
