import Foundation

struct NativeAvatarDTO: Decodable {
    let type: String
    var name: String? = nil
}

struct NativeHomeTransactionDTO: Decodable {
    let id: String
    let counterparty: String
    let timestampMs: Double
    let amountFormatted: String
    let kind: String
    var pending: Bool = false
    var counterpartyBadge: String? = nil
    var avatar: NativeAvatarDTO? = nil
    /// U10: race-leg classification (`'send'` / `'cancel'` / `'speedup'`).
    /// Optional for back-compat — older payloads omit the field.
    var legKind: String? = nil
    /// U10: whether to expose the Cancel affordance for this row.
    var canShowCancel: Bool? = nil
    /// U10: whether to expose the Speed Up affordance for this row.
    var canShowSpeedUp: Bool? = nil
}

enum NativeHomeTransactionMapper {
    static func toHomeTransaction(_ dto: NativeHomeTransactionDTO) -> HomeTransaction {
        HomeTransaction(
            id: dto.id,
            counterparty: dto.counterparty,
            counterpartyBadge: dto.counterpartyBadge,
            timestamp: Date(timeIntervalSince1970: dto.timestampMs / 1000),
            amount: dto.amountFormatted,
            kind: HomeTransactionKind(rawValue: dto.kind) ?? .received,
            avatar: avatar(from: dto.avatar),
            pending: dto.pending,
            legKind: dto.legKind ?? "send",
            canShowCancel: dto.canShowCancel ?? false,
            canShowSpeedUp: dto.canShowSpeedUp ?? false
        )
    }

    static func decode(_ json: String?) -> [HomeTransaction] {
        guard let json, let data = json.data(using: .utf8) else { return [] }
        do {
            let dtos = try JSONDecoder().decode([NativeHomeTransactionDTO].self, from: data)
            return dtos.map(toHomeTransaction)
        } catch {
            print("[NativeUI] Failed to decode transactions: \(error)")
            return []
        }
    }

    private static func avatar(from dto: NativeAvatarDTO?) -> HomeTransactionAvatar {
        guard let dto else { return .brandGradient }
        switch dto.type {
        case "brandGradientIcon":
            return .brandGradientIcon(systemName: dto.name ?? "arrow.up")
        case "image":
            return .image(assetName: dto.name ?? "")
        default:
            return .brandGradient
        }
    }
}
