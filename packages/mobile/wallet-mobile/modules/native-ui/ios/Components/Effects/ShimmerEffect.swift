import SwiftUI

/// Sweeping-highlight shimmer applied via `.shimmering(active:)`. The
/// underlying content keeps rendering at reduced opacity so a stale
/// or placeholder value (e.g. the home-screen "$0.00" before the
/// first balance fetch lands) stays readable while a brighter band
/// scrolls across the glyphs to telegraph "value is loading".
///
/// The sweep is driven by `TimelineView(.animation)` rather than a
/// `withAnimation { phase = 1 }.repeatForever(...)` against a `@State`
/// phase. The latter previewed fine but stalled in the running app —
/// the implicit-animation lifecycle never kicked off after the host
/// `UIHostingController` settled, so `phase` stayed at 0 and the
/// highlight sat parked off-screen left, masking the overlay copy of
/// the content to nothing (which surfaced as "the text just dimmed,
/// no sweep"). `TimelineView` samples the display clock every frame
/// and computes phase deterministically, sidestepping that lifecycle
/// entirely.
struct ShimmerEffect: ViewModifier {
    var isActive: Bool
    /// Seconds the highlight band takes to cross the content.
    var duration: Double = 1.4
    /// Opacity of the base content while the shimmer runs.
    var dimOpacity: Double = 0.35
    /// Highlight band width as a fraction of the content's width.
    var bandWidthFraction: CGFloat = 0.55

    func body(content: Content) -> some View {
        ZStack {
            content
                .opacity(isActive ? dimOpacity : 1)

            if isActive {
                TimelineView(.animation) { timeline in
                    let t = timeline.date.timeIntervalSinceReferenceDate
                    let phase = CGFloat(t.truncatingRemainder(dividingBy: duration) / duration)

                    content
                        .mask(
                            GeometryReader { geo in
                                let bandW = max(geo.size.width * bandWidthFraction, 1)
                                LinearGradient(
                                    stops: [
                                        .init(color: .clear, location: 0.0),
                                        .init(color: .white, location: 0.5),
                                        .init(color: .clear, location: 1.0),
                                    ],
                                    startPoint: .leading,
                                    endPoint: .trailing
                                )
                                .frame(width: bandW)
                                .offset(x: phase * (geo.size.width + bandW) - bandW)
                            }
                        )
                }
            }
        }
    }
}

extension View {
    /// Apply a sweeping-highlight shimmer while `active` is true.
    /// Pass `false` and the view renders untouched at full opacity.
    func shimmering(
        active: Bool,
        duration: Double = 1.4,
        dimOpacity: Double = 0.35,
        bandWidthFraction: CGFloat = 0.55
    ) -> some View {
        modifier(
            ShimmerEffect(
                isActive: active,
                duration: duration,
                dimOpacity: dimOpacity,
                bandWidthFraction: bandWidthFraction
            )
        )
    }
}

// MARK: - Preview

#Preview("Shimmer on text") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        VStack(spacing: 32) {
            Text("$1,234.56")
                .font(.appHero)
                .foregroundColor(.white)
                .shimmering(active: true)

            Text("$0.00")
                .font(.appHero)
                .foregroundColor(.white)
                .shimmering(active: true)

            Text("$1,234.56")
                .font(.appHero)
                .foregroundColor(.white)
                .shimmering(active: false)
        }
        .padding(24)
    }
}
