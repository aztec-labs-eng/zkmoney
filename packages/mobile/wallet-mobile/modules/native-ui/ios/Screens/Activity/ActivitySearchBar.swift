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
                        .font(.system(size: 14, weight: .medium))
                        .foregroundColor(AppTheme.secondaryText)
                }
                TextField("", text: $text)
                    .font(.system(size: 14, weight: .medium))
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
                        .font(.system(size: 14))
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
            shadowRadius: 5.5
        ))
    }
}
