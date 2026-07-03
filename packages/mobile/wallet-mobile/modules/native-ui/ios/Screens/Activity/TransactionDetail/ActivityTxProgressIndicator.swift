import SwiftUI

// MARK: - status pills (Cancelled / Replaced)
//
// Mirrors the existing `StatusPill` look used for Successful / Awaiting claim:
// a small `[icon] [label]` pill with a translucent fill. The CANCELLED pill
// uses the destructive accent (muted gray-red) to read as "no-op outcome";
// REPLACED uses the success-green accent because a successor tx mined the
// same effect.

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

struct ActivityReplacedStatusPill: View {
    var body: some View {
        StatusPill(
            label: "Replaced",
            icon: "arrow.triangle.2.circlepath",
            labelColor: AppTheme.accentGreen,
            iconColor: AppTheme.accentGreen
        )
    }
}
