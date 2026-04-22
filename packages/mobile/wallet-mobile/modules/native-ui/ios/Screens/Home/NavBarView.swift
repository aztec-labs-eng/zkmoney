import SwiftUI

struct NavBarView: View {
    let onSearchTap: () -> Void
    let onScanTap: () -> Void
    let onNotificationTap: () -> Void

    var body: some View {
        HStack(spacing: 8) {
            // Search bar — tap fires callback
            HStack(spacing: 8) {
                SearchIconShape()
                    .fill(AppTheme.iconGradient)
                    .frame(width: 17, height: 17)

                Text("Search")
                    .font(.system(size: 14, weight: .medium))
                    .foregroundColor(AppTheme.secondaryText)
                Spacer()
            }
            .padding(.horizontal, 24)
            .frame(height: 40)
            .modifier(LiquidGlassCapsuleModifier(
                fallbackColor: AppTheme.searchBarBackground,
                shadowColor: .black.opacity(0.1),
                shadowRadius: 5.5
            ))
            .contentShape(Capsule())
            .onTapGesture {
                onSearchTap()
            }

            // Scan button
            Button(action: onScanTap) {
                ScanIconShape()
                    .fill(AppTheme.iconGradient)
                    .frame(width: 18, height: 18)
            }
            .frame(width: 40, height: 40)
            .modifier(LiquidGlassCircleModifier(
                fallbackColor: Color.white.opacity(0.03),
                shadowColor: .black.opacity(0.1),
                shadowRadius: 5.5
            ))

            // Bell button
            Button(action: onNotificationTap) {
                BellIconShape()
                    .fill(AppTheme.iconGradient)
                    .frame(width: 18, height: 21)
            }
            .frame(width: 40, height: 40)
            .modifier(LiquidGlassCircleModifier(
                fallbackColor: Color.white.opacity(0.03),
                shadowColor: .black.opacity(0.1),
                shadowRadius: 5.5
            ))
        }
        .padding(.vertical, 12)
    }
}
