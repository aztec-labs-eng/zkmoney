import SwiftUI

/// Parsed security item — JSON DTO from the TS layer. The data model, not a
/// view. Rendering happens at the `SecurityPrivacyContentView` call site via
/// `SettingsRow`.
struct SecurityItemData: Identifiable {
    var id: String { key }
    let key: String
    let needsAttention: Bool
    let toggleable: Bool
    let toggleValue: Bool

    /// Parses a JSON array of `{key, needsAttention, toggleable?, toggleValue?}`.
    static func parse(_ json: String?) -> [SecurityItemData] {
        guard let json = json, let data = json.data(using: .utf8) else { return [] }
        guard let arr = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] else {
            return []
        }
        return arr.compactMap { dict in
            guard let key = dict["key"] as? String else { return nil }
            return SecurityItemData(
                key: key,
                needsAttention: (dict["needsAttention"] as? Bool) ?? false,
                toggleable: (dict["toggleable"] as? Bool) ?? false,
                toggleValue: (dict["toggleValue"] as? Bool) ?? false,
            )
        }
    }

    /// SF Symbol for the item's icon circle.
    var iconName: String {
        switch key {
        case "passkey": return "person.fill"
        case "email": return "envelope.fill"
        case "biometrics": return "touchid"
        case "secret-key": return "icloud.and.arrow.up.fill"
        case "signing-key": return "key.fill"
        case "xmtp-backup": return "icloud.and.arrow.up"
        case "xmtp-restore": return "icloud.and.arrow.down"
        default: return "circle.fill"
        }
    }

    /// Display label for the row.
    var displayLabel: String {
        switch key {
        case "passkey": return "Passkey"
        case "email": return "Email address"
        case "biometrics": return "Biometrics"
        case "secret-key": return "Secret key"
        case "signing-key": return "Signing Key"
        case "xmtp-backup": return "Back up messages"
        case "xmtp-restore": return "Restore messages"
        default: return key
        }
    }
}
