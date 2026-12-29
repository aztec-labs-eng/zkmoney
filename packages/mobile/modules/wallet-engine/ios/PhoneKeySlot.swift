import Foundation

/// Where one account's phone key sits: each account on the phone has a slot of its own, so a key
/// made for one account never touches another's. The page names an account's slot by a hash of
/// its master key, which stays the same when a key's add moves the account to a new address. The
/// empty slot is the one key a phone made before accounts had slots, whose names carry no slot:
/// the page signs with it for the account that lists it, and makes no key there.
struct PhoneKeySlot: Equatable {
  let name: String

  /// The slot `name` names: 32 lowercase hex characters, or empty. Nil for any other name.
  init?(_ name: String) {
    guard name.isEmpty || Self.hex(name) else { return nil }
    self.name = name
  }

  /// The Secure Enclave key's application tag.
  var keyTag: String { named("money.zk.wallet.phone-key") }
  /// The Keychain account of the secret's item.
  var secret: String { named("secret") }
  /// The Keychain account of the marker's item.
  var marker: String { named("marker") }

  private func named(_ base: String) -> String { name.isEmpty ? base : "\(base).\(name)" }

  private static func hex(_ name: String) -> Bool {
    name.count == 32
      && name.unicodeScalars.allSatisfy { ("0"..."9").contains($0) || ("a"..."f").contains($0) }
  }
}
