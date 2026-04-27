import SwiftUI

/// Full-width destructive action button (pink text + trailing icon on a translucent
/// pink background). Used for "Delete transaction", "Cancel & reclaim funds",
/// "Cancel request", and similar irreversible actions at the bottom of detail sheets.
struct DestructiveActionButton: View {
    let title: String
    var icon: String = "trash.fill"
    var identifier: String? = nil
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack {
                Text(title)
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundColor(Color(hex: "#FE708B"))
                Spacer()
                Image(systemName: icon)
                    .font(.system(size: 14, weight: .medium))
                    .foregroundColor(Color(hex: "#FE708B"))
            }
            .padding(16)
            .background(
                RoundedRectangle(cornerRadius: 12)
                    .fill(Color(hex: "#E6657E").opacity(0.1))
            )
        }
        .buttonStyle(ScaleButtonStyle())
        .modifier(OptionalAccessibilityIdentifier(identifier: identifier))
    }
}

private struct OptionalAccessibilityIdentifier: ViewModifier {
    let identifier: String?

    func body(content: Content) -> some View {
        if let identifier {
            content.accessibilityIdentifier(identifier)
        } else {
            content
        }
    }
}
