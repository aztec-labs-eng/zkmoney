import SwiftUI
import AVFoundation
import UIKit

/// `true` when the view tree is being rendered by Xcode Previews. We use this
/// to stub the camera — `AVCaptureSession` can't actually run inside the
/// preview process, and without a stub the scanner view ends up stuck on
/// `.denied`, which makes the rest of the UI impossible to iterate on.
private var isRunningInPreview: Bool {
    ProcessInfo.processInfo.environment["XCODE_RUNNING_FOR_PREVIEWS"] == "1"
}

struct QRScannerView: View {
    var onClose: () -> Void = {}
    var onScanResult: (String) -> Void = { _ in }
    /// Preview-only override. When set, the view skips `viewModel.start()`
    /// and parks the viewModel in the given state so a designer can iterate
    /// on every permission / capture screen without a real AVCaptureSession.
    var previewState: QRScannerState? = nil

    @StateObject private var viewModel = QRScannerViewModel()
    @State private var flashOn: Bool = false

    private let frameSize: CGFloat = 277
    private let bracketArmLength: CGFloat = 48
    private let bracketLineWidth: CGFloat = 4
    private let bracketCornerRadius: CGFloat = 8

    private var bracketGradient: LinearGradient {
        AppTheme.purpleCyanGradient
    }

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()

            if viewModel.state == .live || viewModel.state == .scanned {
                cameraLayer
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
            viewModel.onScanResult = { payload in
                onScanResult(payload)
            }
            if let previewState {
                viewModel.state = previewState
                viewModel.torchAvailable = (previewState == .live)
            } else {
                viewModel.start()
            }
        }
        .onDisappear {
            viewModel.stop()
            flashOn = false
        }
    }

    /// Live camera feed in the real app; a dark gradient placeholder in Xcode
    /// Previews so the brackets / scan line / top nav can be iterated on
    /// without a working AVCaptureSession.
    @ViewBuilder
    private var cameraLayer: some View {
        if isRunningInPreview {
            LinearGradient(
                colors: [Color(white: 0.22), Color.black],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
        } else {
            CameraPreview(session: viewModel.session)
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

            // Drive the sweep from a continuous time source rather than a
            // `@State` + `withAnimation(.repeatForever)` pair. The latter
            // doesn't trigger reliably inside Xcode previews — and even
            // when it does, the static snapshot can catch the line at a
            // hidden edge position. TimelineView gives a deterministic
            // offset per frame both at runtime and in previews.
            TimelineView(.animation) { context in
                let t = context.date.timeIntervalSinceReferenceDate
                let period: Double = 3.6
                // Sinusoidal sweep: 0 → 1 → 0 over `period` seconds, with
                // easeInOut characteristics (slows near the edges).
                let progress = 0.5 - 0.5 * cos(t * 2 * .pi / period)

                ScanLine()
                    .frame(width: 32, height: frameSize)
                    .offset(x: -frameSize / 2 + frameSize * CGFloat(progress))
                    .mask(
                        Rectangle()
                            .frame(width: frameSize, height: frameSize)
                    )
            }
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
                    .font(.appSectionHead)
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
                        .font(.appBodySemibold)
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
                    .font(.scaledSen(22, weight: .semibold, relativeTo: .title2))
                    .foregroundColor(.white)
                    .multilineTextAlignment(.center)
                Text("Turn it on in Settings to scan QR codes.")
                    .font(.scaledInter(15, relativeTo: .subheadline))
                    .foregroundColor(Color.white.opacity(0.6))
                    .multilineTextAlignment(.center)
            }

            Button(action: openSettings) {
                Text("Open Settings")
                    .font(.appCardTitle)
                    .foregroundColor(.white)
                    .padding(.horizontal, 28)
                    .padding(.vertical, 14)
                    .background(
                        Capsule().fill(
                            AppTheme.purpleCyanGradient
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
                .font(.scaledInter(17, weight: .medium, relativeTo: .body))
                .foregroundColor(.white)
                .multilineTextAlignment(.center)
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

/// Two-layer scan beam matching Figma node 3405:18501 (`Scan`):
/// - A soft violet glow that's most opaque on the leading edge (left) and
///   fades to transparent on the trailing edge (right).
/// - A sharp 2pt leading-edge line on the left with a vertical violet→cyan
///   gradient along its length.
private struct ScanLine: View {
    var body: some View {
        ZStack(alignment: .leading) {
            // Soft violet glow — Figma `blur` rect, linear gradient
            // `#A000FF` @ 0.5 opacity on the left → `#0099FF` @ 0 on the right.
            LinearGradient(
                colors: [
                    Color(hex: "#A000FF").opacity(0.5),
                    Color(hex: "#0099FF").opacity(0),
                ],
                startPoint: .leading,
                endPoint: .trailing
            )

            // Sharp 2pt leading line — Figma `Line 2`. Its radial gradient
            // (with a stretched matrix transform) collapses visually to a
            // top-to-bottom violet→cyan along the 277pt-tall line.
            Rectangle()
                .fill(
                    LinearGradient(
                        colors: [
                            Color(hex: "#AD33FF"),
                            Color(hex: "#0396FF"),
                        ],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                )
                .frame(width: 2)
        }
    }
}

private struct FlashToggleButton: View {
    let isOn: Bool
    let action: () -> Void

    private let brandGradient = AppTheme.purpleCyanGradient

    var body: some View {
        Button(action: action) {
            Image(systemName: isOn ? "bolt.fill" : "bolt.slash.fill")
                .font(.appCardTitle)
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
                        AppTheme.purpleAccent.opacity(0.15),
                        AppTheme.cyanAccent.opacity(0.15),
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

        // In Xcode Previews the AVCapture stack isn't usable; pretend we're
        // already live with a torch available so the rest of the UI renders.
        if isRunningInPreview {
            state = .live
            torchAvailable = true
            return
        }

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

// MARK: - Preview

#Preview("Live") {
    QRScannerView(
        onClose: { print("close") },
        onScanResult: { result in print("scanned_\(result)") }
    )
}

#Preview("Scanned") {
    QRScannerView(
        onClose: { print("close") },
        onScanResult: { _ in },
        previewState: .scanned
    )
}

#Preview("Denied") {
    QRScannerView(
        onClose: { print("close") },
        onScanResult: { _ in },
        previewState: .denied
    )
}

#Preview("Restricted") {
    QRScannerView(
        onClose: { print("close") },
        onScanResult: { _ in },
        previewState: .restricted
    )
}
