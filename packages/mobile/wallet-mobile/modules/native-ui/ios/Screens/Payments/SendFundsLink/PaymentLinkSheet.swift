import SwiftUI

/// Bottom-sheet-style intro for the Payment Link flow. Hosted as the
/// `step == "intro"` case inside `SendFundsLinkContentView`'s step switch
/// (rendered above the existing `ModalContainerView`, not as a system sheet).
/// Two rows: "Send payment" (active) and "Request payment" (disabled).
struct PaymentLinkSheet: View {
    var onSendPayment: () -> Void = {}

    var body: some View {
        VStack(spacing: 0) {
            Spacer(minLength: 0)

            VStack(spacing: 24) {
                titleBlock

                VStack(spacing: 8) {
                    sendOption
                    requestOption
                }
            }
            .padding(.horizontal, 24)
            .padding(.top, 32)
            .padding(.bottom, 48)
            .background(
                Color(hex: "#181818")
                    .clipShape(RoundedCornersShape(radius: 24, corners: [.topLeft, .topRight]))
                    .ignoresSafeArea(edges: .bottom)
            )
        }
        .colorScheme(.dark)
        .accessibilityIdentifier("paylink-intro-sheet")
    }

    private var titleBlock: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("Payment link")
                .font(.system(size: 32, weight: .semibold))
                .tracking(0.3)
                .foregroundStyle(AppTheme.titleTextGradient)
                .frame(maxWidth: .infinity, alignment: .leading)

            Text("Generate a link to send or request a specific amount to share with anyone")
                .font(.system(size: 14))
                .foregroundColor(Color(hex: "#BFC2D7"))
                .padding(.vertical, 4)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private var sendOption: some View {
        Button(action: onSendPayment) {
            PaymentCard {
                ListRow(
                    title: "Send payment",
                    subtitle: "Create a link to send funds to anyone",
                    leading: {
                        MethodIcon {
                            Image(systemName: "arrow.up.right")
                                .font(.system(size: 16, weight: .semibold))
                                .foregroundColor(.white)
                        }
                    },
                    trailing: { ChevronRight() }
                )
            }
        }
        .buttonStyle(ScaleButtonStyle())
        .accessibilityIdentifier("paylink-intro-send")
    }

    private var requestOption: some View {
        PaymentCard {
            ListRow(
                title: "Request payment",
                subtitle: "Create a link to request funds to anyone",
                disabled: true,
                leading: { DimMethodIcon(systemName: "arrow.down.left", size: 18) },
                trailing: { ComingSoonPill() }
            )
        }
        .accessibilityIdentifier("paylink-intro-request-disabled")
    }
}
