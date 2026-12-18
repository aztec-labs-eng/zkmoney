import ExpoModulesCore
import UIKit

/// Has the phone make a phone key for the page, once for each choice the user confirms, in the
/// slot of the account it is for, and reads the page each slot's key (`PhoneKey.swift`).
@MainActor
final class PhoneKeyMaker {
  /// What iOS shows under Touch ID while it makes the key. Face ID shows the app's own words.
  static let reason = "Add a phone key"
  /// The page asks for the key as soon as the request starts, so a sheet that comes up later was
  /// not asked for.
  private static let approvalLasts: TimeInterval = 120
  /// Until when the confirmed request may ask for its one key. Nil once it has.
  private var approvedUntil: Date?
  private var confirmed = false
  /// The confirmed requests so far, which tell a make whether its own still runs.
  private var runs = 0
  /// The request whose make made a phone key, and its slot: the request may delete it while it
  /// still runs.
  private var made: (run: Int, slot: PhoneKeySlot)?

  /// Runs a request the user has just confirmed, during which the page may have the phone make one
  /// phone key. One at a time. A key made for a request whose page went away is deleted.
  func approving(_ request: () async throws -> String) async throws -> String {
    guard !confirmed else { throw Refused(errorDescription: "a phone key's choice is still running") }
    confirmed = true
    runs += 1
    approvedUntil = Date().addingTimeInterval(Self.approvalLasts)
    defer {
      confirmed = false
      approvedUntil = nil
    }
    do {
      return try await request()
    } catch let lost as Exception where lost.code == "WalletEnginePageLost" {
      // The page went away, and no account will list a key it made: delete it here.
      _ = try? await forget()
      throw lost
    }
  }

  /// A new phone key in the slot the page names, as the page's `MadePhoneKey` in JSON, or `null`
  /// when the user closed the sheet.
  func make(_ named: String) async throws -> String {
    guard let slot = PhoneKeySlot(named) else { throw Refused(errorDescription: "no such slot") }
    guard let approvedUntil, approvedUntil > Date(),
      UIApplication.shared.applicationState == .active
    else { throw Refused(errorDescription: "no confirmed choice is waiting for a phone key") }
    self.approvedUntil = nil
    let run = runs
    guard let key = try await PhoneKey.make(in: slot, reason: Self.reason) else { return "null" }
    // Its request ended during the sheet, so no account will list the key.
    guard confirmed, run == runs else {
      try? await Task.detached { try PhoneKey.forget(slot) }.value
      throw Refused(errorDescription: "the choice ended while the phone key was being made")
    }
    made = (run, slot)
    return try Self.json(
      Read(state: nil, credentialId: key.credentialId, pubkey: key.pubkey, secret: key.secret))
  }

  /// Deletes the key this request's make made, whose seal failed: no account lists it.
  func forget() async throws -> String {
    guard confirmed, let made, made.run == runs else {
      throw Refused(errorDescription: "no phone key of this choice to delete")
    }
    self.made = nil
    try await Task.detached { try PhoneKey.forget(made.slot) }.value
    return "null"
  }

  /// The key in the slot the page names, as the page's `PhoneKeyState` in JSON, read with no
  /// sheet. It reads the Keychain, so it runs off the main thread.
  nonisolated static func state(_ named: String) throws -> String {
    guard let slot = PhoneKeySlot(named) else { throw Refused(errorDescription: "no such slot") }
    let state = PhoneKey.state(slot)
    let credential = state == .none ? nil : PhoneKey.credential(slot)
    return try json(
      Read(
        state: state.rawValue, credentialId: credential?.credentialId, pubkey: credential?.pubkey,
        secret: nil))
  }

  /// The page's `PhoneKeyState` or `MadePhoneKey`: a field that is nil is left out.
  private struct Read: Encodable {
    let state: String?
    let credentialId: String?
    let pubkey: String?
    let secret: String?
  }

  nonisolated private static func json(_ read: Read) throws -> String {
    String(decoding: try JSONEncoder().encode(read), as: UTF8.self)
  }

  struct Refused: LocalizedError {
    let errorDescription: String?
  }
}
