import SwiftUI

struct ModalContainerView<Content: View>: View {
    @Binding var isVisible: Bool
    @ViewBuilder var content: (_ animateOut: @escaping () -> Void) -> Content

    @State private var backgroundOpacity: Double = 0
    @State private var contentOffset: CGFloat = UIScreen.main.bounds.width

    var body: some View {
        ZStack {
            // Dark background
            Color(hex: "#0B0B0B")
                .opacity(backgroundOpacity)
                .ignoresSafeArea()
                .allowsHitTesting(false)

            // Purple gradient blob
            RadialGradient(
                gradient: Gradient(stops: [
                    .init(color: Color(hex: "#633AFF").opacity(0.7), location: 0),
                    .init(color: Color(hex: "#633AFF").opacity(0.5), location: 0.25),
                    .init(color: Color(hex: "#633AFF").opacity(0.2), location: 0.5),
                    .init(color: Color.clear, location: 1),
                ]),
                center: UnitPoint(x: 0.19, y: 0),
                startRadius: 0,
                endRadius: 620
            )
            .opacity(backgroundOpacity)
            .ignoresSafeArea()
            .allowsHitTesting(false)

            content(animateOut)
                .offset(x: contentOffset)
        }
        .allowsHitTesting(backgroundOpacity > 0)
        .onAppear {
            // Tab-root use: when this view is mounted with `isVisible` already
            // true (e.g. the Payments tab renders NewPayment as its root),
            // `.onChange` won't fire because there's no change. Drive the
            // initial state directly so the content actually animates in.
            if isVisible && backgroundOpacity == 0 {
                animateIn()
            }
        }
        .onChange(of: isVisible) { newValue in
            if newValue {
                animateIn()
            } else if backgroundOpacity > 0 {
                animateOut()
            }
        }
    }

    private func animateIn() {
        withAnimation(.easeOut(duration: 0.25)) {
            backgroundOpacity = 1
        }
        withAnimation(.spring(response: 0.4, dampingFraction: 0.92)) {
            contentOffset = 0
        }
    }

    private func animateOut() {
        withAnimation(.easeIn(duration: 0.2)) {
            backgroundOpacity = 0
        }
        withAnimation(.spring(response: 0.35, dampingFraction: 0.95)) {
            contentOffset = UIScreen.main.bounds.width
        }
    }
}

// MARK: - Preview

#Preview("Visible") {
    ModalContainerView(isVisible: .constant(true)) { animateOut in
        VStack(spacing: 20) {
            Text("Modal contents")
                .font(.appTitleMedium)
                .foregroundColor(.white)
            Button(action: {
                print("dismiss_tapped")
                animateOut()
            }) {
                Text("Close")
                    .font(.appCardTitle)
                    .foregroundColor(.white)
                    .padding(.horizontal, 24)
                    .padding(.vertical, 12)
                    .background(Capsule().fill(Color.white.opacity(0.1)))
            }
        }
        .padding(40)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}
