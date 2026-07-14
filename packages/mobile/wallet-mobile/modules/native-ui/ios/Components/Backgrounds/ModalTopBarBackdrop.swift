import SwiftUI

/// Backdrop used behind sticky top bars in screens that live inside a
/// `ModalContainerView` (e.g. NewPayment, ManualTransfer, ConnectWallet,
/// WalletDetail, ClaimPaylink). It re-paints the modal's dark base and its
/// upper-left purple radial blob, then fades to clear at the bottom so
/// scrolling content slides under the nav bar and gradually disappears.
///
/// The modal's gradient is centered at `UnitPoint(0.19, 0)` — y=0 means the
/// center sits at the top edge regardless of which view it's evaluated
/// against, so no GeometryReader-based scaling is needed (unlike the
/// AuroraTopBarBackdrop, where the violet/indigo/cyan centers are at
/// non-zero unit y values that would compress inside a small backdrop).
///
/// Apply with:
/// ```
/// .background(alignment: .top) {
///     ModalTopBarBackdrop(maskFadeStart: 0.5)
///         .ignoresSafeArea(edges: .top)
///         .allowsHitTesting(false)
/// }
/// ```
struct ModalTopBarBackdrop: View {
    var maskFadeStart: Double = 0.5

    var body: some View {
        ZStack {
            Color(hex: "#0B0B0B")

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
        }
        .mask(
            LinearGradient(
                stops: [
                    .init(color: .black, location: 0),
                    .init(color: .black, location: maskFadeStart),
                    .init(color: .clear, location: 1.0),
                ],
                startPoint: .top,
                endPoint: .bottom
            )
        )
    }
}
