import ExpoModulesCore

/// View-less module that bridges the native shake gesture to JS. The shake is
/// detected by `ShakeDetectingWindow` (in the app target), which posts a
/// `ObsidionDeviceShake` notification; this module observes it while JS has a
/// listener attached and re-emits it as an `onShake` event. JS decides what to
/// do with it (in Release builds: prompt to reset the account).
///
/// The notification name is a plain string (kept in sync with `AppDelegate`)
/// rather than a shared `Notification.Name` extension, because the poster lives
/// in the app target and this observer lives in the NativeUI pod — separate
/// compilation units that can't share a symbol.
public class NativeShakeModule: Module {
  private static let shakeNotification = Notification.Name("ObsidionDeviceShake")
  private var observer: NSObjectProtocol?

  public func definition() -> ModuleDefinition {
    Name("ObsidionShake")

    Events("onShake")

    OnStartObserving {
      self.observer = NotificationCenter.default.addObserver(
        forName: NativeShakeModule.shakeNotification,
        object: nil,
        queue: .main
      ) { [weak self] _ in
        self?.sendEvent("onShake")
      }
    }

    OnStopObserving {
      if let observer = self.observer {
        NotificationCenter.default.removeObserver(observer)
        self.observer = nil
      }
    }
  }
}
