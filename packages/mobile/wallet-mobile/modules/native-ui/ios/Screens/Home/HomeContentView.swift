import SwiftUI
import UIKit

class HomeViewModel: ObservableObject {
    @Published var cards: [CardData] = []
    @Published var activeCardIndex: Int = 0
    @Published var unreadMessageCount: Int = 0
}

struct HomeContentView: View {
    @ObservedObject var viewModel: HomeViewModel

    var onSearchTap: (() -> Void)?
    var onScanTap: (() -> Void)?
    var onNotificationTap: (() -> Void)?
    var onProfileTap: (() -> Void)?
    var onMessagesTap: (() -> Void)?
    var onAddFundsTap: (() -> Void)?
    var onSendFundsTap: (() -> Void)?
    var onCardTap: ((String) -> Void)?

    var body: some View {
        ZStack {
            Color(hex: "#181818").ignoresSafeArea()

            RadialGradient(
                gradient: Gradient(stops: [
                    .init(color: Color(hex: "#6935FE"), location: 0),
                    .init(color: Color(hex: "#821DFE"), location: 0.084),
                    .init(color: Color(hex: "#9A05FE"), location: 0.168),
                    .init(color: Color(hex: "#841BFF").opacity(0.925), location: 0.276),
                    .init(color: Color(hex: "#6E30FF").opacity(0.85), location: 0.385),
                    .init(color: Color(hex: "#5426C1").opacity(0.888), location: 0.453),
                    .init(color: Color(hex: "#3B1D84").opacity(0.925), location: 0.522),
                    .init(color: Color(hex: "#2E1865").opacity(0.944), location: 0.556),
                    .init(color: Color(hex: "#211346").opacity(0.963), location: 0.590),
                    .init(color: Color(hex: "#140E27").opacity(0.981), location: 0.624),
                    .init(color: Color(hex: "#0D0B17").opacity(0.991), location: 0.642),
                    .init(color: Color(hex: "#070908"), location: 0.659),
                ]),
                center: UnitPoint(x: 0.5, y: 1.435),
                startRadius: 0,
                endRadius: UIScreen.main.bounds.height * 1.28
            )
            .ignoresSafeArea()

            ScrollView(.vertical, showsIndicators: false) {
                VStack(spacing: 32) {
                    VStack(alignment: .leading, spacing: 16) {
                        TitleGradientText(
                            text: "Discover",
                            font: .system(size: 20, weight: .semibold)
                        )

                        if !viewModel.cards.isEmpty {
                            CardCarouselView(
                                cards: viewModel.cards,
                                onCardTap: { id in onCardTap?(id) },
                                activeIndex: $viewModel.activeCardIndex
                            )
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)

                    AddFundsSectionView()

                    ActionButtonsView(
                        onAddFundsTap: { onAddFundsTap?() },
                        onSendFundsTap: { onSendFundsTap?() }
                    )

                    Color.clear.frame(height: 80)
                }
                .padding(.horizontal, 24)
                .padding(.top, 72)
            }
            .disableScrollViewTouchDelay()

        }
        .overlay(alignment: .top) {
            NavBarView(
                onSearchTap: { onSearchTap?() },
                onScanTap: { onScanTap?() },
                onNotificationTap: { onNotificationTap?() },
                onProfileTap: { onProfileTap?() },
                onMessagesTap: { onMessagesTap?() },
                unreadMessageCount: viewModel.unreadMessageCount
            )
            .padding(.horizontal, 16)
            .background(
                LinearGradient(
                    stops: [
                        .init(color: AppTheme.background, location: 0),
                        .init(color: AppTheme.background, location: 0.7),
                        .init(color: AppTheme.background.opacity(0), location: 1),
                    ],
                    startPoint: .top,
                    endPoint: .bottom
                )
            )
        }
    }
}
