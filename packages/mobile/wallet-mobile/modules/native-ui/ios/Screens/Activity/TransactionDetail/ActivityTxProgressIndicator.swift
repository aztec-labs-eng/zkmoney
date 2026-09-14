import SwiftUI

// MARK: - status pill (Cancelled)
//
// Mirrors the existing `StatusPill` look used for Successful / Unclaimed:
// a small `[icon] [label]` pill with a translucent fill. The CANCELLED pill
// uses the destructive accent (muted gray-red) to read as "no-op outcome".

struct ActivityCancelledStatusPill: View {
    var body: some View {
        StatusPill(
            label: "Cancelled",
            icon: "xmark.octagon.fill",
            labelColor: AppTheme.accentPink,
            iconColor: AppTheme.accentPink
        )
    }
}
