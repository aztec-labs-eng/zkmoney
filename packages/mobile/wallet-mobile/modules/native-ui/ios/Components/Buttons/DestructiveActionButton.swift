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
                    .font(.appCardTitle)
                    .foregroundColor(AppTheme.accentPink)
                Spacer()
                Image(systemName: icon)
                    .font(.appBodyMedium)
                    .foregroundColor(AppTheme.accentPink)
            }
            .padding(16)
            .background(
                RoundedRectangle(cornerRadius: 12)
                    .fill(AppTheme.pinkSurface)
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

// MARK: - Preview

#Preview("Default") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        DestructiveActionButton(
            title: "Delete transaction",
            action: { print("delete_tapped") }
        )
        .padding(20)
    }
}

#Preview("Cancel & Reclaim") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        DestructiveActionButton(
            title: "Cancel & reclaim funds",
            icon: "xmark.circle.fill",
            action: { print("cancel_reclaim_tapped") }
        )
        .padding(20)
    }
}
