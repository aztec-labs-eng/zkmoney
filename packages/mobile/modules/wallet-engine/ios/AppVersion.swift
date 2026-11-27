import Foundation

/// The app's version and build number, from its bundle: `CFBundleShortVersionString` and
/// `CFBundleVersion`. Settings shows them, and the page asks for them with the platform, for the
/// error reports it sends (docs/mobile/README.md, "The bridge"). The same on Android
/// (`AppVersion.kt`).
struct AppVersion: Equatable {
  let version: String
  let build: String

  init(info: [String: Any]) {
    version = info["CFBundleShortVersionString"] as? String ?? ""
    build = info["CFBundleVersion"] as? String ?? ""
  }

  /// This app's.
  static var bundled: AppVersion { AppVersion(info: Bundle.main.infoDictionary ?? [:]) }

  /// As the module's `appVersion` returns it.
  var fields: [String: String] { ["version": version, "build": build] }

  /// The reply to the page's `app` message: JSON text, with the platform beside them.
  func json() throws -> String {
    let all = fields.merging(["platform": "ios"]) { _, platform in platform }
    return String(
      decoding: try JSONSerialization.data(withJSONObject: all, options: .sortedKeys), as: UTF8.self)
  }
}
