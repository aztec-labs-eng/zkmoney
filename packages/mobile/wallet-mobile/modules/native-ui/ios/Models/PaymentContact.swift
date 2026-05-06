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
