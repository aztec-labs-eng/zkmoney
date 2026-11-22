import Foundation

/// The launch screen's hold, from each start of the app's root view until React Native shows the
/// app's first content, or for `safety` seconds at most when it never does. Takes a timer, so tests
/// drive it.
/// Main thread only.
final class LaunchHold {
  static let safety: TimeInterval = 5

  /// Runs a block after a delay in seconds.
  private let after: (TimeInterval, @escaping () -> Void) -> Void
  /// The starts so far, so that one start's timeout never ends a later start's hold.
  private var starts = 0
  /// Takes the launch screen down, while it is up.
  private var end: (() -> Void)?

  init(after: @escaping (TimeInterval, @escaping () -> Void) -> Void) {
    self.after = after
  }

  /// A root view started: `end` takes its launch screen down at `release`, or after the timeout.
  func hold(until end: @escaping () -> Void) {
    self.end?()
    starts += 1
    let start = starts
    self.end = end
    after(Self.safety) { [weak self] in
      if self?.starts == start { self?.release() }
    }
  }

  /// React Native showed the app's first content.
  func release() {
    let end = self.end
    self.end = nil
    end?()
  }
}
