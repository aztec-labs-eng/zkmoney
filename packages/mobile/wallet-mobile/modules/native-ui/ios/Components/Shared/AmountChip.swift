import SwiftUI

/// Quick-fill amount chip ("$10", "$25", …). Pill-shaped, faint white fill.
/// Designed to sit in a horizontal row above the keyboard on amount-entry
/// surfaces.
struct AmountChip: View {
    let value: Int
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text("$\(value)")
                .font(.system(size: 14, weight: .semibold))
                .foregroundColor(Color(hex: "#BFC2D7"))
                .frame(maxWidth: .infinity)
                .padding(.vertical, 12)
                .background(
                    Capsule().fill(Color.white.opacity(0.05))
                )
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
        Color(hex: "#181818").ignoresSafeArea()
        AmountChipRow(values: [10, 25, 50, 250], onSelect: { _ in })
            .padding(24)
    }
    .colorScheme(.dark)
}
