import Foundation

/// Summary of one XMTP conversation row rendered in the Messages inbox.
/// Mirrors the TS `InboxConversationItem` shape bridged from React Native
/// as a JSON-encoded array on the `acceptedJson` / `requestsJson` props.
struct InboxConversationItem: Identifiable, Decodable, Equatable {
    /// XMTP conversation identifier (topic or id from the SDK).
    let id: String
    /// EIP-55 address of the peer's XMTP identity, or nil for unknown.
    let peerXmtpAddress: String?
    /// Label kind as resolved by useXmtpPeerLabel: "tag" or "address".
    let labelKind: String
    /// Primary display string (e.g. "@alice" or "0xAbcd…1234").
    let display: String
    /// Optional secondary line (e.g. display name when we have one).
    let subtitle: String?
    /// Plain-text preview of the most recent message (may be nil).
    let lastMessagePreview: String?
    /// Epoch ms of the most recent message (may be nil when empty).
    let lastMessageTimestamp: Double?
    /// True when the conversation has unseen messages. Drives the red dot.
    let unread: Bool
    /// Whether the current installation is an active member (R7). Absent/nil is
    /// treated as active; an explicit `false` (e.g. a just-restored, read-only
    /// conversation) shows the "Read-only" badge until it reactivates.
    let isActive: Bool?
}
