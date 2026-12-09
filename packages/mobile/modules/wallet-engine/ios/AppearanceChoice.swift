import Foundation

/// The look the app's Settings picked, its theme and its page's background, kept on the phone beside
/// the remembered account (internal-docs/mobile/README.md, "Settings"). The app writes it as JSON and reads it
/// at once, on its first frame. A launch takes its theme before React Native draws anything
/// (`AppearanceAppDelegateSubscriber`), so an app forced light or dark opens in it.
enum AppearanceChoice {
  /// A theme the choice forces in place of the phone's.
  enum Theme: String {
    case light, dark
  }

  private static let key = "money.zk.wallet.appearance"

  /// The choice the app last wrote, as JSON, or nil.
  static func read(from defaults: UserDefaults = .standard) -> String? {
    defaults.string(forKey: key)
  }

  /// Keeps `json`, the app's choice. False, keeping nothing, when it is not a JSON object.
  static func write(_ json: String, to defaults: UserDefaults = .standard) -> Bool {
    guard (try? JSONSerialization.jsonObject(with: Data(json.utf8))) is [String: Any] else {
      return false
    }
    defaults.set(json, forKey: key)
    return true
  }

  /// The theme `json` forces, or nil when it follows the phone, as "system" and anything unreadable do.
  static func theme(of json: String?) -> Theme? {
    guard let json,
      let fields = try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any]
    else { return nil }
    return (fields["theme"] as? String).flatMap(Theme.init(rawValue:))
  }
}
