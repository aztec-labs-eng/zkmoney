import SwiftUI
import AVFoundation
import UIKit

struct QRScannerView: View {
    var onClose: () -> Void = {}
    var onScanResult: (String) -> Void = { _ in }

    @StateObject private var viewModel = QRScannerViewModel()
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

            if viewModel.state == .live || viewModel.state == .scanned {
                CameraPreview(session: viewModel.session)
                    .ignoresSafeArea()

                Color.black.opacity(viewModel.state == .scanned ? 0.7 : 0.35)
                    .ignoresSafeArea()

                if viewModel.state == .live {
                    scanFrame
                        .frame(width: frameSize, height: frameSize)
                } else {
                    scannedFrame
                        .frame(width: frameSize, height: frameSize)
                }
            } else if viewModel.state == .denied {
                deniedState
                    .padding(.horizontal, 32)
            } else if viewModel.state == .restricted {
                restrictedState
                    .padding(.horizontal, 32)
            }

            topNav
        }
        .colorScheme(.dark)
        .onAppear {
            startScanAnimation()
            viewModel.onScanResult = { payload in
                onScanResult(payload)
            }
            viewModel.start()
        }
        .onDisappear {
            viewModel.stop()
            flashOn = false
        }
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

    private var scannedFrame: some View {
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

            VStack(spacing: 16) {
                Image(systemName: "checkmark.circle.fill")
                    .font(.system(size: 72, weight: .semibold))
                    .foregroundStyle(bracketGradient)
                    .accessibilityIdentifier("qr-scanner-success-check")

                Text("Scanned")
                    .font(.system(size: 17, weight: .semibold))
                    .foregroundColor(.white)
            }
            .transition(.opacity)
        }
        .animation(.easeOut(duration: 0.2), value: viewModel.state)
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

                if viewModel.state == .live && viewModel.torchAvailable {
                    FlashToggleButton(isOn: flashOn, action: {
                        flashOn.toggle()
                        viewModel.setTorch(on: flashOn)
                    })
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 60)

            Spacer()
        }
    }

    private var deniedState: some View {
        VStack(spacing: 24) {
            Image(systemName: "video.slash.fill")
                .font(.system(size: 36, weight: .semibold))
                .foregroundColor(.white.opacity(0.8))

            VStack(spacing: 8) {
                Text("Camera access is off")
                    .font(.system(size: 22, weight: .semibold))
                    .foregroundColor(.white)
                    .multilineTextAlignment(.center)
                Text("Turn it on in Settings to scan QR codes.")
                    .font(.system(size: 15))
                    .foregroundColor(Color.white.opacity(0.6))
                    .multilineTextAlignment(.center)
            }

            Button(action: openSettings) {
                Text("Open Settings")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundColor(.white)
                    .padding(.horizontal, 28)
                    .padding(.vertical, 14)
                    .background(
                        Capsule().fill(
                            LinearGradient(
                                colors: [Color(hex: "#A000FF"), Color(hex: "#0099FF")],
                                startPoint: .leading,
                                endPoint: .trailing
                            )
                        )
                    )
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("qr-scanner-open-settings")
        }
    }

    private var restrictedState: some View {
        VStack(spacing: 16) {
            Image(systemName: "video.slash.fill")
                .font(.system(size: 36, weight: .semibold))
                .foregroundColor(.white.opacity(0.8))

            Text("Camera is unavailable on this device.")
                .font(.system(size: 17, weight: .medium))
                .foregroundColor(.white)
                .multilineTextAlignment(.center)
        }
    }

    private func startScanAnimation() {
        scanProgress = 0
        withAnimation(.easeInOut(duration: 1.8).repeatForever(autoreverses: true)) {
            scanProgress = 1
        }
    }

    private func openSettings() {
        guard let url = URL(string: UIApplication.openSettingsURLString) else { return }
        UIApplication.shared.open(url)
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

// MARK: - Permission + capture state

enum QRScannerState {
    case preparing
    case live
    case scanned
    case denied
    case restricted
}

final class QRScannerViewModel: NSObject, ObservableObject, AVCaptureMetadataOutputObjectsDelegate {
    @Published var state: QRScannerState = .preparing
    @Published var torchAvailable: Bool = false

    let session = AVCaptureSession()
    private let sessionQueue = DispatchQueue(label: "xyz.obsidion.qr-scanner.session")
    private var hasScanned = false
    private weak var videoDevice: AVCaptureDevice?
    var onScanResult: ((String) -> Void)?

    func start() {
        hasScanned = false
        let status = AVCaptureDevice.authorizationStatus(for: .video)
        switch status {
        case .authorized:
            configureAndStartSession()
        case .notDetermined:
            AVCaptureDevice.requestAccess(for: .video) { [weak self] granted in
                DispatchQueue.main.async {
                    if granted {
                        self?.configureAndStartSession()
                    } else {
                        self?.state = .denied
                    }
                }
            }
        case .denied:
            DispatchQueue.main.async { self.state = .denied }
        case .restricted:
            DispatchQueue.main.async { self.state = .restricted }
        @unknown default:
            DispatchQueue.main.async { self.state = .denied }
        }
    }

    func stop() {
        setTorch(on: false)
        sessionQueue.async { [weak self] in
            guard let self = self else { return }
            if self.session.isRunning {
                self.session.stopRunning()
            }
        }
    }

    func setTorch(on: Bool) {
        guard let device = videoDevice, device.hasTorch else { return }
        do {
            try device.lockForConfiguration()
            device.torchMode = on ? .on : .off
            device.unlockForConfiguration()
        } catch {
            print("[QRScanner] Failed to toggle torch: \(error)")
        }
    }

    private func configureAndStartSession() {
        sessionQueue.async { [weak self] in
            guard let self = self else { return }

            if self.session.inputs.isEmpty {
                self.session.beginConfiguration()

                guard let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back),
                      let input = try? AVCaptureDeviceInput(device: device),
                      self.session.canAddInput(input) else {
                    self.session.commitConfiguration()
                    DispatchQueue.main.async { self.state = .denied }
                    return
                }
                self.session.addInput(input)
                self.videoDevice = device

                let output = AVCaptureMetadataOutput()
                guard self.session.canAddOutput(output) else {
                    self.session.commitConfiguration()
                    DispatchQueue.main.async { self.state = .denied }
                    return
                }
                self.session.addOutput(output)
                output.setMetadataObjectsDelegate(self, queue: .main)
                output.metadataObjectTypes = [.qr]

                self.session.commitConfiguration()
            }

            if !self.session.isRunning {
                self.session.startRunning()
            }

            DispatchQueue.main.async {
                self.state = .live
                self.torchAvailable = self.videoDevice?.hasTorch ?? false
            }
        }
    }

    func metadataOutput(
        _ output: AVCaptureMetadataOutput,
        didOutput metadataObjects: [AVMetadataObject],
        from connection: AVCaptureConnection
    ) {
        guard !hasScanned else { return }
        guard let object = metadataObjects.first as? AVMetadataMachineReadableCodeObject,
              object.type == .qr,
              let payload = object.stringValue,
              !payload.isEmpty else { return }

        hasScanned = true
        state = .scanned
        UINotificationFeedbackGenerator().notificationOccurred(.success)

        sessionQueue.async { [weak self] in
            guard let self = self else { return }
            if self.session.isRunning {
                self.session.stopRunning()
            }
        }

        DispatchQueue.main.asyncAfter(deadline: .now() + 0.7) { [weak self] in
            self?.onScanResult?(payload)
        }
    }
}

// MARK: - SwiftUI <-> AVCaptureVideoPreviewLayer

private struct CameraPreview: UIViewRepresentable {
    let session: AVCaptureSession

    func makeUIView(context: Context) -> CameraPreviewUIView {
        let view = CameraPreviewUIView()
        view.videoPreviewLayer.session = session
        view.videoPreviewLayer.videoGravity = .resizeAspectFill
        return view
    }

    func updateUIView(_ uiView: CameraPreviewUIView, context: Context) {}
}

private final class CameraPreviewUIView: UIView {
    override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
    var videoPreviewLayer: AVCaptureVideoPreviewLayer { layer as! AVCaptureVideoPreviewLayer }
}
