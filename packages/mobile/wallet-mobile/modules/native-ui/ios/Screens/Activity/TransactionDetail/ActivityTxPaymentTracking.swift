import SwiftUI

struct ActivityTxPaymentTracking: View {
    let steps: [ActivityTxStep]

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Payment tracking")
                .font(.system(size: 12, weight: .medium))
                .foregroundColor(AppTheme.secondaryText)

            VStack(spacing: 0) {
                ForEach(Array(steps.enumerated()), id: \.element.id) { index, step in
                    ActivityTxPaymentTrackingStep(
                        step: step,
                        isFirst: index == 0,
                        isLast: index == steps.count - 1
                    )
                }
            }
            .padding(.vertical, 16)
            .padding(.horizontal, 12)
            .background(
                RoundedRectangle(cornerRadius: 12)
                    .fill(Color.white.opacity(0.15))
            )
        }
    }
}

struct ActivityTxPaymentTrackingStep: View {
    let step: ActivityTxStep
    let isFirst: Bool
    let isLast: Bool

    var body: some View {
        HStack(spacing: 24) {
            connector
                .frame(width: 2)
                .padding(.vertical, 6)
            HStack {
                Text(step.label)
                    .font(.system(size: 12, weight: .medium))
                    .foregroundColor(labelColor)
                Spacer()
                if let trailing = step.trailing {
                    Text(trailing)
                        .font(.system(size: 12))
                        .foregroundColor(AppTheme.secondaryText)
                } else {
                    statusIcon
                }
            }
            .padding(.vertical, 10)
        }
        .frame(minHeight: 40)
    }

    @ViewBuilder
    private var connector: some View {
        switch step.status {
        case .done, .active:
            Capsule()
                .fill(LinearGradient(
                    colors: [AppTheme.purpleAccent, AppTheme.cyanAccent],
                    startPoint: .top,
                    endPoint: .bottom
                ))
        case .upcoming:
            DottedVerticalLine()
                .stroke(AppTheme.secondaryText.opacity(0.35),
                        style: StrokeStyle(lineWidth: 2, lineCap: .round, dash: [2, 3]))
        }
    }

    @ViewBuilder
    private var statusIcon: some View {
        switch step.status {
        case .done:
            Image(systemName: "checkmark")
                .font(.system(size: 11, weight: .semibold))
                .foregroundColor(AppTheme.accentGreen)
        case .active:
            StepSpinnerIcon()
                .frame(width: 12, height: 12)
        case .upcoming:
            Circle()
                .strokeBorder(AppTheme.secondaryText.opacity(0.5), lineWidth: 1.5)
                .frame(width: 11, height: 11)
        }
    }

    private var labelColor: Color {
        switch step.status {
        case .done, .active: return .white
        case .upcoming: return AppTheme.secondaryText
        }
    }
}

private struct StepSpinnerIcon: View {
    @State private var rotate = false

    var body: some View {
        Image(systemName: "arrow.trianglehead.2.clockwise.rotate.90")
            .font(.system(size: 11, weight: .medium))
            .foregroundColor(AppTheme.secondaryText)
            .rotationEffect(.degrees(rotate ? 360 : 0))
            .animation(.linear(duration: 1.4).repeatForever(autoreverses: false), value: rotate)
            .onAppear { rotate = true }
    }
}

private struct DottedVerticalLine: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        let x = rect.midX
        path.move(to: CGPoint(x: x, y: rect.minY))
        path.addLine(to: CGPoint(x: x, y: rect.maxY))
        return path
    }
}
