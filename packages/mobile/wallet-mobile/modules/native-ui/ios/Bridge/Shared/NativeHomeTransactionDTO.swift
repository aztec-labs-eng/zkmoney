import Foundation
import SwiftUI

struct NativeAvatarDTO: Decodable {
    let type: String
    var name: String? = nil
    /// Two hex colours for `type == "contact"`. Decoded into the gradient
    /// `[Color]` array on `HomeTransactionAvatar.contact`. Ignored for
    /// other avatar types.
    var colorHex: [String]? = nil
}

struct NativeTransactionRowActionDTO: Decodable {
    let id: String
    let title: String
    let style: String
    var icon: String? = nil
}

struct NativeHomeTransactionDTO: Decodable {
    let id: String
    let counterparty: String
    let timestampMs: Double
    let amountFormatted: String
    let kind: String
    var pending: Bool = false
    var phaseLabel: String? = nil
    var counterpartyBadge: String? = nil
    var avatar: NativeAvatarDTO? = nil
    var actions: [NativeTransactionRowActionDTO]? = nil
    /// race-leg classification (`'send'` / `'cancel'`).
    /// Optional for back-compat — older payloads omit the field.
    var legKind: String? = nil
    /// whether to expose the Cancel affordance for this row.
    var canShowCancel: Bool? = nil
}

enum NativeHomeTransactionMapper {
    static func toHomeTransaction(
        _ dto: NativeHomeTransactionDTO,
        onAction: ((String, String) -> Void)? = nil
    ) -> HomeTransaction {
        HomeTransaction(
            id: dto.id,
            counterparty: dto.counterparty,
            counterpartyBadge: dto.counterpartyBadge,
            timestamp: Date(timeIntervalSince1970: dto.timestampMs / 1000),
            amount: dto.amountFormatted,
            kind: HomeTransactionKind(rawValue: dto.kind) ?? .received,
            avatar: avatar(from: dto.avatar),
            pending: dto.pending,
            phaseLabel: dto.phaseLabel,
            actions: (dto.actions ?? []).map { action in
                TransactionRowAction(
                    title: action.title,
                    style: action.style == "gradient" ? .gradient : .neutral,
                    icon: action.icon,
                    onTap: { onAction?(dto.id, action.id) }
                )
            },
            legKind: dto.legKind ?? "send",
            canShowCancel: dto.canShowCancel ?? false
        )
    }

    static func decode(_ json: String?, onAction: ((String, String) -> Void)? = nil) -> [HomeTransaction] {
        guard let json, let data = json.data(using: .utf8) else { return [] }
        do {
            let dtos = try JSONDecoder().decode([NativeHomeTransactionDTO].self, from: data)
            return dtos.map { toHomeTransaction($0, onAction: onAction) }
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
        case "linkGlyph":
            return .linkGlyph
        case "walletGlyph":
            return .walletGlyph
        case "image":
            return .image(assetName: dto.name ?? "")
        case "contact":
            // Need both `name` (for the initial) and `colorHex` (gradient).
            // Falls back to brandGradient if either is missing so a malformed
            // payload doesn't render a broken avatar.
            guard let name = dto.name, let hex = dto.colorHex, !hex.isEmpty else {
                return .brandGradient
            }
            return .contact(name: name, colors: hex.map { Color(hex: $0) })
        default:
            return .brandGradient
        }
    }
}
