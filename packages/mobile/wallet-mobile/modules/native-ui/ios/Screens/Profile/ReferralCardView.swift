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
                        .font(.system(size: 20, weight: .medium))
                        .foregroundColor(.white)
                    Text("Earn \(perInviteLabel) for each friend you invite.")
                        .font(.system(size: 15, weight: .regular))
                        .foregroundColor(.white)
                }
                Spacer()
                Image(systemName: "arrow.up.right.square")
                    .font(.system(size: 16, weight: .medium))
                    .foregroundColor(.white)
            }
            .padding(.horizontal, 18)
            .padding(.vertical, 26)
            .background(
                // Figma gradient `linear-gradient(85deg, #A000FF → #0099FF)` with
                // deepened edges — darker purple on the left and darker blue on
                // the right so the card reads as richer and less washed-out in
                // the middle. The bright Figma hues still anchor the ~15–85%
                // band so the overall tone matches the design.
                LinearGradient(
                    stops: [
                        .init(color: Color(hex: "#5A00B5"), location: 0),
                        .init(color: Color(hex: "#A000FF"), location: 0.18),
                        .init(color: Color(hex: "#0099FF"), location: 0.82),
                        .init(color: Color(hex: "#004E99"), location: 1.0),
                    ],
                    startPoint: .leading,
                    endPoint: .trailing
                )
            )
            .clipShape(RoundedRectangle(cornerRadius: 12))
        }
        .buttonStyle(ScaleButtonStyle())
        .accessibilityLabel("Referral rewards. Earn up to \(amountLabel). \(perInviteLabel) per invite.")
    }
}
