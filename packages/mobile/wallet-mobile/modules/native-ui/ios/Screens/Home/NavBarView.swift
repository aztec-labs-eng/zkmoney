import SwiftUI

struct NavBarView: View {
    let onSearchTap: () -> Void
    let onScanTap: () -> Void
    let onNotificationTap: () -> Void
    var onProfileTap: (() -> Void)?
    var onMessagesTap: (() -> Void)?
    var unreadMessageCount: Int = 0

    var body: some View {
        HStack(spacing: 8) {
            // Avatar — 40x40
            Button(action: { onProfileTap?() }) {
                Image(systemName: "person.fill")
                    .font(.system(size: 18, weight: .medium))
                    .foregroundColor(.white)
                    .frame(width: 40, height: 40)
                    .modifier(LiquidGlassCircleModifier(
                        fallbackColor: Color.white.opacity(0.1)
                    ))
            }
            .buttonStyle(ScaleButtonStyle())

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

            // Messages button (with unread badge)
            Button(action: { onMessagesTap?() }) {
                Image(systemName: "message.fill")
                    .font(.system(size: 17, weight: .semibold))
                    .foregroundStyle(AppTheme.iconGradient)
            }
            .frame(width: 40, height: 40)
            .modifier(LiquidGlassCircleModifier(
                fallbackColor: Color.white.opacity(0.03),
                shadowColor: .black.opacity(0.1),
                shadowRadius: 5.5
            ))
            .overlay(alignment: .topTrailing) {
                if unreadMessageCount > 0 {
                    Text(unreadMessageCount > 9 ? "9+" : "\(unreadMessageCount)")
                        .font(.system(size: 10, weight: .bold))
                        .foregroundStyle(.white)
                        .padding(.horizontal, 5)
                        .padding(.vertical, 2)
                        .background(Color(hex: "#FF3B30"))
                        .clipShape(Capsule())
                        .offset(x: 4, y: -4)
                }
            }

            // Bell button (dev reset)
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
