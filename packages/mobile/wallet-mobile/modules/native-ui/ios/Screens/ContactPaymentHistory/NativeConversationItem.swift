import Foundation

/// Tagged-union data model for the Contact Payment History screen.
/// One item can be one of:
///   - `"tx"` — an Aztec transaction from the user's PXE history
///   - `"text"` — a plain-text XMTP message exchanged with this contact
///   - `"payment-metadata"` — a verified `AztecFundTransferContent` XMTP DM
///
/// Optional fields are populated only for the kind that uses them, so the
/// same flat shape covers all three without a discriminated-union codec.
struct NativeConversationItem: Identifiable, Codable {
    let id: String
    let kind: String         // "tx" | "text" | "payment-metadata"
    let direction: String    // "sent" | "received" (from user's perspective)
    let timestamp: Double    // milliseconds since epoch

    // "tx" fields (amount in token units, price for fiat formatting)
    let amount: Double?
    let symbol: String?
    let price: Double?
    let status: String?

    // "text" field
    let body: String?

    // "payment-metadata" fields
    let metadataAmount: String?       // atomic decimal string
    let metadataDecimals: Int?
    let metadataTokenSymbol: String?
    let metadataMemo: String?
}
