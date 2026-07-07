import SwiftUI

enum RequestResultVariant: String {
    case sent
    case declined
}

/// One-shot result celebration for payment requests: "Money sent!" (success
/// Lottie) or "Request declined!" (drawn X tile). Auto-fires `onFinished`.
struct RequestResultCard: View {
    let title: String
    let variant: RequestResultVariant
    var onFinished: () -> Void

    var body: some View {
        switch variant {
        case .sent:
            PaylinkLinkReadySheet(title: title, onFinished: onFinished)
        case .declined:
            RequestDeclinedSheet(title: title, onFinished: onFinished)
        }
    }
}

/// Declined celebration (Figma 8296-9632): PaylinkAnimationSheet chrome with a
/// gradient-circle X tile instead of a Lottie. Auto-dismisses after 2.8s.
struct RequestDeclinedSheet: View {
    let title: String
    var onFinished: () -> Void

    @State private var drawn = false
    @State private var didFinish = false

    private func finishOnce() {
        guard !didFinish else { return }
        didFinish = true
        onFinished()
    }

    var body: some View {
        ZStack(alignment: .bottom) {
            Color(hex: "#030303")
                .opacity(0.75)
                .ignoresSafeArea()

            VStack(spacing: 16) {
                TitleGradientText(
                    text: title,
                    font: .scaledSen(24, weight: .semibold, relativeTo: .title2)
                )
                .frame(height: 40)

                ZStack {
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .fill(Color.white.opacity(0.1))
                    Circle()
                        .fill(AppTheme.purpleCyanGradient)
                        .frame(width: 96, height: 96)
                    DeclineCrossShape()
                        .trim(from: 0, to: drawn ? 1 : 0)
                        .stroke(Color.white, style: StrokeStyle(lineWidth: 4, lineCap: .round))
                        .frame(width: 34, height: 34)
                        .animation(.easeOut(duration: 0.4).delay(0.15), value: drawn)
                }
                .frame(width: 160, height: 164)
                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
            .padding(24)
            .frame(maxWidth: .infinity)
            .overlay(alignment: .top) {
                SheetDragHandle(opacity: 0.3)
                    .padding(.top, 8)
            }
            .background(
                RoundedRectangle(cornerRadius: 24, style: .continuous)
                    .fill(AppTheme.sheetSurface)
            )
            .padding(.horizontal, 24)
            .padding(.bottom, 24)
            .colorScheme(.dark)
            .transition(.move(edge: .bottom))
        }
        .onAppear {
            drawn = true
            DispatchQueue.main.asyncAfter(deadline: .now() + 2.8) { finishOnce() }
        }
    }
}

/// The X — two crossing strokes, drawn corner-to-corner.
struct DeclineCrossShape: Shape {
    func path(in rect: CGRect) -> Path {
        var p = Path()
        p.move(to: CGPoint(x: rect.minX, y: rect.minY))
        p.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY))
        p.move(to: CGPoint(x: rect.maxX, y: rect.minY))
        p.addLine(to: CGPoint(x: rect.minX, y: rect.maxY))
        return p
    }
}

struct RequestResultSheetContentView: View {
    @ObservedObject var viewModel: RequestResultSheetViewModel
    var onFinished: () -> Void

    var body: some View {
        Group {
            if viewModel.visible {
                RequestResultCard(
                    title: viewModel.title,
                    variant: RequestResultVariant(rawValue: viewModel.variant) ?? .sent,
                    onFinished: onFinished
                )
            }
        }
        .animation(.easeInOut(duration: 0.25), value: viewModel.visible)
    }
}

#Preview("Declined") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        RequestDeclinedSheet(title: "Request declined!", onFinished: { print("done") })
    }
}
