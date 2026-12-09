import Foundation

/// What the `work` log says, in Release too: what the app told the Live Activity, the background
/// task's start and end, and the page's work while the app is away (internal-docs/mobile/README.md, "Leaving
/// the app"). Steps and outcomes only, never the words, so each line logs as public.
enum WorkLogCopy {
  static let storesWhileAway = "the page posted its Stores in the background"
  static let stalled = "no step followed the proof: the Live Activities say to open the app"
  static let pageSilent =
    "the page did not answer while the app is away: the Live Activities say to open the app"
  static let notRegistered = "the continued task's identifier was not registered"
  static let asked = "asked iOS for a continued task"
  static let runs = "the continued task runs"
  static let expired = "the continued task expired, or the person stopped it"

  static func pageWorkEnded(away: Bool) -> String {
    "the page's work ended, in the background: \(away)"
  }

  static func described(done: Int64, total: Int64, away: Bool) -> String {
    "the app described step \(done) of \(total), in the background: \(away)"
  }

  static func proofEnded(away: Bool) -> String {
    "the native proof ended, in the background: \(away)"
  }

  static func stepTook(_ step: Int64, of total: Int64, seconds: Double, parts: Int) -> String {
    "step \(step) of \(total) took \(String(format: "%.1f", seconds)) s, with \(parts) proof steps"
  }

  static func refused(_ reason: String) -> String {
    "iOS refused the continued task: \(reason)"
  }

  static func ended(succeeded: Bool) -> String {
    "the continued task ends, succeeded: \(succeeded)"
  }
}
