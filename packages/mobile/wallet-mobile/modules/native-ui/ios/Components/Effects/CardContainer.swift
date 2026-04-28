import SwiftUI

/// Translucent rounded card surface used across the app for row groups,
/// transaction cards, and content panels over the dark background.
/// Pairs `AppTheme.cardSurface` (white @ 5%) with a rounded clip.
///
/// Usage:
/// ```swift
/// VStack { ... }
///     .padding(12)
///     .cardContainer()                 // 12pt corner radius
///
/// VStack { ... }
///     .padding(16)
///     .cardContainer(cornerRadius: 16) // larger surface
/// ```
///
/// Variants that need a stroked border or a different fill should compose
/// the underlying primitives directly — this modifier intentionally stays
/// the minimal "fill + clip" shape so it captures only the shared base.
struct CardContainer: ViewModifier {
    var cornerRadius: CGFloat = 12

    func body(content: Content) -> some View {
        content
            .background(AppTheme.cardSurface)
            .clipShape(RoundedRectangle(cornerRadius: cornerRadius))
    }
}

extension View {
    func cardContainer(cornerRadius: CGFloat = 12) -> some View {
        modifier(CardContainer(cornerRadius: cornerRadius))
    }
}
