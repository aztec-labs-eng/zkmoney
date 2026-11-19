import Foundation

/// The one ExpoModulesCore type the wallet-engine sources use. The native clip links no Expo, so
/// the module's `#if canImport(ExpoModulesCore)` leaves this in its place.
struct Exception: LocalizedError {
  let name: String
  let description: String

  init(name: String, description: String) {
    self.name = name
    self.description = description
  }

  var errorDescription: String? { description }
}
