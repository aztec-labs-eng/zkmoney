import Foundation

/// Saved contact representation shared by the New Payment screen, the Contacts
/// screen, and any other surface that lists or selects a single saved contact.
/// Decoders live in the bridge modules; this type is just the payload shape.
struct ContactOption: Identifiable, Hashable {
    let id: String
    let name: String
    let tag: String
    let address: String?
    let addressKind: String?
}
