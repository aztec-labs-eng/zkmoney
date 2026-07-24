import SwiftUI

/// Button style with press animation: scale + opacity 0.7 with spring. Default scale suits
/// tap targets; persistent pills pass a subtler value.
struct ScaleButtonStyle: ButtonStyle {
    var scale: CGFloat = 0.9

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? scale : 1.0)
            .opacity(configuration.isPressed ? 0.7 : 1.0)
            .animation(.spring(response: 0.3, dampingFraction: 0.6), value: configuration.isPressed)
    }
}

/// Shared "Copied!" feedback for every copy button in the app.
///
/// Models the paylink detail sheet's Copy button (`ActivityTxPaylinkShareSection`,
/// the design reference): a tap runs the copy `action`, flips the button into its
/// "copied" state for `resetAfter` seconds, then reverts. The reset is cancelable,
/// so mashing the button keeps showing the confirmation instead of flickering.
///
/// The button's *appearance* stays owned by the call site — the `label` closure is
/// handed the live `copied` flag and renders whatever icon / text / fill that
/// screen's design uses (a gradient "Copy link" capsule, a bare copy glyph, …).
/// Centralising the state machine here is what keeps the feedback identical across
/// screens. For copy actions guarded behind a confirmation (e.g. the one-time
/// Ethereum address warning) drive the flag from the real copy event instead — see
/// `ReceiveEthAddressContentView` — because there a tap doesn't always copy.
struct CopyFeedbackButton<Label: View>: View {
    var action: () -> Void
    var resetAfter: Double = 2
    @ViewBuilder var label: (_ copied: Bool) -> Label

    @State private var copied = false
    @State private var resetWork: DispatchWorkItem?

    var body: some View {
        Button {
            action()
            withAnimation(.spring(response: 0.3, dampingFraction: 0.8)) {
                copied = true
            }
            resetWork?.cancel()
            let work = DispatchWorkItem {
                withAnimation(.spring(response: 0.3, dampingFraction: 0.8)) {
                    copied = false
                }
            }
            resetWork = work
            DispatchQueue.main.asyncAfter(deadline: .now() + resetAfter, execute: work)
        } label: {
            label(copied)
        }
        .buttonStyle(ScaleButtonStyle())
    }
}
