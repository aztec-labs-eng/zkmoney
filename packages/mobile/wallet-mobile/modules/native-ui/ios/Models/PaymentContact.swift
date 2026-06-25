import SwiftUI

/// Identity payload for a contact across the contact-detail flow. Includes the
/// gradient colours used by the avatar — the TS layer derives them from the
/// contact's tag so two devices showing the same contact match colours.
struct PaymentContact: Hashable {
    let id: String
    let name: String
    let tag: String
    let address: String?
    let addressKind: String
    let provenance: String?
    let avatarColors: [Color]

    var isL1Address: Bool {
        addressKind == "ethereum-l1"
    }

    var displayHandle: String {
        isL1Address ? (address ?? tag) : tag
    }

    /// True when this is an L1 wallet the user has labelled (a saved name that
    /// isn't the generic "External Wallet" placeholder). Such wallets show their
    /// label as the identity; unknown wallets fall back to the raw address.
    var hasUserLabel: Bool {
        isL1Address && isUserWalletLabel(name)
    }

    /// Bold line for the stacked header / "Request from" card. For L2 contacts
    /// it's the `@handle` portion ("@cyphergirl" from "@cyphergirl.zk.money");
    /// for a labelled L1 wallet it's the saved label; for an unknown L1 wallet
    /// it falls back to the raw address.
    var handleName: String {
        if hasUserLabel { return name }
        return splitContactHandle(displayHandle).name
    }

    /// Muted subtitle for the stacked header — the domain suffix (".zk.money").
    /// Empty for L1 wallets (a label or address has no dotted domain suffix).
    var handleSuffix: String {
        if isL1Address { return "" }
        return splitContactHandle(displayHandle).suffix
    }
}

/// JSON shape used to bridge contact identity from TS into Swift. Hex strings
/// keep the wire format simple — the Swift side rehydrates them through the
/// existing `Color(hex:)` initializer.
struct ContactPayloadDTO: Codable {
    let id: String
    let name: String
    let tag: String
    let address: String?
    let addressKind: String?
    let provenance: String?
    let avatarColorHex: [String]

    var resolved: PaymentContact {
        PaymentContact(
            id: id,
            name: name,
            tag: tag,
            address: address,
            addressKind: addressKind ?? "aztec-l2",
            provenance: provenance,
            avatarColors: avatarColorHex.map { Color(hex: $0) }
        )
    }
}

// MARK: - Contact-identity helpers (receive/request flow)
//
// The revised Figma (7406-7619, 7446-*, 7453-6629, 7458-*) renders a contact's
// identity the same way everywhere: the bold line is the `@handle` and the
// muted line is the `.zk.money` domain suffix. The TS bridge delivers `tag` to
// Swift in full `@<tag>.zk.money` form (see `paymentsChat.ts` /
// `txDetailContact.ts`), so we split it the way `HomeTopBar` splits the user's
// own handle.

/// Splits a full handle ("@cyphergirl.zk.money") into the bold `@handle`
/// ("@cyphergirl") and the muted domain suffix (".zk.money"). Splits at the
/// first dot, matching `HomeTopBar`'s `tagName` / `tagSuffix`.
func splitContactHandle(_ full: String) -> (name: String, suffix: String) {
    guard let dot = full.firstIndex(of: ".") else { return (full, "") }
    return (String(full[..<dot]), String(full[dot...]))
}

/// Placeholder name written for an L1 wallet with no user label / known wallet
/// name. The Swift mirror of front-core's `L1_PLACEHOLDER_NAME` / the TS
/// `isRealWalletLabel` placeholder — keep these in sync across the three layers.
let l1PlaceholderName = "External Wallet"

/// Whether an L1 wallet name is a real user label (non-empty after trimming, and
/// not the "External Wallet" placeholder). The single label-vs-address rule for
/// the SwiftUI surfaces — used by `PaymentContact.hasUserLabel` (chat title +
/// tx-detail hero) and `ContactRowView.hasL1Label` (contacts list) so they can't
/// drift. Mirrors front-core `isUserLabel` / mobile-TS `isRealWalletLabel`.
func isUserWalletLabel(_ name: String) -> Bool {
    let trimmed = name.trimmingCharacters(in: .whitespaces)
    return !trimmed.isEmpty && trimmed != l1PlaceholderName
}

extension String {
    /// "@cyphergirl.zk.money" / "@cyphergirl" / "cyphergirl" → display "@cyphergirl".
    var asAtHandle: String {
        var s = self
        if s.hasPrefix("@") { s.removeFirst() }
        if let dot = s.firstIndex(of: ".") { s = String(s[..<dot]) }
        return "@" + s
    }

    /// "@cyphergirl.zk.money" / "@cyphergirl" / "cyphergirl" → bare lowercased
    /// key "cyphergirl". Matches the key fed to `avatarColorsForTag` on the TS
    /// side so avatars are colour-stable across surfaces.
    var contactColorKey: String {
        var s = self
        if s.hasPrefix("@") { s.removeFirst() }
        if let dot = s.firstIndex(of: ".") { s = String(s[..<dot]) }
        return s.lowercased()
    }
}

/// Deterministic two-colour avatar gradient derived from a contact tag — a
/// Swift mirror of `src/utils/avatarColors.ts`. Same tag → same gradient on any
/// device and on any surface (contacts list, recents, chat header), so a
/// contact has one stable visual identity. Used to colour `ContactOption` rows
/// (which, unlike `PaymentContact`, carry no bridge-supplied colours).
enum AvatarPalette {
    static let pairs: [[Color]] = [
        [Color(hex: "#A000FF"), Color(hex: "#FE708B")], // purple → coral
        [Color(hex: "#A000FF"), Color(hex: "#0099FF")], // purple → cyan
        [Color(hex: "#0099FF"), Color(hex: "#56E79D")], // cyan → mint
        [Color(hex: "#FF7A00"), Color(hex: "#FE708B")], // orange → coral
        [Color(hex: "#EED04E"), Color(hex: "#FF7A00")], // gold → orange
        [Color(hex: "#56E79D"), Color(hex: "#0099FF")], // mint → cyan
        [Color(hex: "#FE708B"), Color(hex: "#A000FF")], // coral → purple
        [Color(hex: "#9907FF"), Color(hex: "#2E6DFE")], // deep purple → deep blue
    ]

    /// Mirrors `hashString` + index modulo from `avatarColors.ts`. The 32-bit
    /// wrapping arithmetic (`&<<`, `&-`, `&+` on `Int32`) reproduces JS's
    /// `h |= 0` so the chosen index matches the TS hash exactly.
    static func colors(forKey key: String) -> [Color] {
        var h: Int32 = 0
        for unit in key.lowercased().utf16 {
            h = (h &<< 5) &- h &+ Int32(unit)
        }
        let idx = abs(Int(h)) % pairs.count
        return pairs[idx]
    }
}
