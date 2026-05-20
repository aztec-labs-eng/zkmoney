import SwiftUI

struct ActivitySearchBar: View {
    @Binding var text: String
    var placeholder: String = "Search"
    @FocusState private var isFocused: Bool

    var body: some View {
        HStack(spacing: 8) {
            SearchIconShape()
                .fill(AppTheme.secondaryText)
                .frame(width: 18, height: 18)

            ZStack(alignment: .leading) {
                if text.isEmpty {
                    Text(placeholder)
                        .font(.scaledSen(14, weight: .medium, relativeTo: .body))
                        .foregroundColor(AppTheme.secondaryText)
                }
                TextField("", text: $text)
                    .font(.scaledSen(14, weight: .medium, relativeTo: .body))
                    .foregroundColor(.white)
                    .tint(AppTheme.purpleAccent)
                    .focused($isFocused)
                    .submitLabel(.search)
                    .autocorrectionDisabled()
                    .textInputAutocapitalization(.never)
                    .accessibilityIdentifier("activity-search-input")
            }

            if !text.isEmpty {
                Button(action: { text = "" }) {
                    Image(systemName: "xmark.circle.fill")
                        .font(.appBody)
                        .foregroundColor(AppTheme.secondaryText)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Clear search")
            }
        }
        .padding(.horizontal, 24)
        .frame(height: 40)
        .frame(maxWidth: .infinity)
        .modifier(LiquidGlassCapsuleModifier(
            fallbackColor: Color.white.opacity(0.03),
            shadowColor: .black.opacity(0.1),
            shadowRadius: 11
        ))
    }
}

// MARK: - Preview

private struct ActivitySearchBarPreviewHost: View {
    @State private var text: String

    init(initial: String = "") {
        _text = State(initialValue: initial)
    }

    var body: some View {
        ZStack {
            AppTheme.backgroundGradient.ignoresSafeArea()
            ActivitySearchBar(text: $text)
                .padding(24)
        }
    }
}

#Preview("Empty") {
    ActivitySearchBarPreviewHost()
}

#Preview("With Text") {
    ActivitySearchBarPreviewHost(initial: "Alice")
}
