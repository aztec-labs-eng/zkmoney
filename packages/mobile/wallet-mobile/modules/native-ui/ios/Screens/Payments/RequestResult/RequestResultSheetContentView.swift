import SwiftUI

enum RequestResultVariant: String {
    case sent
    case declined
}

/// One-shot result confirmation for payment requests: "Money sent!" (success
/// Lottie) or "Request declined" (drawn X). Auto-fires `onFinished`.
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

/// Declined confirmation: PaylinkAnimationSheet chrome with a neutral
/// glass-circle X instead of a Lottie. Auto-dismisses after 1.8s; a tap
/// anywhere dismisses sooner.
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
                .onTapGesture { finishOnce() }

            VStack(spacing: 16) {
                TitleGradientText(
                    text: title,
                    font: .scaledSen(24, weight: .semibold, relativeTo: .title2)
                )
                .frame(height: 40)

                ZStack {
                    Circle()
                        .fill(AppTheme.divider)
                        .overlay(Circle().strokeBorder(Color.white.opacity(0.12), lineWidth: 1))
                        .frame(width: 96, height: 96)
                    // Two overlaid single-line shapes so both strokes draw
                    // simultaneously (a single two-subpath shape trims serially).
                    ZStack {
                        CrossLineShape(flipped: false)
                            .trim(from: 0, to: drawn ? 1 : 0)
                            .stroke(Color.white, style: StrokeStyle(lineWidth: 4, lineCap: .round))
                        CrossLineShape(flipped: true)
                            .trim(from: 0, to: drawn ? 1 : 0)
                            .stroke(Color.white, style: StrokeStyle(lineWidth: 4, lineCap: .round))
                    }
                    .frame(width: 34, height: 34)
                    .animation(.easeOut(duration: 0.4).delay(0.15), value: drawn)
                }
                .frame(width: 160, height: 164)
            }
            .padding(24)
            .frame(maxWidth: .infinity)
            .background(
                RoundedRectangle(cornerRadius: 24, style: .continuous)
                    .fill(AppTheme.sheetSurface)
            )
            .padding(.horizontal, 24)
            .padding(.bottom, 24)
            .colorScheme(.dark)
            .contentShape(Rectangle())
            .onTapGesture { finishOnce() }
        }
        .onAppear {
            drawn = true
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.8) { finishOnce() }
        }
    }
}

/// One diagonal of the X, corner-to-corner. `flipped` picks the other diagonal.
struct CrossLineShape: Shape {
    let flipped: Bool

    func path(in rect: CGRect) -> Path {
        var p = Path()
        if flipped {
            p.move(to: CGPoint(x: rect.maxX, y: rect.minY))
            p.addLine(to: CGPoint(x: rect.minX, y: rect.maxY))
        } else {
            p.move(to: CGPoint(x: rect.minX, y: rect.minY))
            p.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY))
        }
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
        RequestDeclinedSheet(title: "Request declined", onFinished: { print("done") })
    }
}
