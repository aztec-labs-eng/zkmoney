import SwiftUI

/// "No transactions yet" placeholder used in `ContactDetailContentView`. Matches
/// Figma node 3717:19045 — an invoice document (with a gradient corner fold and
/// three text lines) and a gradient "$" coin badge in the lower-right.
struct ContactDetailEmptyState: View {
    var body: some View {
        VStack(spacing: 24) {
            illustration

            Text("No transactions yet")
                .font(.appCardTitleMedium)
                .foregroundStyle(
                    LinearGradient(
                        colors: [.white, Color(hex: "#DEDEDE")],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    )
                )
        }
    }

    // MARK: - Illustration

    /// zk.money purple→blue gradient shared by the corner fold and the coin,
    /// with per-element start/end points mapped from the Figma `userSpaceOnUse`
    /// vectors.
    private func zkGradient(start: UnitPoint, end: UnitPoint) -> LinearGradient {
        LinearGradient(
            stops: [
                .init(color: Color(hex: "#9907FF"), location: 0.269),
                .init(color: Color(hex: "#8718FF"), location: 0.399),
                .init(color: Color(hex: "#7529FF"), location: 0.529),
                .init(color: Color(hex: "#2E6DFE"), location: 0.779),
                .init(color: Color(hex: "#181818"), location: 1.0),
            ],
            startPoint: start,
            endPoint: end
        )
    }

    /// Composite laid out at the exact Figma offsets within a 117.94 x 121
    /// bounding box: document at (0, 0), text lines at (9.12, 45.29), coin at
    /// (77.16, 80.22).
    private var illustration: some View {
        ZStack(alignment: .topLeading) {
            // Document (body + corner fold + text lines)
            InvoiceDocBodyShape()
                .fill(Color.white.opacity(0.1))
                .frame(width: 89.356, height: 107.512)
                .overlay(
                    InvoiceDocFoldShape()
                        .fill(zkGradient(
                            start: UnitPoint(x: 0.620, y: -0.053),
                            end: UnitPoint(x: 0.884, y: 0.244)
                        ))
                        .frame(width: 89.356, height: 107.512)
                )
                .overlay(alignment: .topLeading) {
                    InvoiceLinesShape()
                        .stroke(
                            Color.white,
                            style: StrokeStyle(lineWidth: 0.869, lineCap: .round, lineJoin: .round)
                        )
                        .frame(width: 71.11, height: 20.312)
                        .offset(x: 9.12, y: 45.29)
                }

            // "$" coin badge
            ZStack {
                Circle()
                    .fill(zkGradient(
                        start: UnitPoint(x: -0.257, y: -0.256),
                        end: UnitPoint(x: 0.851, y: 0.971)
                    ))
                DollarSignShape()
                    .stroke(
                        Color.white,
                        style: StrokeStyle(lineWidth: 0.869, lineCap: .round, lineJoin: .round)
                    )
            }
            .frame(width: 40.782, height: 40.782)
            .offset(x: 77.16, y: 80.22)
        }
        .frame(width: 117.94, height: 121, alignment: .topLeading)
        .accessibilityHidden(true)
    }
}

// MARK: - Preview

#Preview("Default") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        ContactDetailEmptyState()
    }
}
