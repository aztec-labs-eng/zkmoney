import Foundation

/// The one signature each payment the user confirms may have (internal-docs/mobile/README.md, "Signing a
/// payment"). It uses Foundation alone, so a test drives it on virtual time. Android's
/// `PaymentSigner.kt` follows the same rule.
@MainActor
final class SignatureWindow {
  /// A payment is built in seconds, so a sheet that comes up later was not asked for.
  static let lasts: TimeInterval = 120

  private let now: () -> Date
  /// The confirmed payment whose request runs, until when it may have its signature, and whether
  /// the page has asked for it.
  private var open: (payment: Int, until: Date, asked: Bool)?
  private var payments = 0

  init(now: @escaping () -> Date = Date.init) {
    self.now = now
  }

  /// A request the user has just confirmed starts. One at a time: a second would take the first
  /// one's signature.
  func confirm() throws -> Int {
    guard open == nil else { throw Refused(errorDescription: "a confirmed payment is still running") }
    payments += 1
    open = (payments, now().addingTimeInterval(Self.lasts), false)
    return payments
  }

  /// The confirmed request replied or failed, so a signature still waiting for it is refused.
  func end(_ payment: Int) {
    if open?.payment == payment { open = nil }
  }

  /// The page asks for the payment's signature, which it takes at once, so a second ask is
  /// refused. While the app is not in front, it calls `wait` between looks, until the app is back
  /// in front or the window runs out. `sheet` runs only in front, inside the window, while the
  /// payment's request still runs. When `made` says an answer holds no signature, such as the
  /// phone key's while Face ID can't approve it, the payment keeps its one signature.
  func sign(
    inFront: () -> Bool,
    wait: () async throws -> Void,
    made: (String) -> Bool = { _ in true },
    sheet: () async throws -> String
  ) async throws -> String {
    guard let asking = open, !asking.asked, now() < asking.until else { throw Self.noPayment }
    open?.asked = true
    // A later payment's window never lets this one through.
    let waiting = { self.open?.payment == asking.payment && self.now() < asking.until }
    while !inFront() {
      guard waiting() else { throw Self.noPayment }
      try await wait()
    }
    guard waiting() else { throw Self.noPayment }
    let answer = try await sheet()
    if !made(answer), open?.payment == asking.payment { open?.asked = false }
    return answer
  }

  private static let noPayment = Refused(
    errorDescription: "no confirmed payment is waiting for a signature")

  struct Refused: LocalizedError {
    let errorDescription: String?
  }
}
