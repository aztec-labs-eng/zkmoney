import Foundation

/// Asks iOS for a passkey once more when its first answer said it has not verified that the passkey
/// domain's `apple-app-site-association` names the app. iOS checks that when the app is installed or
/// updated, fails every passkey request at once until it has, and its words ask to try again in a
/// few seconds. It uses Foundation alone, so a test drives it on virtual time.
@MainActor
final class PasskeyRetry {
  /// A failure this soon after the request came before the person could have seen a sheet.
  static let unshownWithin: TimeInterval = 2
  /// How long the second ask waits for iOS to verify the domain.
  static let pause: TimeInterval = 3

  private let now: () -> Date
  private let wait: (TimeInterval) async throws -> Void

  init(
    now: @escaping () -> Date = Date.init,
    wait: @escaping (TimeInterval) async throws -> Void = { try await Task.sleep(for: .seconds($0)) }
  ) {
    self.now = now
    self.wait = wait
  }

  /// `attempt`'s answer. When it throws an error `unverified` names within `unshownWithin`, it
  /// runs once more after `pause` if the app is still `inFront`, and a second such error throws
  /// `Unverified`. Any other error, or the first one once the app has left the front, is thrown as
  /// it is.
  func ask<Answer>(
    _ attempt: () async throws -> Answer, unverified: (Error) -> Bool, inFront: () -> Bool
  ) async throws -> Answer {
    var asked = now()
    do {
      return try await attempt()
    } catch let error where unshown(error, since: asked, unverified) {
      try await wait(Self.pause)
      guard inFront() else { throw error }
    }
    asked = now()
    do {
      return try await attempt()
    } catch let error where unshown(error, since: asked, unverified) {
      throw Unverified(cause: error)
    }
  }

  private func unshown(_ error: Error, since asked: Date, _ unverified: (Error) -> Bool) -> Bool {
    unverified(error) && now().timeIntervalSince(asked) < Self.unshownWithin
  }

  /// iOS failed both asks before any sheet came up. `cause` is its second failure.
  struct Unverified: Error {
    let cause: Error
  }
}
