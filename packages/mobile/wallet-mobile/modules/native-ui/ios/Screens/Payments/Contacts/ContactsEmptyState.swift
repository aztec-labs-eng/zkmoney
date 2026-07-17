import SwiftUI

/// "No contacts yet" placeholder shown under the "All contacts" header in
/// `ContactsView` when the user has zero saved contacts. Matches Figma
/// 5603:2222 — a gradient person-card glyph with a frosted square offset to its
/// top-right, above a gradient title.
struct ContactsEmptyState: View {
    var body: some View {
        VStack(spacing: 24) {
            illustration

            Text("No contacts yet")
                .font(.appCardTitleMedium)
                .foregroundStyle(
                    LinearGradient(
                        colors: [.white, Color(hex: "#DEDEDE")],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    )
                )
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 32)
    }

    // MARK: - Illustration

    /// Composite of the gradient person card and the frosted overlay square,
    /// laid out at the exact Figma offsets (person at (0, 14.27), frosted at
    /// (15.94, 0)) within a 96.35 x 94.68 bounding box.
    private var illustration: some View {
        ZStack(alignment: .topLeading) {
            personCard
                .offset(x: 0, y: 14.27)

            RoundedRectangle(cornerRadius: 3.983, style: .continuous)
                .fill(Color.white.opacity(0.1))
                .frame(width: 80.41, height: 80.41)
                .offset(x: 15.94, y: 0)
        }
        .frame(width: 96.35, height: 94.68, alignment: .topLeading)
        .accessibilityHidden(true)
    }

    private var personCard: some View {
        ZStack {
            RoundedRectangle(cornerRadius: 3.983, style: .continuous)
                .fill(LinearGradient(
                    stops: [
                        .init(color: Color(hex: "#9907FF"), location: 0.269),
                        .init(color: Color(hex: "#8718FF"), location: 0.399),
                        .init(color: Color(hex: "#7529FF"), location: 0.529),
                        .init(color: Color(hex: "#2E6DFE"), location: 0.779),
                        .init(color: Color(hex: "#181818"), location: 1.0),
                    ],
                    startPoint: UnitPoint(x: -0.257, y: -0.256),
                    endPoint: UnitPoint(x: 0.851, y: 0.971)
                ))

            ContactsPersonShape()
                .stroke(Color.white, lineWidth: 0.797)
        }
        .frame(width: 80.41, height: 80.41)
        .clipShape(RoundedRectangle(cornerRadius: 3.983, style: .continuous))
    }
}

// MARK: - Preview

#Preview("Default") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        ContactsEmptyState()
    }
}
