import SwiftUI

/// 64×4 white capsule used as the top-of-sheet drag handle — the same handle
/// `SheetSurface` overlays, so every sheet (custom-overlay or system `.sheet`)
/// shares one handle. Visual primitive only — callers add their own padding and
/// (for interactive sheets) a
/// `.frame(maxWidth: .infinity).contentShape(Rectangle()).gesture(...)` chain.
///
/// Default `opacity: 0.3` matches the `SheetSurface` handle. Pass a higher value
/// only where a more prominent affordance is wanted.
struct SheetDragHandle: View {
    var opacity: Double = 0.3

    var body: some View {
        Capsule()
            .fill(Color.white.opacity(opacity))
            .frame(width: 64, height: 4)
    }
}

// MARK: - Preview

#Preview("Opacity variants") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        VStack(spacing: 24) {
            SheetDragHandle()
            SheetDragHandle(opacity: 0.3)
            SheetDragHandle(opacity: 0.6)
        }
    }
}
