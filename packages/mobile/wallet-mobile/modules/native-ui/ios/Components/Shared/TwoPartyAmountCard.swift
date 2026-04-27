import SwiftUI

/// Stacked-card chip-roles used by `TwoPartyAmountCard`. Labels and arrow
/// directions match the Figma send/request amount selectors.
enum TwoPartyAmountChipRole {
    case youSend       // "You send" + forward arrow
    case receive       // "Receive" + backward arrow
    case send          // "Send" + forward arrow
    case youRequest    // "You request" + backward arrow

    var label: String {
        switch self {
        case .youSend: return "You send"
        case .receive: return "Receive"
        case .send: return "Send"
        case .youRequest: return "You request"
        }
    }

    var iconSystemName: String {
        switch self {
        case .youSend, .send: return "arrowshape.right.fill"
        case .receive, .youRequest: return "arrowshape.left.fill"
        }
    }
}

/// Person shown in a `TwoPartyAmountCard`: gradient avatar (with optional
/// white "story" ring), name, and @handle. Callers resolve which person to
/// render — the card itself is identity-agnostic.
struct TwoPartyAmountPerson {
    let name: String
    let handle: String
    let avatarColors: [Color]
    var ringed: Bool = false
}

/// Reusable amount-entry card used by the send/request flows. Renders a
/// liquid-glass role chip on top, an optional `Balance: $X` row, then the
/// person + amount slot. Corner style controls which corners stay tight when
/// two cards stack with a 4pt seam.
struct TwoPartyAmountCard<Amount: View>: View {
    enum CornerStyle {
        case roundedTop      // tight bottom — top of a stacked pair
        case roundedBottom   // tight top — bottom of a stacked pair
        case allRounded      // standalone
    }

    let role: TwoPartyAmountChipRole
    let person: TwoPartyAmountPerson
    var balance: Double? = nil
    var cornerStyle: CornerStyle = .allRounded
    @ViewBuilder let amount: () -> Amount

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            chipRow

            HStack(spacing: 8) {
                avatar
                VStack(alignment: .leading, spacing: 0) {
                    Text(person.name)
                        .font(.system(size: 16, weight: .semibold))
                        .tracking(0.3)
                        .foregroundColor(AppTheme.primaryText)
                    Text(person.handle)
                        .font(.system(size: 12, weight: .medium))
                        .foregroundColor(AppTheme.secondaryText)
                }
                Spacer(minLength: 0)
                amount()
            }
            .frame(height: 40)
        }
        .padding(16)
        .background(backgroundShape)
        .shadow(color: .black.opacity(0.05), radius: 22.4, x: 0, y: 0)
    }

    private var chipRow: some View {
        HStack {
            LiquidGlassPill(
                label: role.label,
                icon: role.iconSystemName,
                labelTracking: -0.11,
                shadowRadius: 10.9
            )
            Spacer(minLength: 0)
            if let balance {
                HStack(spacing: 2) {
                    Text("Balance:")
                        .tracking(-0.132)
                    Text(Self.formatBalance(balance))
                        .tracking(-0.132)
                }
                .font(.system(size: 12, weight: .medium))
                .foregroundColor(AppTheme.secondaryText)
            }
        }
    }

    private var avatar: some View {
        GradientInitialAvatar(
            name: person.name,
            colors: person.avatarColors,
            size: 32,
            ringed: person.ringed
        )
    }

    @ViewBuilder
    private var backgroundShape: some View {
        if #available(iOS 16.0, *) {
            UnevenRoundedRectangle(cornerRadii: cornerRadii16, style: .continuous)
                .fill(Color.white.opacity(0.1))
        } else {
            RoundedRectangle(cornerRadius: cornerStyle == .allRounded ? 12 : 8, style: .continuous)
                .fill(Color.white.opacity(0.1))
        }
    }

    @available(iOS 16.0, *)
    private var cornerRadii16: RectangleCornerRadii {
        switch cornerStyle {
        case .roundedTop:
            return RectangleCornerRadii(topLeading: 12, bottomLeading: 4, bottomTrailing: 4, topTrailing: 12)
        case .roundedBottom:
            return RectangleCornerRadii(topLeading: 4, bottomLeading: 12, bottomTrailing: 12, topTrailing: 4)
        case .allRounded:
            return RectangleCornerRadii(topLeading: 12, bottomLeading: 12, bottomTrailing: 12, topTrailing: 12)
        }
    }

    private static func formatBalance(_ value: Double) -> String {
        let formatter = NumberFormatter()
        formatter.numberStyle = .currency
        formatter.currencySymbol = "$"
        formatter.maximumFractionDigits = value.truncatingRemainder(dividingBy: 1) == 0 ? 0 : 2
        return formatter.string(from: NSNumber(value: value)) ?? "$0"
    }
}
