import Foundation

/// Asks iOS for a passkey once more when its first answer was a failure that came before any sheet
/// could have come up. iOS answers that way while it has not verified that the passkey domain's
/// `apple-app-site-association` names the app, which it checks when the app is installed or
/// updated, and its words ask to try again in a few seconds. It uses Foundation alone, so a test
/// drives it on virtual time.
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

  /// `attempt`'s answer. When it throws an error `failed` names within `unshownWithin`, it runs
  /// once more after `pause`, and a second such error throws `Unverified`. Any other error is
  /// thrown as it is.
  func ask<Answer>(
    _ attempt: () async throws -> Answer, failed: (Error) -> Bool
  ) async throws -> Answer {
    if case .answered(let answer) = try await once(attempt, failed: failed) { return answer }
    try await wait(Self.pause)
    if case .answered(let answer) = try await once(attempt, failed: failed) { return answer }
    throw Unverified()
  }

  private enum Outcome<Answer> {
    case answered(Answer)
    case unshown
  }

  private func once<Answer>(
    _ attempt: () async throws -> Answer, failed: (Error) -> Bool
  ) async throws -> Outcome<Answer> {
    let asked = now()
    do {
      return .answered(try await attempt())
    } catch {
      guard failed(error), now().timeIntervalSince(asked) < Self.unshownWithin else { throw error }
      return .unshown
    }
  }

  /// iOS failed both asks before any sheet came up.
  struct Unverified: Error {}
}
