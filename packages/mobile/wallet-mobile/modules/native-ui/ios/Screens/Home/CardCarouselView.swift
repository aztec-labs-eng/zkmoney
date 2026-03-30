import SwiftUI

struct CardCarouselView: View {
    let cards: [CardData]
    let onCardTap: (String) -> Void
    @Binding var activeIndex: Int

    var body: some View {
        let screenWidth = UIScreen.main.bounds.width
        let cardWidth = screenWidth - 48

        ZStack(alignment: .bottom) {
            TabView(selection: $activeIndex) {
                ForEach(Array(cards.enumerated()), id: \.element.id) { index, card in
                    GetStartedCardView(
                        card: card,
                        cardWidth: cardWidth,
                        onTap: { onCardTap(card.id) }
                    )
                    .tag(index)
                }
            }
            .tabViewStyle(PageTabViewStyle(indexDisplayMode: .never))
            .frame(height: 172)
            // Break out of the 24px horizontal padding to go edge-to-edge
            .padding(.horizontal, -24)

            // Pagination dots in the card's bottom notch area
            HStack(spacing: 4) {
                ForEach(0..<cards.count, id: \.self) { index in
                    Circle()
                        .fill(index == activeIndex ? Color.white : Color.white.opacity(0.2))
                        .frame(
                            width: index == activeIndex ? 8 : 6,
                            height: index == activeIndex ? 8 : 6
                        )
                        .animation(.easeInOut(duration: 0.2), value: activeIndex)
                }
            }
            .padding(.bottom, 6)
        }
    }
}
