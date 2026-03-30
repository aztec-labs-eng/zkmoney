import SwiftUI

struct ContactPaymentHistoryContentView: View {
    @ObservedObject var viewModel: ContactPaymentHistoryViewModel
    var onBack: (() -> Void)?
    var onSend: (() -> Void)?
    var onRequest: (() -> Void)?
    var onMoreTap: (() -> Void)?

    private let primaryGradient = LinearGradient(
        colors: [Color(hex: "#A000FF"), Color(hex: "#0099FF")],
        startPoint: .bottomLeading,
        endPoint: .topTrailing
    )

    var body: some View {
        VStack(spacing: 0) {
            // Top bar
            headerView
                .padding(.horizontal, 16)
                .padding(.top, 13)
                .padding(.bottom, 8)

            Spacer()

            // Empty state
            VStack(spacing: 24) {
                Image("chat-bubbles", bundle: NativeUIBundle.bundle)
                    .resizable()
                    .aspectRatio(contentMode: .fit)
                    .frame(width: 125, height: 125)

                TitleGradientText(
                    text: "No payments yet",
                    font: .system(size: 16, weight: .medium)
                )
            }

            Spacer()

            // Bottom buttons
            bottomButtonsView
                .padding(.horizontal, 24)
                .padding(.bottom, 24)
        }
        .background(
            ZStack {
                Color(hex: "#070707")
                Circle()
                    .fill(Color(hex: "#633AFF"))
                    .frame(width: 552, height: 552)
                    .blur(radius: 229)
                    .opacity(0.7)
                    .offset(x: -200, y: -280)
            }
            .ignoresSafeArea()
        )
        .opacity(viewModel.visible ? 1 : 0)
        .allowsHitTesting(viewModel.visible)
    }

    // MARK: - Header

    private var headerView: some View {
        HStack {
            Button(action: { onBack?() }) {
                Image(systemName: "chevron.left")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(.white)
            }
            .frame(width: 40, height: 40)
            .background(Color(hex: "#1A1A1A"))
            .clipShape(Circle())
            .overlay(Circle().stroke(Color.white.opacity(0.25), lineWidth: 1))

            Spacer()

            VStack(spacing: 2) {
                Text(viewModel.contactName)
                    .font(.system(size: 18, weight: .semibold))
                    .foregroundStyle(.white)

                Text(viewModel.contactTag)
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(Color(hex: "#E1E1E1"))
            }

            Spacer()

            Color.clear.frame(width: 40, height: 40)
        }
    }

    // MARK: - Bottom Buttons

    private var bottomButtonsView: some View {
        HStack(spacing: 12) {
            Button(action: { onRequest?() }) {
                HStack(spacing: 4) {
                    Image(systemName: "arrow.left")
                        .font(.system(size: 14, weight: .semibold))
                    Text("Request")
                        .font(.system(size: 18, weight: .semibold))
                }
                .foregroundStyle(.white)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 16)
                .background(Color(hex: "#1A1A1A"))
                .clipShape(Capsule())
                .overlay(Capsule().stroke(Color(hex: "#2A2A2A"), lineWidth: 1))
            }

            Button(action: { onSend?() }) {
                HStack(spacing: 4) {
                    Text("Send")
                        .font(.system(size: 18, weight: .semibold))
                    Image(systemName: "arrow.right")
                        .font(.system(size: 14, weight: .semibold))
                }
                .foregroundStyle(.white)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 16)
                .background(primaryGradient)
                .clipShape(Capsule())
            }
        }
    }
}
