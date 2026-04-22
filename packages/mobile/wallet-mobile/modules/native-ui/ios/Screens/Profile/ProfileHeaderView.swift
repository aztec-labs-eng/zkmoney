import SwiftUI

struct ProfileHeaderView: View {
    /// `nil` indicates the user has not yet claimed a tag.
    let tag: String?
    var onShowTagQR: (() -> Void)?

    var body: some View {
        HStack(spacing: 16) {
            Circle()
                .strokeBorder(Color.white, lineWidth: 2)
                .background(
                    Circle().fill(LinearGradient(
                        colors: [Color(hex: "#7B3FFF"), Color(hex: "#0099FF")],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    ))
                )
                .frame(width: 100, height: 100)
                .overlay(
                    Image(systemName: "person.fill")
                        .font(.system(size: 42, weight: .medium))
                        .foregroundColor(.white.opacity(0.9))
                )
                .clipShape(Circle())
                .accessibilityLabel("Profile avatar")

            VStack(alignment: .leading, spacing: 8) {
                if let tag = tag, !tag.isEmpty {
                    HStack(spacing: 4) {
                        Text("Private Money")
                            .font(.system(size: 26, weight: .semibold))
                            .foregroundColor(.white)
                        Image(systemName: "checkmark.seal.fill")
                            .font(.system(size: 20))
                            .foregroundColor(Color(hex: "#EED04E"))
                    }

                    HStack(spacing: 4) {
                        Text("@\(tag)")
                            .font(.system(size: 16, weight: .medium))
                            .foregroundColor(.white)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 4)
                            .background(Color.white.opacity(0.1))
                            .clipShape(RoundedRectangle(cornerRadius: 4))
                        Button(action: { onShowTagQR?() }) {
                            Image(systemName: "qrcode")
                                .font(.system(size: 16, weight: .medium))
                                .foregroundColor(.white)
                                .padding(6)
                                .background(Color.white.opacity(0.1))
                                .clipShape(RoundedRectangle(cornerRadius: 5))
                        }
                        .buttonStyle(ScaleButtonStyle())
                        .accessibilityLabel("Show payment QR")
                    }
                } else {
                    Button(action: { onShowTagQR?() }) {
                        Text("Claim your @tag")
                            .font(.system(size: 16, weight: .semibold))
                            .foregroundColor(.white)
                            .padding(.horizontal, 16)
                            .padding(.vertical, 8)
                            .background(AppTheme.purpleCyanGradient)
                            .clipShape(Capsule())
                    }
                    .buttonStyle(ScaleButtonStyle())
                    .accessibilityLabel("You don't have a tag yet. Double tap to claim one.")
                }
            }
            Spacer()
        }
    }
}
