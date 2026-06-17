import SwiftUI

/// Quick-fill amount chip ("$10", "$25", …). Pill-shaped liquid glass
/// (Figma 3717:19269), with the faint white fill as the pre-iOS-26
/// fallback. Designed to sit in a horizontal row above the keyboard on
/// amount-entry surfaces.
struct AmountChip: View {
    let value: Int
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text("$\(value)")
                // Sen SemiBold 14 per Figma 3717:19269 (matches the Activity
                // filter pills, which also render their labels in Sen).
                .font(.scaledSen(14, weight: .semibold, relativeTo: .body))
                .foregroundColor(AppTheme.secondaryText)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 12)
                .modifier(LiquidGlassCapsuleModifier(
                    fallbackColor: Color.white.opacity(0.05)
                ))
        }
        .buttonStyle(ScaleButtonStyle())
    }
}

/// Convenience row of `AmountChip`s with even spacing.
struct AmountChipRow: View {
    let values: [Int]
    let onSelect: (Int) -> Void

    var body: some View {
        HStack(spacing: 8) {
            ForEach(values, id: \.self) { value in
                AmountChip(value: value, action: { onSelect(value) })
            }
        }
    }
}

#Preview {
    ZStack {
        AppTheme.background.ignoresSafeArea()
        AmountChipRow(values: [10, 25, 50, 250], onSelect: { _ in })
            .padding(24)
    }
    .colorScheme(.dark)
}
