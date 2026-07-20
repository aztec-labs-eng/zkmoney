import SwiftUI

/// Quick-fill amount chip ("$10", "$25", …). Pill-shaped liquid glass
/// (Figma 3717:19269), with the faint white fill as the pre-iOS-26
/// fallback. Designed to sit in a horizontal row above the keyboard on
/// amount-entry surfaces. Pass `glass: false` for a flat solid pill on
/// surfaces that don't use the aurora (frames 7458-2881/2991).
struct AmountChip: View {
    let value: Int
    var glass: Bool = true
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            label
        }
        .buttonStyle(ScaleButtonStyle())
    }

    @ViewBuilder
    private var label: some View {
        // Sen SemiBold 14 per Figma 3717:19269 (matches the Activity
        // filter pills, which also render their labels in Sen).
        let text = Text("$\(value)")
            .font(.scaledSen(14, weight: .semibold, relativeTo: .body))
            .foregroundColor(AppTheme.secondaryText)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 12)
        if glass {
            text.modifier(LiquidGlassCapsuleModifier(
                fallbackColor: Color.white.opacity(0.05)
            ))
        } else {
            // Flat pill: a faint solid fill, no glass — reads cleanly against
            // the solid action-tray panel on the request amount screen.
            text.background(Capsule().fill(Color.white.opacity(0.06)))
        }
    }
}

/// Convenience row of `AmountChip`s with even spacing.
struct AmountChipRow: View {
    let values: [Int]
    var glass: Bool = true
    let onSelect: (Int) -> Void

    var body: some View {
        HStack(spacing: 8) {
            ForEach(values, id: \.self) { value in
                AmountChip(value: value, glass: glass, action: { onSelect(value) })
            }
        }
    }
}

#Preview("Chip row") {
    ZStack {
        AppTheme.background.ignoresSafeArea()
        AmountChipRow(values: [10, 25, 50, 250], onSelect: { _ in })
            .padding(24)
    }
    .colorScheme(.dark)
}
