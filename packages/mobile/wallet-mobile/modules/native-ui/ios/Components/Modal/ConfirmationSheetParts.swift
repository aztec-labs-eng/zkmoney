import SwiftUI

/// Shared building blocks for transaction-confirmation bottom sheets
/// (`PaymentLinkConfirmSheet`, future `ContactConfirmationSheet`, …). Each sheet
/// composes these in its own order — the goal is consistent typography /
/// spacing across confirmation surfaces, not a single fixed layout.

// MARK: - Header

/// Centered title + trailing close (×) button, sized for confirmation sheets.
struct ConfirmationSheetHeader: View {
    let title: String
    var onClose: () -> Void = {}

    var body: some View {
        ZStack {
            Text(title)
                .font(.system(size: 20, weight: .semibold))
                .tracking(0.3)
                .foregroundColor(.white)

            HStack {
                Spacer()
                Button(action: onClose) {
                    Image(systemName: "xmark")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundColor(.white)
                        .frame(width: 32, height: 32)
                        .background(Circle().fill(Color.white.opacity(0.05)))
                        .overlay(Circle().strokeBorder(Color.white.opacity(0.08), lineWidth: 1))
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Close")
            }
        }
    }
}

// MARK: - Section label

/// Small "From" / "To" caption used above party cards.
struct ConfirmationSheetSectionLabel: View {
    let text: String

    init(_ text: String) {
        self.text = text
    }

    var body: some View {
        Text(text)
            .font(.system(size: 12, weight: .medium))
            .foregroundColor(Color(hex: "#BFC2D7"))
            .tracking(-0.132)
    }
}

// MARK: - Party card

/// Avatar + name + handle + trailing amount, in a 12pt-radius bordered card.
/// The avatar is a `@ViewBuilder` slot so callers pick the avatar treatment
/// (white-ringed, gradient-ringed, image, …).
struct ConfirmationSheetPartyCard<Avatar: View>: View {
    let name: String
    let handle: String
    let trailingText: String
    var trailingColor: Color = Color(hex: "#FDFDFD")
    @ViewBuilder let avatar: () -> Avatar

    var body: some View {
        HStack(spacing: 8) {
            avatar()

            VStack(alignment: .leading, spacing: 0) {
                Text(name)
                    .font(.system(size: 16, weight: .semibold))
                    .tracking(0.3)
                    .foregroundStyle(AppTheme.titleTextGradient)
                Text(handle)
                    .font(.system(size: 12, weight: .medium))
                    .foregroundColor(Color(hex: "#BFC2D7"))
            }

            Spacer(minLength: 8)

            Text(trailingText)
                .font(.system(size: 18, weight: .medium))
                .foregroundColor(trailingColor)
        }
        .padding(12)
        .frame(maxWidth: .infinity)
        .background(
            RoundedRectangle(cornerRadius: 12)
                .fill(Color.white.opacity(0.05))
                .overlay(
                    RoundedRectangle(cornerRadius: 12)
                        .strokeBorder(Color.white.opacity(0.1), lineWidth: 1)
                )
        )
    }
}

// MARK: - Detail row

/// 14pt `label : value` row used below the From/To block.
struct ConfirmationSheetDetailRow: View {
    let label: String
    let value: String

    var body: some View {
        HStack {
            Text(label)
                .font(.system(size: 14))
                .foregroundColor(Color(hex: "#BFC2D7"))
            Spacer(minLength: 8)
            Text(value)
                .font(.system(size: 14, weight: .medium))
                .foregroundColor(.white)
                .multilineTextAlignment(.trailing)
        }
        .padding(.vertical, 4)
    }
}
