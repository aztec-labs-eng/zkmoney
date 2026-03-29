import SwiftUI

struct CardData: Codable {
    let id: String
    let label: String
    let title: String
    let description: String
    let step: Int
    let totalSteps: Int
    let hasImage: Bool?
    let titleSize: Int?
    let imageName: String?
    let hasGradientBackground: Bool?
}

struct GetStartedCardView: View {
    let card: CardData
    let cardWidth: CGFloat
    let onTap: () -> Void

    // Figma gradient: #A000FF → #0099FF
    private let cardGradient = LinearGradient(
        colors: [Color(hex: "#A000FF"), Color(hex: "#0099FF")],
        startPoint: .bottomLeading,
        endPoint: .topTrailing
    )

    var body: some View {
        Button(action: onTap) {
            ZStack {
                if card.hasGradientBackground ?? false {
                    // Full gradient background for claim-tag style cards
                    CardBackgroundShape()
                        .fill(cardGradient)
                } else {
                    // Card background with notch — gradient fill at 15% opacity
                    CardBackgroundShape()
                        .fill(cardGradient.opacity(0.15))

                    // Gradient stroke at 30% opacity
                    CardBackgroundShape()
                        .stroke(cardGradient, lineWidth: 1)
                        .opacity(0.3)
                }

                // Card content
                HStack(spacing: 0) {
                    // Left: text content — 153px wide, inset 12px from card edge + 12px padding
                    VStack(alignment: .leading, spacing: 4) {
                        // Gradient label (purple→cyan)
                        GradientText(text: card.label, font: .system(size: 12, weight: .medium))

                        // Card title (white→gray gradient) — Figma: 28px medium default, 48px semibold for Balance
                        TitleGradientText(
                            text: card.title,
                            font: .system(
                                size: CGFloat(card.titleSize ?? 28),
                                weight: (card.titleSize ?? 28) >= 40 ? .semibold : .medium
                            )
                        )
                        .lineLimit(3)
                        .fixedSize(horizontal: false, vertical: true)

                        // Description
                        Text(card.description)
                            .font(.system(size: 12, weight: .regular))
                            .foregroundColor(AppTheme.secondaryText)
                    }
                    .frame(maxWidth: (card.hasImage ?? false) ? 153 : .infinity, alignment: .leading)

                    if card.hasImage ?? false {
                        Spacer(minLength: 12)

                        // Right: illustration — 153x148
                        ZStack {
                            if let imgName = card.imageName {
                                Image(imgName, bundle: NativeUIBundle.bundle)
                                    .resizable()
                                    .aspectRatio(contentMode: .fit)
                                    .frame(width: 100, height: 100)
                            } else {
                                Image("card-gem-1", bundle: NativeUIBundle.bundle)
                                    .resizable()
                                    .aspectRatio(contentMode: .fit)
                                    .frame(width: 100, height: 100)
                            }
                        }
                        .frame(width: 153, height: 148)
                        .clipShape(RoundedRectangle(cornerRadius: 4))
                    }
                }
                .padding(.horizontal, 24)
                .padding(.vertical, 12)
            }
            .frame(width: cardWidth, height: 172)
        }
        .buttonStyle(ScaleButtonStyle())
    }
}
