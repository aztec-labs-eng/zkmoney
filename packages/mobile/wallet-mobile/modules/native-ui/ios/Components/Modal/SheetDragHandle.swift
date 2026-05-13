import SwiftUI

/// 36×4 white capsule used as the top-of-sheet drag handle. Visual primitive
/// only — callers add their own padding and (for interactive sheets) a
/// `.frame(maxWidth: .infinity).contentShape(Rectangle()).gesture(...)` chain.
///
/// Use `opacity: 0.3` for sheets that are interactive (drag-to-dismiss), where
/// a more visible handle reads as an affordance. Default `0.2` is the
/// decorative-only treatment.
struct SheetDragHandle: View {
    var opacity: Double = 0.2

    var body: some View {
        Capsule()
            .fill(Color.white.opacity(opacity))
            .frame(width: 36, height: 4)
    }
}

// MARK: - Preview

#Preview {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        VStack(spacing: 24) {
            SheetDragHandle()
            SheetDragHandle(opacity: 0.3)
            SheetDragHandle(opacity: 0.6)
        }
    }
}
