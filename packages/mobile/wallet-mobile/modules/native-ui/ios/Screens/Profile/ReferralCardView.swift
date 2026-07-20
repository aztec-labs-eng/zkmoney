import SwiftUI

struct ReferralCardView: View {
    let amountLabel: String
    let perInviteLabel: String
    var onTap: (() -> Void)?

    var body: some View {
        Button(action: { onTap?() }) {
            HStack(alignment: .top, spacing: 12) {
                VStack(alignment: .leading, spacing: 10) {
                    Text("Earn up to \(amountLabel)")
                        .font(.scaledSen(20, weight: .medium, relativeTo: .title3))
                        .tracking(-0.9)
                        .lineSpacing(2)
                        .foregroundColor(.white)
                    Text("Earn \(perInviteLabel) for each friend you invite.")
                        .font(.scaledSen(15, weight: .regular, relativeTo: .body))
                        .tracking(-0.1)
                        .lineSpacing(7)
                        .foregroundColor(.white)
                }
                Spacer(minLength: 12)
                ShareBoxLineIconShape()
                    .fill(Color.white)
                    .frame(width: 16, height: 16)
            }
            .padding(.horizontal, 18)
            .padding(.vertical, 26)
            .background(
                // Figma: `linear-gradient(85.22deg, #A000FF → #0099FF)`.
                // The ~5° tilt from horizontal is imperceptible at card scale,
                // so we use plain leading→trailing.
                LinearGradient(
                    colors: [Color(hex: "#A000FF"), Color(hex: "#0099FF")],
                    startPoint: .leading,
                    endPoint: .trailing
                )
            )
            .clipShape(RoundedRectangle(cornerRadius: 12))
            // Figma drop shadow `0 0 20 -10 rgba(0,0,0,0.3)`. SwiftUI has no
            // spread parameter; halving the blur (20→10) gets us close.
            .shadow(color: .black.opacity(0.3), radius: 10, x: 0, y: 0)
        }
        .buttonStyle(ScaleButtonStyle())
        .accessibilityLabel("Referral rewards. Earn up to \(amountLabel). \(perInviteLabel) per invite.")
    }
}

// MARK: - Preview

#Preview("Default") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        ReferralCardView(
            amountLabel: "$120",
            perInviteLabel: "$10",
            onTap: { print("referral_tap") }
        )
        .padding(20)
    }
}
