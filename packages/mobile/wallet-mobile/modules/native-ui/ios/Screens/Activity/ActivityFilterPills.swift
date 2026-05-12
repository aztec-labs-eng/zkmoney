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

    private let brandGradient = AppTheme.purpleCyanGradient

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
                .font(.appBodyMedium)
                .foregroundColor(isActive ? .white : AppTheme.secondaryText)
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

// MARK: - Preview

private struct ActivityFilterPillsPreviewHost: View {
    @State private var activeFilter: ActivityFilter?

    init(initial: ActivityFilter? = nil) {
        _activeFilter = State(initialValue: initial)
    }

    var body: some View {
        ZStack {
            AppTheme.backgroundGradient.ignoresSafeArea()
            ActivityFilterPills(activeFilter: $activeFilter)
        }
    }
}

#Preview("No Filter") {
    ActivityFilterPillsPreviewHost()
}

#Preview("Sent Active") {
    ActivityFilterPillsPreviewHost(initial: .sent)
}
