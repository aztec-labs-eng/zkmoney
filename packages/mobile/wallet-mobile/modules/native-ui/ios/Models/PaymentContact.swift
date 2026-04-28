import SwiftUI

/// Identity payload for a contact across the contact-detail flow. Includes the
/// gradient colours used by the avatar — the TS layer derives them from the
/// contact's tag so two devices showing the same contact match colours.
struct PaymentContact: Hashable {
    let id: String
    let name: String
    let tag: String
    let avatarColors: [Color]
}

/// JSON shape used to bridge contact identity from TS into Swift. Hex strings
/// keep the wire format simple — the Swift side rehydrates them through the
/// existing `Color(hex:)` initializer.
struct ContactPayloadDTO: Codable {
    let id: String
    let name: String
    let tag: String
    let avatarColorHex: [String]

    var resolved: PaymentContact {
        PaymentContact(
            id: id,
            name: name,
            tag: tag,
            avatarColors: avatarColorHex.map { Color(hex: $0) }
        )
    }
}
