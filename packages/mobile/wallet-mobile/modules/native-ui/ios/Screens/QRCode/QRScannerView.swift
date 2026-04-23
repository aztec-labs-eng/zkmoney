import SwiftUI

struct QRScannerView: View {
    var onClose: () -> Void = {}
    var onFlashToggle: (Bool) -> Void = { _ in }

    @State private var flashOn: Bool = false
    @State private var scanProgress: CGFloat = 0

    private let frameSize: CGFloat = 277
    private let bracketArmLength: CGFloat = 48
    private let bracketLineWidth: CGFloat = 4
    private let bracketCornerRadius: CGFloat = 8

    private var bracketGradient: LinearGradient {
        LinearGradient(
            colors: [Color(hex: "#A000FF"), Color(hex: "#0099FF")],
            startPoint: .leading,
            endPoint: .trailing
        )
    }

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()

            scanFrame
                .frame(width: frameSize, height: frameSize)

            topNav
        }
        .colorScheme(.dark)
        .onAppear { startScanAnimation() }
    }

    private var scanFrame: some View {
        ZStack {
            ForEach(ScanCorner.allCases, id: \.self) { corner in
                ScanCornerShape(
                    corner: corner,
                    armLength: bracketArmLength,
                    cornerRadius: bracketCornerRadius
                )
                .stroke(bracketGradient, style: StrokeStyle(lineWidth: bracketLineWidth, lineCap: .round, lineJoin: .round))
                .frame(width: bracketArmLength, height: bracketArmLength)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: corner.alignment)
            }

            ScanLine()
                .frame(width: 32, height: frameSize)
                .offset(x: -frameSize / 2 + frameSize * scanProgress)
                .mask(
                    Rectangle()
                        .frame(width: frameSize, height: frameSize)
                )
        }
    }

    private var topNav: some View {
        VStack {
            HStack {
                GlassCircleButton(action: onClose, accessibilityLabel: "Close") {
                    Image(systemName: "xmark")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundColor(.white)
                }
                .accessibilityIdentifier("qr-scanner-close")

                Spacer()

                FlashToggleButton(isOn: flashOn, action: {
                    flashOn.toggle()
                    onFlashToggle(flashOn)
                })
            }
            .padding(.horizontal, 16)
            .padding(.top, 60)

            Spacer()
        }
    }

    private func startScanAnimation() {
        scanProgress = 0
        withAnimation(.easeInOut(duration: 1.8).repeatForever(autoreverses: true)) {
            scanProgress = 1
        }
    }
}

private enum ScanCorner: CaseIterable {
    case topLeft, topRight, bottomRight, bottomLeft

    var alignment: Alignment {
        switch self {
        case .topLeft: return .topLeading
        case .topRight: return .topTrailing
        case .bottomRight: return .bottomTrailing
        case .bottomLeft: return .bottomLeading
        }
    }
}

private struct ScanCornerShape: Shape {
    let corner: ScanCorner
    let armLength: CGFloat
    let cornerRadius: CGFloat

    func path(in rect: CGRect) -> Path {
        var path = Path()
        let r = cornerRadius

        switch corner {
        case .topLeft:
            path.move(to: CGPoint(x: rect.minX, y: rect.minY + armLength))
            path.addLine(to: CGPoint(x: rect.minX, y: rect.minY + r))
            path.addArc(
                center: CGPoint(x: rect.minX + r, y: rect.minY + r),
                radius: r, startAngle: .degrees(180), endAngle: .degrees(270), clockwise: false
            )
            path.addLine(to: CGPoint(x: rect.minX + armLength, y: rect.minY))

        case .topRight:
            path.move(to: CGPoint(x: rect.maxX - armLength, y: rect.minY))
            path.addLine(to: CGPoint(x: rect.maxX - r, y: rect.minY))
            path.addArc(
                center: CGPoint(x: rect.maxX - r, y: rect.minY + r),
                radius: r, startAngle: .degrees(270), endAngle: .degrees(0), clockwise: false
            )
            path.addLine(to: CGPoint(x: rect.maxX, y: rect.minY + armLength))

        case .bottomRight:
            path.move(to: CGPoint(x: rect.maxX, y: rect.maxY - armLength))
            path.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY - r))
            path.addArc(
                center: CGPoint(x: rect.maxX - r, y: rect.maxY - r),
                radius: r, startAngle: .degrees(0), endAngle: .degrees(90), clockwise: false
            )
            path.addLine(to: CGPoint(x: rect.maxX - armLength, y: rect.maxY))

        case .bottomLeft:
            path.move(to: CGPoint(x: rect.minX + armLength, y: rect.maxY))
            path.addLine(to: CGPoint(x: rect.minX + r, y: rect.maxY))
            path.addArc(
                center: CGPoint(x: rect.minX + r, y: rect.maxY - r),
                radius: r, startAngle: .degrees(90), endAngle: .degrees(180), clockwise: false
            )
            path.addLine(to: CGPoint(x: rect.minX, y: rect.maxY - armLength))
        }

        return path
    }
}

private struct ScanLine: View {
    var body: some View {
        LinearGradient(
            stops: [
                .init(color: Color.clear, location: 0.0),
                .init(color: Color(hex: "#9907FF").opacity(0.2), location: 0.3),
                .init(color: Color(hex: "#9907FF").opacity(0.9), location: 0.5),
                .init(color: Color(hex: "#9907FF").opacity(0.2), location: 0.7),
                .init(color: Color.clear, location: 1.0),
            ],
            startPoint: .leading,
            endPoint: .trailing
        )
    }
}

private struct FlashToggleButton: View {
    let isOn: Bool
    let action: () -> Void

    private let brandGradient = LinearGradient(
        colors: [Color(hex: "#A000FF"), Color(hex: "#0099FF")],
        startPoint: .leading,
        endPoint: .trailing
    )

    var body: some View {
        Button(action: action) {
            Image(systemName: isOn ? "bolt.fill" : "bolt.slash.fill")
                .font(.system(size: 16, weight: .semibold))
                .foregroundColor(.white)
                .frame(width: 40, height: 40)
                .background(background)
                .overlay(Circle().strokeBorder(Color.white.opacity(isOn ? 0.0 : 0.1), lineWidth: 1))
                .shadow(color: .black.opacity(0.1), radius: 5.5, x: 0, y: 0)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(isOn ? "Flashlight on" : "Flashlight off")
        .accessibilityIdentifier("qr-scanner-flash")
    }

    @ViewBuilder
    private var background: some View {
        if isOn {
            Circle().fill(brandGradient)
        } else {
            Circle().fill(
                LinearGradient(
                    colors: [
                        Color(hex: "#A000FF").opacity(0.15),
                        Color(hex: "#0099FF").opacity(0.15),
                    ],
                    startPoint: .leading,
                    endPoint: .trailing
                )
            )
        }
    }
}
