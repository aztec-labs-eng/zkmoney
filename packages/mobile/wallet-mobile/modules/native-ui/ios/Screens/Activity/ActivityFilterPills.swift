import SwiftUI

enum ActivityFilter: String, CaseIterable, Identifiable {
    case received
    case sent
    case pending
    case withdrawal
    case deposit

    var id: String { rawValue }
    var displayLabel: String { rawValue.capitalized }
}

struct ActivityFilterPills: View {
    @Binding var activeFilter: ActivityFilter?

    private let brandGradient = LinearGradient(
        colors: [Color(hex: "#A000FF"), Color(hex: "#0099FF")],
        startPoint: .leading,
        endPoint: .trailing
    )

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(ActivityFilter.allCases) { filter in
                    pill(for: filter)
                }
            }
            .padding(.horizontal, 24)
        }
    }

    private func pill(for filter: ActivityFilter) -> some View {
        let isActive = activeFilter == filter

        return Button(action: {
            withAnimation(.spring(response: 0.25, dampingFraction: 0.85)) {
                activeFilter = isActive ? nil : filter
            }
        }) {
            Text(filter.displayLabel)
                .font(.system(size: 14, weight: .medium))
                .foregroundColor(isActive ? .white : Color(hex: "#BFC2D7"))
                .padding(.horizontal, 24)
                .padding(.vertical, 8)
                .background(
                    Group {
                        if isActive {
                            brandGradient
                        } else {
                            Color.white.opacity(0.03)
                        }
                    }
                )
                .clipShape(Capsule())
                .shadow(color: .black.opacity(0.1), radius: 5.5, x: 0, y: 0)
        }
        .buttonStyle(ScaleButtonStyle())
        .accessibilityIdentifier("activity-filter-\(filter.rawValue)")
    }
}
