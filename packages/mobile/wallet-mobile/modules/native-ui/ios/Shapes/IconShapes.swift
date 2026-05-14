import SwiftUI

// MARK: - Nav Bar Icons

/// Magnifying glass search icon (16.8x16.8 viewBox)
struct SearchIconShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 16.8
        let sy = rect.height / 16.8
        var p = Path()
        p.addPath(Path { b in
            b.move(to: CGPoint(x: 7.351*sx, y: 0))
            b.addCurve(to: CGPoint(x: 14.7*sx, y: 7.351*sy), control1: CGPoint(x: 11.41*sx, y: 0), control2: CGPoint(x: 14.7*sx, y: 3.291*sy))
            b.addCurve(to: CGPoint(x: 13.074*sx, y: 11.961*sy), control1: CGPoint(x: 14.7*sx, y: 9.096*sy), control2: CGPoint(x: 14.091*sx, y: 10.701*sy))
            b.addLine(to: CGPoint(x: 16.569*sx, y: 15.456*sy))
            b.addCurve(to: CGPoint(x: 16.569*sx, y: 16.569*sy), control1: CGPoint(x: 16.877*sx, y: 15.764*sy), control2: CGPoint(x: 16.877*sx, y: 16.262*sy))
            b.addCurve(to: CGPoint(x: 15.456*sx, y: 16.569*sy), control1: CGPoint(x: 16.262*sx, y: 16.877*sy), control2: CGPoint(x: 15.764*sx, y: 16.877*sy))
            b.addLine(to: CGPoint(x: 11.961*sx, y: 13.074*sy))
            b.addCurve(to: CGPoint(x: 7.351*sx, y: 14.7*sy), control1: CGPoint(x: 10.701*sx, y: 14.091*sy), control2: CGPoint(x: 9.096*sx, y: 14.7*sy))
            b.addCurve(to: CGPoint(x: 0, y: 7.351*sy), control1: CGPoint(x: 3.291*sx, y: 14.7*sy), control2: CGPoint(x: 0, y: 11.41*sy))
            b.addCurve(to: CGPoint(x: 7.351*sx, y: 0), control1: CGPoint(x: 0, y: 3.291*sy), control2: CGPoint(x: 3.291*sx, y: 0))
            b.closeSubpath()
            // Inner circle cutout
            b.move(to: CGPoint(x: 7.351*sx, y: 1.575*sy))
            b.addCurve(to: CGPoint(x: 1.575*sx, y: 7.351*sy), control1: CGPoint(x: 4.161*sx, y: 1.575*sy), control2: CGPoint(x: 1.575*sx, y: 4.161*sy))
            b.addCurve(to: CGPoint(x: 7.351*sx, y: 13.125*sy), control1: CGPoint(x: 1.575*sx, y: 10.54*sy), control2: CGPoint(x: 4.161*sx, y: 13.125*sy))
            b.addCurve(to: CGPoint(x: 11.434*sx, y: 11.434*sy), control1: CGPoint(x: 8.945*sx, y: 13.125*sy), control2: CGPoint(x: 10.388*sx, y: 12.48*sy))
            b.addCurve(to: CGPoint(x: 13.125*sx, y: 7.351*sy), control1: CGPoint(x: 12.48*sx, y: 10.388*sy), control2: CGPoint(x: 13.125*sx, y: 8.945*sy))
            b.addCurve(to: CGPoint(x: 7.351*sx, y: 1.575*sy), control1: CGPoint(x: 13.125*sx, y: 4.161*sy), control2: CGPoint(x: 10.54*sx, y: 1.575*sy))
            b.closeSubpath()
        })
        return p
    }
}

/// Notification-3-Line (Streamline Remix) bell — line-style outline with clapper (24x24 viewBox).
struct BellIconShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 24
        let sy = rect.height / 24
        var p = Path()
        // Outer outline (CCW): horizontal bar at base, then up the left arm, over the dome, down the right.
        p.move(to: CGPoint(x: 20*sx, y: 17*sy))
        p.addLine(to: CGPoint(x: 22*sx, y: 17*sy))
        p.addLine(to: CGPoint(x: 22*sx, y: 19*sy))
        p.addLine(to: CGPoint(x: 2*sx, y: 19*sy))
        p.addLine(to: CGPoint(x: 2*sx, y: 17*sy))
        p.addLine(to: CGPoint(x: 4*sx, y: 17*sy))
        p.addLine(to: CGPoint(x: 4*sx, y: 10*sy))
        p.addCurve(
            to: CGPoint(x: 12*sx, y: 2*sy),
            control1: CGPoint(x: 4*sx, y: 5.5817*sy),
            control2: CGPoint(x: 7.5817*sx, y: 2*sy)
        )
        p.addCurve(
            to: CGPoint(x: 20*sx, y: 10*sy),
            control1: CGPoint(x: 16.4183*sx, y: 2*sy),
            control2: CGPoint(x: 20*sx, y: 5.5817*sy)
        )
        p.addLine(to: CGPoint(x: 20*sx, y: 17*sy))
        p.closeSubpath()
        // Inner cutout (CW) — non-zero fill rule cancels with the outer, producing the donut outline.
        p.move(to: CGPoint(x: 18*sx, y: 17*sy))
        p.addLine(to: CGPoint(x: 18*sx, y: 10*sy))
        p.addCurve(
            to: CGPoint(x: 12*sx, y: 4*sy),
            control1: CGPoint(x: 18*sx, y: 6.6863*sy),
            control2: CGPoint(x: 15.3137*sx, y: 4*sy)
        )
        p.addCurve(
            to: CGPoint(x: 6*sx, y: 10*sy),
            control1: CGPoint(x: 8.6863*sx, y: 4*sy),
            control2: CGPoint(x: 6*sx, y: 6.6863*sy)
        )
        p.addLine(to: CGPoint(x: 6*sx, y: 17*sy))
        p.addLine(to: CGPoint(x: 18*sx, y: 17*sy))
        p.closeSubpath()
        // Clapper bar below the bell
        p.move(to: CGPoint(x: 9*sx, y: 21*sy))
        p.addLine(to: CGPoint(x: 15*sx, y: 21*sy))
        p.addLine(to: CGPoint(x: 15*sx, y: 23*sy))
        p.addLine(to: CGPoint(x: 9*sx, y: 23*sy))
        p.closeSubpath()
        return p
    }
}

/// Qr-Scan-2-Line (Streamline Remix) — four line-style corner brackets plus a horizontal scan line (24x24 viewBox).
struct ScanIconShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 24
        let sy = rect.height / 24
        var p = Path()
        // Top-right bracket: M15 3 H21 V8 H19 V5 H15 Z
        p.move(to: CGPoint(x: 15*sx, y: 3*sy))
        p.addLine(to: CGPoint(x: 21*sx, y: 3*sy))
        p.addLine(to: CGPoint(x: 21*sx, y: 8*sy))
        p.addLine(to: CGPoint(x: 19*sx, y: 8*sy))
        p.addLine(to: CGPoint(x: 19*sx, y: 5*sy))
        p.addLine(to: CGPoint(x: 15*sx, y: 5*sy))
        p.closeSubpath()
        // Top-left bracket: M9 3 V5 H5 V8 H3 V3 Z
        p.move(to: CGPoint(x: 9*sx, y: 3*sy))
        p.addLine(to: CGPoint(x: 9*sx, y: 5*sy))
        p.addLine(to: CGPoint(x: 5*sx, y: 5*sy))
        p.addLine(to: CGPoint(x: 5*sx, y: 8*sy))
        p.addLine(to: CGPoint(x: 3*sx, y: 8*sy))
        p.addLine(to: CGPoint(x: 3*sx, y: 3*sy))
        p.closeSubpath()
        // Bottom-right bracket: M15 21 V19 H19 V16 H21 V21 Z
        p.move(to: CGPoint(x: 15*sx, y: 21*sy))
        p.addLine(to: CGPoint(x: 15*sx, y: 19*sy))
        p.addLine(to: CGPoint(x: 19*sx, y: 19*sy))
        p.addLine(to: CGPoint(x: 19*sx, y: 16*sy))
        p.addLine(to: CGPoint(x: 21*sx, y: 16*sy))
        p.addLine(to: CGPoint(x: 21*sx, y: 21*sy))
        p.closeSubpath()
        // Bottom-left bracket: M9 21 H3 V16 H5 V19 H9 Z
        p.move(to: CGPoint(x: 9*sx, y: 21*sy))
        p.addLine(to: CGPoint(x: 3*sx, y: 21*sy))
        p.addLine(to: CGPoint(x: 3*sx, y: 16*sy))
        p.addLine(to: CGPoint(x: 5*sx, y: 16*sy))
        p.addLine(to: CGPoint(x: 5*sx, y: 19*sy))
        p.addLine(to: CGPoint(x: 9*sx, y: 19*sy))
        p.closeSubpath()
        // Center scan line: M3 11 H21 V13 H3 Z
        p.move(to: CGPoint(x: 3*sx, y: 11*sy))
        p.addLine(to: CGPoint(x: 21*sx, y: 11*sy))
        p.addLine(to: CGPoint(x: 21*sx, y: 13*sy))
        p.addLine(to: CGPoint(x: 3*sx, y: 13*sy))
        p.closeSubpath()
        return p
    }
}

// MARK: - Tab Bar Icons

/// Home icon — matches Figma tab-bar home asset (viewBox 22 x 19.6486).
/// Pitched roof + rectangular base with rounded bottom corners and a
/// small "doormat" rectangle inside.
struct HomeIconShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 22
        let sy = rect.height / 19.6486
        var p = Path()

        // Outer house outline.
        p.move(to: CGPoint(x: 19*sx, y: 18.6486*sy))
        p.addCurve(
            to: CGPoint(x: 18*sx, y: 19.6486*sy),
            control1: CGPoint(x: 19*sx, y: 19.2009*sy),
            control2: CGPoint(x: 18.5523*sx, y: 19.6486*sy)
        )
        p.addLine(to: CGPoint(x: 4*sx, y: 19.6486*sy))
        p.addCurve(
            to: CGPoint(x: 3*sx, y: 18.6486*sy),
            control1: CGPoint(x: 3.44772*sx, y: 19.6486*sy),
            control2: CGPoint(x: 3*sx, y: 19.2009*sy)
        )
        p.addLine(to: CGPoint(x: 3*sx, y: 9.64856*sy))
        p.addLine(to: CGPoint(x: 0, y: 9.64856*sy))
        p.addLine(to: CGPoint(x: 10.3273*sx, y: 0.260062*sy))
        p.addCurve(
            to: CGPoint(x: 11.6727*sx, y: 0.260062*sy),
            control1: CGPoint(x: 10.7087*sx, y: -0.0866875*sy),
            control2: CGPoint(x: 11.2913*sx, y: -0.0866875*sy)
        )
        p.addLine(to: CGPoint(x: 22*sx, y: 9.64856*sy))
        p.addLine(to: CGPoint(x: 19*sx, y: 9.64856*sy))
        p.addLine(to: CGPoint(x: 19*sx, y: 18.6486*sy))
        p.closeSubpath()

        // Small horizontal "doormat" rectangle inside the house.
        p.move(to: CGPoint(x: 7*sx, y: 13.6486*sy))
        p.addLine(to: CGPoint(x: 7*sx, y: 15.6486*sy))
        p.addLine(to: CGPoint(x: 15*sx, y: 15.6486*sy))
        p.addLine(to: CGPoint(x: 15*sx, y: 13.6486*sy))
        p.closeSubpath()
        return p
    }
}

/// Paper airplane send icon (19.225x17.134 viewBox)
struct SendIconShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 19.225
        let sy = rect.height / 17.134
        var p = Path()
        p.move(to: CGPoint(x: 1.298*sx, y: 0.013*sy))
        p.addCurve(to: CGPoint(x: 18.799*sx, y: 7.686*sy), control1: CGPoint(x: 7.847*sx, y: 1.031*sy), control2: CGPoint(x: 13.835*sx, y: 3.744*sy))
        p.addCurve(to: CGPoint(x: 19.225*sx, y: 8.567*sy), control1: CGPoint(x: 19.068*sx, y: 7.9*sy), control2: CGPoint(x: 19.225*sx, y: 8.224*sy))
        p.addCurve(to: CGPoint(x: 18.799*sx, y: 9.448*sy), control1: CGPoint(x: 19.225*sx, y: 8.91*sy), control2: CGPoint(x: 19.068*sx, y: 9.235*sy))
        p.addCurve(to: CGPoint(x: 1.298*sx, y: 17.121*sy), control1: CGPoint(x: 13.835*sx, y: 13.391*sy), control2: CGPoint(x: 7.847*sx, y: 16.103*sy))
        p.addCurve(to: CGPoint(x: 0.244*sx, y: 16.709*sy), control1: CGPoint(x: 0.898*sx, y: 17.183*sy), control2: CGPoint(x: 0.495*sx, y: 17.026*sy))
        p.addCurve(to: CGPoint(x: 0.082*sx, y: 15.589*sy), control1: CGPoint(x: -0.008*sx, y: 16.392*sy), control2: CGPoint(x: -0.07*sx, y: 15.964*sy))
        p.addLine(to: CGPoint(x: 2.081*sx, y: 10.631*sy))
        p.addCurve(to: CGPoint(x: 3.471*sx, y: 9.691*sy), control1: CGPoint(x: 2.309*sx, y: 10.063*sy), control2: CGPoint(x: 2.86*sx, y: 9.691*sy))
        p.addLine(to: CGPoint(x: 9.37*sx, y: 9.691*sy))
        p.addCurve(to: CGPoint(x: 10.495*sx, y: 8.566*sy), control1: CGPoint(x: 9.991*sx, y: 9.691*sy), control2: CGPoint(x: 10.495*sx, y: 9.187*sy))
        p.addCurve(to: CGPoint(x: 9.37*sx, y: 7.441*sy), control1: CGPoint(x: 10.494*sx, y: 7.945*sy), control2: CGPoint(x: 9.991*sx, y: 7.441*sy))
        p.addLine(to: CGPoint(x: 3.471*sx, y: 7.441*sy))
        p.addCurve(to: CGPoint(x: 2.08*sx, y: 6.503*sy), control1: CGPoint(x: 2.859*sx, y: 7.441*sy), control2: CGPoint(x: 2.308*sx, y: 7.07*sy))
        p.addLine(to: CGPoint(x: 0.082*sx, y: 1.546*sy))
        p.addCurve(to: CGPoint(x: 0.244*sx, y: 0.425*sy), control1: CGPoint(x: -0.07*sx, y: 1.17*sy), control2: CGPoint(x: -0.008*sx, y: 0.742*sy))
        p.addCurve(to: CGPoint(x: 1.298*sx, y: 0.013*sy), control1: CGPoint(x: 0.495*sx, y: 0.109*sy), control2: CGPoint(x: 0.898*sx, y: -0.049*sy))
        p.closeSubpath()
        return p
    }
}

/// Clock activity icon (21x21 viewBox)
struct ClockIconShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 21
        let sy = rect.height / 21
        var p = Path()
        p.move(to: CGPoint(x: 10.5*sx, y: 0))
        p.addCurve(to: CGPoint(x: 21*sx, y: 10.5*sy), control1: CGPoint(x: 16.299*sx, y: 0), control2: CGPoint(x: 21*sx, y: 4.701*sy))
        p.addCurve(to: CGPoint(x: 10.5*sx, y: 21*sy), control1: CGPoint(x: 21*sx, y: 16.299*sy), control2: CGPoint(x: 16.299*sx, y: 21*sy))
        p.addCurve(to: CGPoint(x: 0, y: 10.5*sy), control1: CGPoint(x: 4.701*sx, y: 21*sy), control2: CGPoint(x: 0, y: 16.299*sy))
        p.addCurve(to: CGPoint(x: 10.5*sx, y: 0), control1: CGPoint(x: 0, y: 4.701*sy), control2: CGPoint(x: 4.701*sx, y: 0))
        p.closeSubpath()
        // Inner clock hands cutout
        p.move(to: CGPoint(x: 10.5*sx, y: 3*sy))
        p.addCurve(to: CGPoint(x: 9.375*sx, y: 4.125*sy), control1: CGPoint(x: 9.879*sx, y: 3*sy), control2: CGPoint(x: 9.375*sx, y: 3.504*sy))
        p.addLine(to: CGPoint(x: 9.375*sx, y: 10.5*sy))
        p.addCurve(to: CGPoint(x: 10.5*sx, y: 11.625*sy), control1: CGPoint(x: 9.375*sx, y: 11.121*sy), control2: CGPoint(x: 9.879*sx, y: 11.625*sy))
        p.addLine(to: CGPoint(x: 15.375*sx, y: 11.625*sy))
        p.addCurve(to: CGPoint(x: 16.5*sx, y: 10.5*sy), control1: CGPoint(x: 15.996*sx, y: 11.625*sy), control2: CGPoint(x: 16.5*sx, y: 11.121*sy))
        p.addCurve(to: CGPoint(x: 15.375*sx, y: 9.375*sy), control1: CGPoint(x: 16.5*sx, y: 9.879*sy), control2: CGPoint(x: 15.996*sx, y: 9.375*sy))
        p.addLine(to: CGPoint(x: 11.625*sx, y: 9.375*sy))
        p.addLine(to: CGPoint(x: 11.625*sx, y: 4.125*sy))
        p.addCurve(to: CGPoint(x: 10.5*sx, y: 3*sy), control1: CGPoint(x: 11.625*sx, y: 3.504*sy), control2: CGPoint(x: 11.121*sx, y: 3*sy))
        p.closeSubpath()
        return p
    }
}

/// History-clock icon (viewBox 20 x 20) — clock face circle with a
/// looping "history" arrow tail at the top-left, plus an L-shaped clock
/// hand pointing to 4 o'clock. Used by the Activity tab.
struct HistoryClockIconShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 20
        let sy = rect.height / 20
        var p = Path()

        // Outer outline: outer arc + history-tail cutout + inner arc.
        p.move(to: CGPoint(x: 10*sx, y: 0))
        p.addCurve(
            to: CGPoint(x: 20*sx, y: 10*sy),
            control1: CGPoint(x: 15.5228*sx, y: 0),
            control2: CGPoint(x: 20*sx, y: 4.47715*sy)
        )
        p.addCurve(
            to: CGPoint(x: 10*sx, y: 20*sy),
            control1: CGPoint(x: 20*sx, y: 15.5228*sy),
            control2: CGPoint(x: 15.5228*sx, y: 20*sy)
        )
        p.addCurve(
            to: CGPoint(x: 0, y: 10*sy),
            control1: CGPoint(x: 4.47715*sx, y: 20*sy),
            control2: CGPoint(x: 0, y: 15.5228*sy)
        )
        p.addLine(to: CGPoint(x: 2*sx, y: 10*sy))
        p.addCurve(
            to: CGPoint(x: 10*sx, y: 18*sy),
            control1: CGPoint(x: 2*sx, y: 14.4183*sy),
            control2: CGPoint(x: 5.58172*sx, y: 18*sy)
        )
        p.addCurve(
            to: CGPoint(x: 18*sx, y: 10*sy),
            control1: CGPoint(x: 14.4183*sx, y: 18*sy),
            control2: CGPoint(x: 18*sx, y: 14.4183*sy)
        )
        p.addCurve(
            to: CGPoint(x: 10*sx, y: 2*sy),
            control1: CGPoint(x: 18*sx, y: 5.58172*sy),
            control2: CGPoint(x: 14.4183*sx, y: 2*sy)
        )
        p.addCurve(
            to: CGPoint(x: 3.38451*sx, y: 5.50024*sy),
            control1: CGPoint(x: 7.25022*sx, y: 2*sy),
            control2: CGPoint(x: 4.82447*sx, y: 3.38734*sy)
        )
        p.addLine(to: CGPoint(x: 6*sx, y: 5.5*sy))
        p.addLine(to: CGPoint(x: 6*sx, y: 7.5*sy))
        p.addLine(to: CGPoint(x: 0, y: 7.5*sy))
        p.addLine(to: CGPoint(x: 0, y: 1.5*sy))
        p.addLine(to: CGPoint(x: 2*sx, y: 1.5*sy))
        p.addLine(to: CGPoint(x: 1.99989*sx, y: 3.99918*sy))
        p.addCurve(
            to: CGPoint(x: 10*sx, y: 0),
            control1: CGPoint(x: 3.82434*sx, y: 1.57075*sy),
            control2: CGPoint(x: 6.72873*sx, y: 0)
        )
        p.closeSubpath()

        // L-shaped clock hand pointing to 4 o'clock.
        p.move(to: CGPoint(x: 11*sx, y: 5*sy))
        p.addLine(to: CGPoint(x: 10.9998*sx, y: 9.585*sy))
        p.addLine(to: CGPoint(x: 14.2426*sx, y: 12.8284*sy))
        p.addLine(to: CGPoint(x: 12.8284*sx, y: 14.2426*sy))
        p.addLine(to: CGPoint(x: 8.9998*sx, y: 10.413*sy))
        p.addLine(to: CGPoint(x: 9*sx, y: 5*sy))
        p.addLine(to: CGPoint(x: 11*sx, y: 5*sy))
        p.closeSubpath()
        return p
    }
}

/// Payments icon (viewBox 20 x 18) — filled up-arrow on the left + filled
/// down-arrow on the right, side-by-side. Used by the Payments tab.
struct PaymentsArrowsIconShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 20
        let sy = rect.height / 18
        var p = Path()

        // Left arrow pointing up.
        p.move(to: CGPoint(x: 10*sx, y: 5*sy))
        p.addLine(to: CGPoint(x: 6.001*sx, y: 5*sy))
        p.addLine(to: CGPoint(x: 6*sx, y: 17*sy))
        p.addLine(to: CGPoint(x: 4*sx, y: 17*sy))
        p.addLine(to: CGPoint(x: 4*sx, y: 5*sy))
        p.addLine(to: CGPoint(x: 0, y: 5*sy))
        p.addLine(to: CGPoint(x: 5*sx, y: 0))
        p.addLine(to: CGPoint(x: 10*sx, y: 5*sy))
        p.closeSubpath()

        // Right arrow pointing down.
        p.move(to: CGPoint(x: 20*sx, y: 13*sy))
        p.addLine(to: CGPoint(x: 15*sx, y: 18*sy))
        p.addLine(to: CGPoint(x: 10*sx, y: 13*sy))
        p.addLine(to: CGPoint(x: 14*sx, y: 13*sy))
        p.addLine(to: CGPoint(x: 14*sx, y: 1*sy))
        p.addLine(to: CGPoint(x: 16*sx, y: 1*sy))
        p.addLine(to: CGPoint(x: 16*sx, y: 13*sy))
        p.addLine(to: CGPoint(x: 20*sx, y: 13*sy))
        p.closeSubpath()
        return p
    }
}

/// Profile-silhouette icon (viewBox 16 x 21) — bare person without an
/// enclosing circle (head circle + shoulder dome). Used by the Profile tab.
struct ProfileSilhouetteIconShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 16
        let sy = rect.height / 21
        var p = Path()

        // Shoulder dome at bottom.
        p.move(to: CGPoint(x: 0, y: 21*sy))
        p.addCurve(
            to: CGPoint(x: 8*sx, y: 13*sy),
            control1: CGPoint(x: 0, y: 16.5817*sy),
            control2: CGPoint(x: 3.58172*sx, y: 13*sy)
        )
        p.addCurve(
            to: CGPoint(x: 16*sx, y: 21*sy),
            control1: CGPoint(x: 12.4183*sx, y: 13*sy),
            control2: CGPoint(x: 16*sx, y: 16.5817*sy)
        )
        p.addLine(to: CGPoint(x: 0, y: 21*sy))
        p.closeSubpath()

        // Head circle.
        p.move(to: CGPoint(x: 8*sx, y: 12*sy))
        p.addCurve(
            to: CGPoint(x: 2*sx, y: 6*sy),
            control1: CGPoint(x: 4.685*sx, y: 12*sy),
            control2: CGPoint(x: 2*sx, y: 9.315*sy)
        )
        p.addCurve(
            to: CGPoint(x: 8*sx, y: 0),
            control1: CGPoint(x: 2*sx, y: 2.685*sy),
            control2: CGPoint(x: 4.685*sx, y: 0)
        )
        p.addCurve(
            to: CGPoint(x: 14*sx, y: 6*sy),
            control1: CGPoint(x: 11.315*sx, y: 0),
            control2: CGPoint(x: 14*sx, y: 2.685*sy)
        )
        p.addCurve(
            to: CGPoint(x: 8*sx, y: 12*sy),
            control1: CGPoint(x: 14*sx, y: 9.315*sy),
            control2: CGPoint(x: 11.315*sx, y: 12*sy)
        )
        p.closeSubpath()
        return p
    }
}

// MARK: - Action Button Icons

/// Plus icon (20x20 viewBox)
struct PlusIconShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 20
        let sy = rect.height / 20
        var p = Path()
        p.move(to: CGPoint(x: 10*sx, y: 0))
        p.addCurve(to: CGPoint(x: 11.5*sx, y: 1.5*sy), control1: CGPoint(x: 10.828*sx, y: 0), control2: CGPoint(x: 11.5*sx, y: 0.672*sy))
        p.addLine(to: CGPoint(x: 11.5*sx, y: 8.5*sy))
        p.addLine(to: CGPoint(x: 18.5*sx, y: 8.5*sy))
        p.addCurve(to: CGPoint(x: 20*sx, y: 10*sy), control1: CGPoint(x: 19.328*sx, y: 8.5*sy), control2: CGPoint(x: 20*sx, y: 9.172*sy))
        p.addCurve(to: CGPoint(x: 18.5*sx, y: 11.5*sy), control1: CGPoint(x: 20*sx, y: 10.828*sy), control2: CGPoint(x: 19.328*sx, y: 11.5*sy))
        p.addLine(to: CGPoint(x: 11.5*sx, y: 11.5*sy))
        p.addLine(to: CGPoint(x: 11.5*sx, y: 18.5*sy))
        p.addCurve(to: CGPoint(x: 10*sx, y: 20*sy), control1: CGPoint(x: 11.5*sx, y: 19.328*sy), control2: CGPoint(x: 10.828*sx, y: 20*sy))
        p.addCurve(to: CGPoint(x: 8.5*sx, y: 18.5*sy), control1: CGPoint(x: 9.172*sx, y: 20*sy), control2: CGPoint(x: 8.5*sx, y: 19.328*sy))
        p.addLine(to: CGPoint(x: 8.5*sx, y: 11.5*sy))
        p.addLine(to: CGPoint(x: 1.5*sx, y: 11.5*sy))
        p.addCurve(to: CGPoint(x: 0, y: 10*sy), control1: CGPoint(x: 0.672*sx, y: 11.5*sy), control2: CGPoint(x: 0, y: 10.828*sy))
        p.addCurve(to: CGPoint(x: 1.5*sx, y: 8.5*sy), control1: CGPoint(x: 0, y: 9.172*sy), control2: CGPoint(x: 0.672*sx, y: 8.5*sy))
        p.addLine(to: CGPoint(x: 8.5*sx, y: 8.5*sy))
        p.addLine(to: CGPoint(x: 8.5*sx, y: 1.5*sy))
        p.addCurve(to: CGPoint(x: 10*sx, y: 0), control1: CGPoint(x: 8.5*sx, y: 0.672*sy), control2: CGPoint(x: 9.172*sx, y: 0))
        p.closeSubpath()
        return p
    }
}

/// Paper airplane solid action icon (26.29x25.67 viewBox)
struct PaperAirplaneIconShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 26.289
        let sy = rect.height / 25.668
        var p = Path()
        p.move(to: CGPoint(x: 0.287*sx, y: 0.299*sy))
        p.addCurve(to: CGPoint(x: 1.28*sx, y: 0.04*sy), control1: CGPoint(x: 0.545*sx, y: 0.037*sy), control2: CGPoint(x: 0.927*sx, y: -0.063*sy))
        p.addCurve(to: CGPoint(x: 25.873*sx, y: 12.022*sy), control1: CGPoint(x: 10.211*sx, y: 2.634*sy), control2: CGPoint(x: 18.506*sx, y: 6.725*sy))
        p.addCurve(to: CGPoint(x: 26.289*sx, y: 12.834*sy), control1: CGPoint(x: 26.134*sx, y: 12.21*sy), control2: CGPoint(x: 26.289*sx, y: 12.512*sy))
        p.addCurve(to: CGPoint(x: 25.873*sx, y: 13.646*sy), control1: CGPoint(x: 26.289*sx, y: 13.156*sy), control2: CGPoint(x: 26.135*sx, y: 13.458*sy))
        p.addCurve(to: CGPoint(x: 1.28*sx, y: 25.629*sy), control1: CGPoint(x: 18.506*sx, y: 18.943*sy), control2: CGPoint(x: 10.211*sx, y: 23.034*sy))
        p.addCurve(to: CGPoint(x: 0.287*sx, y: 25.37*sy), control1: CGPoint(x: 0.927*sx, y: 25.731*sy), control2: CGPoint(x: 0.545*sx, y: 25.632*sy))
        p.addCurve(to: CGPoint(x: 0.045*sx, y: 24.374*sy), control1: CGPoint(x: 0.03*sx, y: 25.108*sy), control2: CGPoint(x: -0.063*sx, y: 24.725*sy))
        p.addLine(to: CGPoint(x: 3.287*sx, y: 13.835*sy))
        p.addLine(to: CGPoint(x: 14.642*sx, y: 13.835*sy))
        p.addCurve(to: CGPoint(x: 15.642*sx, y: 12.835*sy), control1: CGPoint(x: 15.194*sx, y: 13.835*sy), control2: CGPoint(x: 15.642*sx, y: 13.387*sy))
        p.addCurve(to: CGPoint(x: 14.642*sx, y: 11.835*sy), control1: CGPoint(x: 15.642*sx, y: 12.282*sy), control2: CGPoint(x: 15.194*sx, y: 11.835*sy))
        p.addLine(to: CGPoint(x: 3.287*sx, y: 11.835*sy))
        p.addLine(to: CGPoint(x: 0.044*sx, y: 1.295*sy))
        p.addCurve(to: CGPoint(x: 0.287*sx, y: 0.299*sy), control1: CGPoint(x: -0.064*sx, y: 0.943*sy), control2: CGPoint(x: 0.03*sx, y: 0.56*sy))
        p.closeSubpath()
        return p
    }
}

// MARK: - Info circle icon (mini/information-circle from Figma, 11.2x11.2 viewBox)

struct InfoCircleShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 11.1992
        let sy = rect.height / 11.1992
        var p = Path()
        p.move(to: CGPoint(x: 5.600 * sx, y: 0))
        p.addCurve(to: CGPoint(x: 11.199 * sx, y: 5.600 * sy),
                    control1: CGPoint(x: 8.692 * sx, y: 0),
                    control2: CGPoint(x: 11.199 * sx, y: 2.507 * sy))
        p.addCurve(to: CGPoint(x: 5.600 * sx, y: 11.199 * sy),
                    control1: CGPoint(x: 11.199 * sx, y: 8.692 * sy),
                    control2: CGPoint(x: 8.692 * sx, y: 11.199 * sy))
        p.addCurve(to: CGPoint(x: 0, y: 5.600 * sy),
                    control1: CGPoint(x: 2.507 * sx, y: 11.199 * sy),
                    control2: CGPoint(x: 0, y: 8.692 * sy))
        p.addCurve(to: CGPoint(x: 5.600 * sx, y: 0),
                    control1: CGPoint(x: 0, y: 2.507 * sy),
                    control2: CGPoint(x: 2.507 * sx, y: 0))
        p.closeSubpath()
        p.move(to: CGPoint(x: 4.899 * sx, y: 4.899 * sy))
        p.addCurve(to: CGPoint(x: 4.375 * sx, y: 5.425 * sy),
                    control1: CGPoint(x: 4.610 * sx, y: 4.900 * sy),
                    control2: CGPoint(x: 4.375 * sx, y: 5.135 * sy))
        p.addCurve(to: CGPoint(x: 4.899 * sx, y: 5.949 * sy),
                    control1: CGPoint(x: 4.375 * sx, y: 5.715 * sy),
                    control2: CGPoint(x: 4.610 * sx, y: 5.949 * sy))
        p.addLine(to: CGPoint(x: 5.076 * sx, y: 5.949 * sy))
        p.addCurve(to: CGPoint(x: 5.247 * sx, y: 6.163 * sy),
                    control1: CGPoint(x: 5.188 * sx, y: 5.949 * sy),
                    control2: CGPoint(x: 5.271 * sx, y: 6.054 * sy))
        p.addLine(to: CGPoint(x: 4.926 * sx, y: 7.608 * sy))
        p.addCurve(to: CGPoint(x: 6.122 * sx, y: 9.100 * sy),
                    control1: CGPoint(x: 4.756 * sx, y: 8.373 * sy),
                    control2: CGPoint(x: 5.339 * sx, y: 9.100 * sy))
        p.addLine(to: CGPoint(x: 6.300 * sx, y: 9.100 * sy))
        p.addCurve(to: CGPoint(x: 6.824 * sx, y: 8.574 * sy),
                    control1: CGPoint(x: 6.590 * sx, y: 9.100 * sy),
                    control2: CGPoint(x: 6.824 * sx, y: 8.864 * sy))
        p.addCurve(to: CGPoint(x: 6.300 * sx, y: 8.050 * sy),
                    control1: CGPoint(x: 6.824 * sx, y: 8.285 * sy),
                    control2: CGPoint(x: 6.590 * sx, y: 8.050 * sy))
        p.addLine(to: CGPoint(x: 6.122 * sx, y: 8.050 * sy))
        p.addCurve(to: CGPoint(x: 5.951 * sx, y: 7.836 * sy),
                    control1: CGPoint(x: 6.010 * sx, y: 8.050 * sy),
                    control2: CGPoint(x: 5.927 * sx, y: 7.945 * sy))
        p.addLine(to: CGPoint(x: 6.272 * sx, y: 6.391 * sy))
        p.addCurve(to: CGPoint(x: 5.076 * sx, y: 4.899 * sy),
                    control1: CGPoint(x: 6.442 * sx, y: 5.626 * sy),
                    control2: CGPoint(x: 5.860 * sx, y: 4.899 * sy))
        p.addLine(to: CGPoint(x: 4.899 * sx, y: 4.899 * sy))
        p.closeSubpath()
        p.move(to: CGPoint(x: 5.600 * sx, y: 2.100 * sy))
        p.addCurve(to: CGPoint(x: 4.899 * sx, y: 2.800 * sy),
                    control1: CGPoint(x: 5.213 * sx, y: 2.100 * sy),
                    control2: CGPoint(x: 4.899 * sx, y: 2.413 * sy))
        p.addCurve(to: CGPoint(x: 5.600 * sx, y: 3.500 * sy),
                    control1: CGPoint(x: 4.900 * sx, y: 3.186 * sy),
                    control2: CGPoint(x: 5.213 * sx, y: 3.500 * sy))
        p.addCurve(to: CGPoint(x: 6.300 * sx, y: 2.800 * sy),
                    control1: CGPoint(x: 5.986 * sx, y: 3.500 * sy),
                    control2: CGPoint(x: 6.300 * sx, y: 3.186 * sy))
        p.addCurve(to: CGPoint(x: 5.600 * sx, y: 2.100 * sy),
                    control1: CGPoint(x: 6.300 * sx, y: 2.413 * sy),
                    control2: CGPoint(x: 5.986 * sx, y: 2.100 * sy))
        p.closeSubpath()
        return p
    }
}

// MARK: - Back arrow icon (micro/arrow-left from Figma, 18x15.75 viewBox)

struct BackArrowShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 18.0003
        let sy = rect.height / 15.7497
        var p = Path()
        p.move(to: CGPoint(x: 7.079 * sx, y: 0.329 * sy))
        p.addCurve(to: CGPoint(x: 8.670 * sx, y: 0.329 * sy),
                    control1: CGPoint(x: 7.519 * sx, y: -0.110 * sy),
                    control2: CGPoint(x: 8.231 * sx, y: -0.110 * sy))
        p.addCurve(to: CGPoint(x: 8.670 * sx, y: 1.920 * sy),
                    control1: CGPoint(x: 9.110 * sx, y: 0.769 * sy),
                    control2: CGPoint(x: 9.110 * sx, y: 1.481 * sy))
        p.addLine(to: CGPoint(x: 3.841 * sx, y: 6.750 * sy))
        p.addLine(to: CGPoint(x: 16.875 * sx, y: 6.750 * sy))
        p.addCurve(to: CGPoint(x: 18.000 * sx, y: 7.875 * sy),
                    control1: CGPoint(x: 17.497 * sx, y: 6.750 * sy),
                    control2: CGPoint(x: 18.000 * sx, y: 7.254 * sy))
        p.addCurve(to: CGPoint(x: 16.875 * sx, y: 9.000 * sy),
                    control1: CGPoint(x: 18.000 * sx, y: 8.496 * sy),
                    control2: CGPoint(x: 17.496 * sx, y: 9.000 * sy))
        p.addLine(to: CGPoint(x: 3.841 * sx, y: 9.000 * sy))
        p.addLine(to: CGPoint(x: 8.670 * sx, y: 13.829 * sy))
        p.addCurve(to: CGPoint(x: 8.670 * sx, y: 15.420 * sy),
                    control1: CGPoint(x: 9.110 * sx, y: 14.269 * sy),
                    control2: CGPoint(x: 9.110 * sx, y: 14.981 * sy))
        p.addCurve(to: CGPoint(x: 7.079 * sx, y: 15.420 * sy),
                    control1: CGPoint(x: 8.231 * sx, y: 15.860 * sy),
                    control2: CGPoint(x: 7.519 * sx, y: 15.860 * sy))
        p.addLine(to: CGPoint(x: 0.329 * sx, y: 8.670 * sy))
        p.addCurve(to: CGPoint(x: 0.329 * sx, y: 7.079 * sy),
                    control1: CGPoint(x: -0.110 * sx, y: 8.231 * sy),
                    control2: CGPoint(x: -0.110 * sx, y: 7.519 * sy))
        p.addLine(to: CGPoint(x: 7.079 * sx, y: 0.329 * sy))
        p.closeSubpath()
        return p
    }
}

// MARK: - Right arrow icon (mini/arrow-right from Figma, 16.8x14.4 viewBox)

struct ArrowRightShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 16.8008
        let sy = rect.height / 14.3998
        var p = Path()
        p.move(to: CGPoint(x: 8.651 * sx, y: 0.276 * sy))
        p.addCurve(to: CGPoint(x: 9.924 * sx, y: 0.251 * sy),
                    control1: CGPoint(x: 8.996 * sx, y: -0.082 * sy),
                    control2: CGPoint(x: 9.566 * sx, y: -0.093 * sy))
        p.addLine(to: CGPoint(x: 16.524 * sx, y: 6.551 * sy))
        p.addCurve(to: CGPoint(x: 16.801 * sx, y: 7.200 * sy),
                    control1: CGPoint(x: 16.701 * sx, y: 6.720 * sy),
                    control2: CGPoint(x: 16.801 * sx, y: 6.955 * sy))
        p.addCurve(to: CGPoint(x: 16.524 * sx, y: 7.849 * sy),
                    control1: CGPoint(x: 16.801 * sx, y: 7.445 * sy),
                    control2: CGPoint(x: 16.701 * sx, y: 7.679 * sy))
        p.addLine(to: CGPoint(x: 9.924 * sx, y: 14.148 * sy))
        p.addCurve(to: CGPoint(x: 8.651 * sx, y: 14.124 * sy),
                    control1: CGPoint(x: 9.566 * sx, y: 14.493 * sy),
                    control2: CGPoint(x: 8.996 * sx, y: 14.482 * sy))
        p.addCurve(to: CGPoint(x: 8.677 * sx, y: 12.852 * sy),
                    control1: CGPoint(x: 8.307 * sx, y: 13.766 * sy),
                    control2: CGPoint(x: 8.319 * sx, y: 13.196 * sy))
        p.addLine(to: CGPoint(x: 13.666 * sx, y: 8.100 * sy))
        p.addLine(to: CGPoint(x: 0.900 * sx, y: 8.100 * sy))
        p.addCurve(to: CGPoint(x: 0, y: 7.200 * sy),
                    control1: CGPoint(x: 0.403 * sx, y: 8.100 * sy),
                    control2: CGPoint(x: 0, y: 7.697 * sy))
        p.addCurve(to: CGPoint(x: 0.900 * sx, y: 6.300 * sy),
                    control1: CGPoint(x: 0, y: 6.703 * sy),
                    control2: CGPoint(x: 0.403 * sx, y: 6.300 * sy))
        p.addLine(to: CGPoint(x: 13.666 * sx, y: 6.300 * sy))
        p.addLine(to: CGPoint(x: 8.677 * sx, y: 1.549 * sy))
        p.addCurve(to: CGPoint(x: 8.651 * sx, y: 0.276 * sy),
                    control1: CGPoint(x: 8.319 * sx, y: 1.204 * sy),
                    control2: CGPoint(x: 8.307 * sx, y: 0.635 * sy))
        p.closeSubpath()
        return p
    }
}

// MARK: - Link icon (micro/link from Figma, 9x9 viewBox)

struct LinkIconShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 8.99943
        let sy = rect.height / 9.00009
        var p = Path()
        // Bottom-left chain link
        p.move(to: CGPoint(x: 5.185 * sx, y: 3.019 * sy))
        p.addCurve(to: CGPoint(x: 5.980 * sx, y: 3.019 * sy),
                    control1: CGPoint(x: 5.405 * sx, y: 2.799 * sy),
                    control2: CGPoint(x: 5.761 * sx, y: 2.799 * sy))
        p.addCurve(to: CGPoint(x: 5.980 * sx, y: 6.732 * sy),
                    control1: CGPoint(x: 7.006 * sx, y: 4.044 * sy),
                    control2: CGPoint(x: 7.006 * sx, y: 5.706 * sy))
        p.addLine(to: CGPoint(x: 4.480 * sx, y: 8.232 * sy))
        p.addCurve(to: CGPoint(x: 0.768 * sx, y: 8.232 * sy),
                    control1: CGPoint(x: 3.455 * sx, y: 9.256 * sy),
                    control2: CGPoint(x: 1.793 * sx, y: 9.256 * sy))
        p.addCurve(to: CGPoint(x: 0.434 * sx, y: 4.930 * sy),
                    control1: CGPoint(x: -0.129 * sx, y: 7.334 * sy),
                    control2: CGPoint(x: -0.240 * sx, y: 5.949 * sy))
        p.addCurve(to: CGPoint(x: 1.213 * sx, y: 4.771 * sy),
                    control1: CGPoint(x: 0.605 * sx, y: 4.671 * sy),
                    control2: CGPoint(x: 0.954 * sx, y: 4.599 * sy))
        p.addCurve(to: CGPoint(x: 1.372 * sx, y: 5.550 * sy),
                    control1: CGPoint(x: 1.472 * sx, y: 4.942 * sy),
                    control2: CGPoint(x: 1.543 * sx, y: 5.291 * sy))
        p.addCurve(to: CGPoint(x: 1.564 * sx, y: 7.436 * sy),
                    control1: CGPoint(x: 0.987 * sx, y: 6.132 * sy),
                    control2: CGPoint(x: 1.052 * sx, y: 6.924 * sy))
        p.addCurve(to: CGPoint(x: 3.685 * sx, y: 7.436 * sy),
                    control1: CGPoint(x: 2.150 * sx, y: 8.021 * sy),
                    control2: CGPoint(x: 3.100 * sx, y: 8.021 * sy))
        p.addLine(to: CGPoint(x: 5.185 * sx, y: 5.936 * sy))
        p.addCurve(to: CGPoint(x: 5.185 * sx, y: 3.815 * sy),
                    control1: CGPoint(x: 5.771 * sx, y: 5.350 * sy),
                    control2: CGPoint(x: 5.771 * sx, y: 4.400 * sy))
        p.addCurve(to: CGPoint(x: 5.185 * sx, y: 3.019 * sy),
                    control1: CGPoint(x: 4.966 * sx, y: 3.595 * sy),
                    control2: CGPoint(x: 4.966 * sx, y: 3.238 * sy))
        p.closeSubpath()
        // Top-right chain link
        p.move(to: CGPoint(x: 4.518 * sx, y: 0.769 * sy))
        p.addCurve(to: CGPoint(x: 8.230 * sx, y: 0.769 * sy),
                    control1: CGPoint(x: 5.544 * sx, y: -0.256 * sy),
                    control2: CGPoint(x: 7.205 * sx, y: -0.256 * sy))
        p.addCurve(to: CGPoint(x: 8.566 * sx, y: 4.070 * sy),
                    control1: CGPoint(x: 9.128 * sx, y: 1.666 * sy),
                    control2: CGPoint(x: 9.240 * sx, y: 3.051 * sy))
        p.addCurve(to: CGPoint(x: 7.787 * sx, y: 4.230 * sy),
                    control1: CGPoint(x: 8.395 * sx, y: 4.330 * sy),
                    control2: CGPoint(x: 8.046 * sx, y: 4.401 * sy))
        p.addCurve(to: CGPoint(x: 7.628 * sx, y: 3.450 * sy),
                    control1: CGPoint(x: 7.528 * sx, y: 4.058 * sy),
                    control2: CGPoint(x: 7.457 * sx, y: 3.709 * sy))
        p.addCurve(to: CGPoint(x: 7.435 * sx, y: 1.565 * sy),
                    control1: CGPoint(x: 8.012 * sx, y: 2.868 * sy),
                    control2: CGPoint(x: 7.948 * sx, y: 2.077 * sy))
        p.addCurve(to: CGPoint(x: 5.314 * sx, y: 1.565 * sy),
                    control1: CGPoint(x: 6.850 * sx, y: 0.979 * sy),
                    control2: CGPoint(x: 5.900 * sx, y: 0.979 * sy))
        p.addLine(to: CGPoint(x: 3.814 * sx, y: 3.065 * sy))
        p.addCurve(to: CGPoint(x: 3.814 * sx, y: 5.186 * sy),
                    control1: CGPoint(x: 3.229 * sx, y: 3.650 * sy),
                    control2: CGPoint(x: 3.229 * sx, y: 4.600 * sy))
        p.addCurve(to: CGPoint(x: 3.814 * sx, y: 5.982 * sy),
                    control1: CGPoint(x: 4.034 * sx, y: 5.405 * sy),
                    control2: CGPoint(x: 4.034 * sx, y: 5.762 * sy))
        p.addCurve(to: CGPoint(x: 3.018 * sx, y: 5.982 * sy),
                    control1: CGPoint(x: 3.595 * sx, y: 6.201 * sy),
                    control2: CGPoint(x: 3.238 * sx, y: 6.201 * sy))
        p.addCurve(to: CGPoint(x: 3.018 * sx, y: 2.269 * sy),
                    control1: CGPoint(x: 1.993 * sx, y: 4.956 * sy),
                    control2: CGPoint(x: 1.993 * sx, y: 3.294 * sy))
        p.addLine(to: CGPoint(x: 4.518 * sx, y: 0.769 * sy))
        p.closeSubpath()
        return p
    }
}

// MARK: - Top-rounded rectangle shape

struct TopRoundedRectangle: Shape {
    var radius: CGFloat

    func path(in rect: CGRect) -> Path {
        let r = min(radius, min(rect.width, rect.height) / 2)
        var path = Path()
        path.move(to: CGPoint(x: 0, y: rect.maxY))
        path.addLine(to: CGPoint(x: 0, y: r))
        path.addArc(
            center: CGPoint(x: r, y: r),
            radius: r,
            startAngle: .degrees(180),
            endAngle: .degrees(270),
            clockwise: false
        )
        path.addLine(to: CGPoint(x: rect.maxX - r, y: 0))
        path.addArc(
            center: CGPoint(x: rect.maxX - r, y: r),
            radius: r,
            startAngle: .degrees(270),
            endAngle: .degrees(0),
            clockwise: false
        )
        path.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY))
        path.closeSubpath()
        return path
    }
}

// MARK: - Card background shape with bottom notch

struct CardBackgroundShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 354
        let sy = rect.height / 172
        var p = Path()
        p.move(to: CGPoint(x: 0, y: 19*sy))
        p.addCurve(to: CGPoint(x: 19*sx, y: 0), control1: CGPoint(x: 0, y: 8.507*sy), control2: CGPoint(x: 8.507*sx, y: 0))
        p.addLine(to: CGPoint(x: 335*sx, y: 0))
        p.addCurve(to: CGPoint(x: 354*sx, y: 19*sy), control1: CGPoint(x: 345.493*sx, y: 0), control2: CGPoint(x: 354*sx, y: 8.507*sy))
        p.addLine(to: CGPoint(x: 354*sx, y: 153*sy))
        p.addCurve(to: CGPoint(x: 335*sx, y: 172*sy), control1: CGPoint(x: 354*sx, y: 163.493*sy), control2: CGPoint(x: 345.493*sx, y: 172*sy))
        p.addLine(to: CGPoint(x: 251.269*sx, y: 172*sy))
        p.addCurve(to: CGPoint(x: 238.983*sx, y: 159.714*sy), control1: CGPoint(x: 244.484*sx, y: 172*sy), control2: CGPoint(x: 238.983*sx, y: 166.5*sy))
        p.addCurve(to: CGPoint(x: 226.697*sx, y: 147.429*sy), control1: CGPoint(x: 238.983*sx, y: 152.929*sy), control2: CGPoint(x: 233.483*sx, y: 147.429*sy))
        p.addLine(to: CGPoint(x: 127.303*sx, y: 147.429*sy))
        p.addCurve(to: CGPoint(x: 115.017*sx, y: 159.714*sy), control1: CGPoint(x: 120.517*sx, y: 147.429*sy), control2: CGPoint(x: 115.017*sx, y: 152.929*sy))
        p.addCurve(to: CGPoint(x: 102.731*sx, y: 172*sy), control1: CGPoint(x: 115.017*sx, y: 166.5*sy), control2: CGPoint(x: 109.516*sx, y: 172*sy))
        p.addLine(to: CGPoint(x: 19*sx, y: 172*sy))
        p.addCurve(to: CGPoint(x: 0, y: 153*sy), control1: CGPoint(x: 8.507*sx, y: 172*sy), control2: CGPoint(x: 0, y: 163.493*sy))
        p.closeSubpath()
        return p
    }
}

// MARK: - Transaction Chip Icons

/// Download-2-Fill (Streamline Remix) — tray at the bottom with an arrow
/// pointing down into it (12x12 viewBox).
struct DepositTrayIconShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 12
        let sy = rect.height / 12
        var p = Path()
        // Tray
        p.move(to: CGPoint(x: 2*sx, y: 9.5*sy))
        p.addLine(to: CGPoint(x: 10*sx, y: 9.5*sy))
        p.addLine(to: CGPoint(x: 10*sx, y: 6*sy))
        p.addLine(to: CGPoint(x: 11*sx, y: 6*sy))
        p.addLine(to: CGPoint(x: 11*sx, y: 10*sy))
        p.addCurve(
            to: CGPoint(x: 10.5*sx, y: 10.5*sy),
            control1: CGPoint(x: 11*sx, y: 10.2761*sy),
            control2: CGPoint(x: 10.7761*sx, y: 10.5*sy)
        )
        p.addLine(to: CGPoint(x: 1.5*sx, y: 10.5*sy))
        p.addCurve(
            to: CGPoint(x: 1*sx, y: 10*sy),
            control1: CGPoint(x: 1.22386*sx, y: 10.5*sy),
            control2: CGPoint(x: 1*sx, y: 10.2761*sy)
        )
        p.addLine(to: CGPoint(x: 1*sx, y: 6*sy))
        p.addLine(to: CGPoint(x: 2*sx, y: 6*sy))
        p.closeSubpath()

        // Down arrow
        p.move(to: CGPoint(x: 7*sx, y: 4.5*sy))
        p.addLine(to: CGPoint(x: 9.5*sx, y: 4.5*sy))
        p.addLine(to: CGPoint(x: 6*sx, y: 8*sy))
        p.addLine(to: CGPoint(x: 2.5*sx, y: 4.5*sy))
        p.addLine(to: CGPoint(x: 5*sx, y: 4.5*sy))
        p.addLine(to: CGPoint(x: 5*sx, y: 1.5*sy))
        p.addLine(to: CGPoint(x: 7*sx, y: 1.5*sy))
        p.closeSubpath()
        return p
    }
}

/// Gift-Fill (Streamline Remix) — gift box with bow (18.3333x15.8333 viewBox).
/// Renders the silhouette of the box + bow plus the vertical ribbon, with the
/// two bow loops hollowed out. Uses even-odd fill rule on the consumer side.
struct GiftFillIconShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 18.3333
        let sy = rect.height / 15.8333
        var p = Path()

        // Outer outline: box + bow envelope (one continuous closed curve).
        p.move(to: CGPoint(x: 11.6667*sx, y: 0))
        p.addCurve(
            to: CGPoint(x: 15*sx, y: 3.33333*sy),
            control1: CGPoint(x: 13.5076*sx, y: 0),
            control2: CGPoint(x: 15*sx, y: 1.49238*sy)
        )
        p.addCurve(
            to: CGPoint(x: 14.5535*sx, y: 5.00092*sy),
            control1: CGPoint(x: 15*sx, y: 3.94086*sy),
            control2: CGPoint(x: 14.8374*sx, y: 4.51042*sy)
        )
        p.addLine(to: CGPoint(x: 18.3333*sx, y: 5*sy))
        p.addLine(to: CGPoint(x: 18.3333*sx, y: 6.66666*sy))
        p.addLine(to: CGPoint(x: 16.6667*sx, y: 6.66666*sy))
        p.addLine(to: CGPoint(x: 16.6667*sx, y: 15*sy))
        p.addCurve(
            to: CGPoint(x: 15.8333*sx, y: 15.8333*sy),
            control1: CGPoint(x: 16.6667*sx, y: 15.4602*sy),
            control2: CGPoint(x: 16.2936*sx, y: 15.8333*sy)
        )
        p.addLine(to: CGPoint(x: 2.5*sx, y: 15.8333*sy))
        p.addCurve(
            to: CGPoint(x: 1.66667*sx, y: 15*sy),
            control1: CGPoint(x: 2.03977*sx, y: 15.8333*sy),
            control2: CGPoint(x: 1.66667*sx, y: 15.4602*sy)
        )
        p.addLine(to: CGPoint(x: 1.66667*sx, y: 6.66666*sy))
        p.addLine(to: CGPoint(x: 0, y: 6.66666*sy))
        p.addLine(to: CGPoint(x: 0, y: 5*sy))
        p.addLine(to: CGPoint(x: 3.77981*sx, y: 5.00092*sy))
        p.addCurve(
            to: CGPoint(x: 3.33333*sx, y: 3.33333*sy),
            control1: CGPoint(x: 3.49587*sx, y: 4.51042*sy),
            control2: CGPoint(x: 3.33333*sx, y: 3.94086*sy)
        )
        p.addCurve(
            to: CGPoint(x: 6.66667*sx, y: 0),
            control1: CGPoint(x: 3.33333*sx, y: 1.49238*sy),
            control2: CGPoint(x: 4.82572*sx, y: 0)
        )
        p.addCurve(
            to: CGPoint(x: 9.16743*sx, y: 1.12938*sy),
            control1: CGPoint(x: 7.66268*sx, y: 0),
            control2: CGPoint(x: 8.55668*sx, y: 0.436842*sy)
        )
        p.addCurve(
            to: CGPoint(x: 11.6667*sx, y: 0),
            control1: CGPoint(x: 9.77668*sx, y: 0.436842*sy),
            control2: CGPoint(x: 10.6707*sx, y: 0)
        )
        p.closeSubpath()

        // Vertical ribbon strip down the front of the box.
        p.move(to: CGPoint(x: 10*sx, y: 6.66666*sy))
        p.addLine(to: CGPoint(x: 8.33335*sx, y: 6.66666*sy))
        p.addLine(to: CGPoint(x: 8.33335*sx, y: 15*sy))
        p.addLine(to: CGPoint(x: 10*sx, y: 15*sy))
        p.closeSubpath()

        // Left bow loop hole (rendered as a hole via even-odd fill).
        p.move(to: CGPoint(x: 6.66667*sx, y: 1.66667*sy))
        p.addCurve(
            to: CGPoint(x: 5*sx, y: 3.33333*sy),
            control1: CGPoint(x: 5.74619*sx, y: 1.66667*sy),
            control2: CGPoint(x: 5*sx, y: 2.41286*sy)
        )
        p.addCurve(
            to: CGPoint(x: 6.54228*sx, y: 4.99543*sy),
            control1: CGPoint(x: 5*sx, y: 4.21197*sy),
            control2: CGPoint(x: 5.6799*sx, y: 4.9318*sy)
        )
        p.addLine(to: CGPoint(x: 6.66667*sx, y: 5*sy))
        p.addLine(to: CGPoint(x: 8.33335*sx, y: 5*sy))
        p.addLine(to: CGPoint(x: 8.33335*sx, y: 3.33333*sy))
        p.addCurve(
            to: CGPoint(x: 6.91898*sx, y: 1.68564*sy),
            control1: CGPoint(x: 8.33335*sx, y: 2.49862*sy),
            control2: CGPoint(x: 7.71977*sx, y: 1.80724*sy)
        )
        p.addLine(to: CGPoint(x: 6.79106*sx, y: 1.67123*sy))
        p.addLine(to: CGPoint(x: 6.66667*sx, y: 1.66667*sy))
        p.closeSubpath()

        // Right bow loop hole.
        p.move(to: CGPoint(x: 11.6667*sx, y: 1.66667*sy))
        p.addCurve(
            to: CGPoint(x: 10.0046*sx, y: 3.20895*sy),
            control1: CGPoint(x: 10.788*sx, y: 1.66667*sy),
            control2: CGPoint(x: 10.0682*sx, y: 2.34657*sy)
        )
        p.addLine(to: CGPoint(x: 10*sx, y: 3.33333*sy))
        p.addLine(to: CGPoint(x: 10*sx, y: 5*sy))
        p.addLine(to: CGPoint(x: 11.6667*sx, y: 5*sy))
        p.addCurve(
            to: CGPoint(x: 13.3288*sx, y: 3.45772*sy),
            control1: CGPoint(x: 12.5453*sx, y: 5*sy),
            control2: CGPoint(x: 13.2651*sx, y: 4.3201*sy)
        )
        p.addLine(to: CGPoint(x: 13.3333*sx, y: 3.33333*sy))
        p.addCurve(
            to: CGPoint(x: 11.6667*sx, y: 1.66667*sy),
            control1: CGPoint(x: 13.3333*sx, y: 2.41286*sy),
            control2: CGPoint(x: 12.5872*sx, y: 1.66667*sy)
        )
        p.closeSubpath()

        return p
    }
}

/// Two-link chain icon (19.6569x19.6568 viewBox) — used on the "Payment link" card.
/// Three subpaths: top-right ring arm, bottom-left ring arm, diagonal connector.
struct ChainLinkIconShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 19.6569
        let sy = rect.height / 19.6568
        var p = Path()

        // Top-right ring arm
        p.move(to: CGPoint(x: 16.1924*sx, y: 13.3639*sy))
        p.addLine(to: CGPoint(x: 14.7782*sx, y: 11.9497*sy))
        p.addLine(to: CGPoint(x: 16.1924*sx, y: 10.5355*sy))
        p.addCurve(
            to: CGPoint(x: 16.1924*sx, y: 3.46447*sy),
            control1: CGPoint(x: 18.145*sx, y: 8.58293*sy),
            control2: CGPoint(x: 18.145*sx, y: 5.41709*sy)
        )
        p.addCurve(
            to: CGPoint(x: 9.12131*sx, y: 3.46447*sy),
            control1: CGPoint(x: 14.2398*sx, y: 1.51184*sy),
            control2: CGPoint(x: 11.0739*sx, y: 1.51184*sy)
        )
        p.addLine(to: CGPoint(x: 7.7071*sx, y: 4.87868*sy))
        p.addLine(to: CGPoint(x: 6.29289*sx, y: 3.46447*sy))
        p.addLine(to: CGPoint(x: 7.7071*sx, y: 2.05025*sy))
        p.addCurve(
            to: CGPoint(x: 17.6066*sx, y: 2.05025*sy),
            control1: CGPoint(x: 10.4408*sx, y: -0.683417*sy),
            control2: CGPoint(x: 14.8729*sx, y: -0.683417*sy)
        )
        p.addCurve(
            to: CGPoint(x: 17.6066*sx, y: 11.9497*sy),
            control1: CGPoint(x: 20.3403*sx, y: 4.78392*sy),
            control2: CGPoint(x: 20.3403*sx, y: 9.21603*sy)
        )
        p.addLine(to: CGPoint(x: 16.1924*sx, y: 13.3639*sy))
        p.closeSubpath()

        // Bottom-left ring arm
        p.move(to: CGPoint(x: 13.3639*sx, y: 16.1924*sy))
        p.addLine(to: CGPoint(x: 11.9497*sx, y: 17.6066*sy))
        p.addCurve(
            to: CGPoint(x: 2.05025*sx, y: 17.6066*sy),
            control1: CGPoint(x: 9.21611*sx, y: 20.3402*sy),
            control2: CGPoint(x: 4.78392*sx, y: 20.3402*sy)
        )
        p.addCurve(
            to: CGPoint(x: 2.05025*sx, y: 7.70711*sy),
            control1: CGPoint(x: -0.683417*sx, y: 14.8729*sy),
            control2: CGPoint(x: -0.683417*sx, y: 10.4407*sy)
        )
        p.addLine(to: CGPoint(x: 3.46446*sx, y: 6.29289*sy))
        p.addLine(to: CGPoint(x: 4.87868*sx, y: 7.70711*sy))
        p.addLine(to: CGPoint(x: 3.46446*sx, y: 9.12133*sy))
        p.addCurve(
            to: CGPoint(x: 3.46446*sx, y: 16.1924*sy),
            control1: CGPoint(x: 1.51184*sx, y: 11.0739*sy),
            control2: CGPoint(x: 1.51184*sx, y: 14.2397*sy)
        )
        p.addCurve(
            to: CGPoint(x: 10.5355*sx, y: 16.1924*sy),
            control1: CGPoint(x: 5.41708*sx, y: 18.145*sy),
            control2: CGPoint(x: 8.58291*sx, y: 18.145*sy)
        )
        p.addLine(to: CGPoint(x: 11.9497*sx, y: 14.7781*sy))
        p.addLine(to: CGPoint(x: 13.3639*sx, y: 16.1924*sy))
        p.closeSubpath()

        // Diagonal connector
        p.move(to: CGPoint(x: 12.6568*sx, y: 5.58579*sy))
        p.addLine(to: CGPoint(x: 14.0711*sx, y: 7*sy))
        p.addLine(to: CGPoint(x: 7*sx, y: 14.071*sy))
        p.addLine(to: CGPoint(x: 5.58578*sx, y: 12.6568*sy))
        p.addLine(to: CGPoint(x: 12.6568*sx, y: 5.58579*sy))
        p.closeSubpath()

        return p
    }
}

/// Filled bank/columned-building icon (16.6667x16.6667 viewBox) — used on
/// the "Bank Transfer" coming-soon card. Base bar + 4 columns + roof
/// trapezoid + small windowed circle (rendered as a hole via eoFill).
struct BankFillIconShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 16.6667
        let sy = rect.height / 16.6667
        var p = Path()

        // Base bar
        p.move(to: CGPoint(x: 0, y: 15*sy))
        p.addLine(to: CGPoint(x: 16.6667*sx, y: 15*sy))
        p.addLine(to: CGPoint(x: 16.6667*sx, y: 16.6667*sy))
        p.addLine(to: CGPoint(x: 0, y: 16.6667*sy))
        p.addLine(to: CGPoint(x: 0, y: 15*sy))
        p.closeSubpath()

        // Column 1
        p.move(to: CGPoint(x: 1.66667*sx, y: 8.33333*sy))
        p.addLine(to: CGPoint(x: 3.33333*sx, y: 8.33333*sy))
        p.addLine(to: CGPoint(x: 3.33333*sx, y: 14.1667*sy))
        p.addLine(to: CGPoint(x: 1.66667*sx, y: 14.1667*sy))
        p.addLine(to: CGPoint(x: 1.66667*sx, y: 8.33333*sy))
        p.closeSubpath()

        // Column 2
        p.move(to: CGPoint(x: 5.83333*sx, y: 8.33333*sy))
        p.addLine(to: CGPoint(x: 7.5*sx, y: 8.33333*sy))
        p.addLine(to: CGPoint(x: 7.5*sx, y: 14.1667*sy))
        p.addLine(to: CGPoint(x: 5.83333*sx, y: 14.1667*sy))
        p.addLine(to: CGPoint(x: 5.83333*sx, y: 8.33333*sy))
        p.closeSubpath()

        // Column 3
        p.move(to: CGPoint(x: 9.16667*sx, y: 8.33333*sy))
        p.addLine(to: CGPoint(x: 10.8333*sx, y: 8.33333*sy))
        p.addLine(to: CGPoint(x: 10.8333*sx, y: 14.1667*sy))
        p.addLine(to: CGPoint(x: 9.16667*sx, y: 14.1667*sy))
        p.addLine(to: CGPoint(x: 9.16667*sx, y: 8.33333*sy))
        p.closeSubpath()

        // Column 4
        p.move(to: CGPoint(x: 13.3333*sx, y: 8.33333*sy))
        p.addLine(to: CGPoint(x: 15*sx, y: 8.33333*sy))
        p.addLine(to: CGPoint(x: 15*sx, y: 14.1667*sy))
        p.addLine(to: CGPoint(x: 13.3333*sx, y: 14.1667*sy))
        p.addLine(to: CGPoint(x: 13.3333*sx, y: 8.33333*sy))
        p.closeSubpath()

        // Roof trapezoid
        p.move(to: CGPoint(x: 0, y: 4.16667*sy))
        p.addLine(to: CGPoint(x: 8.33333*sx, y: 0))
        p.addLine(to: CGPoint(x: 16.6667*sx, y: 4.16667*sy))
        p.addLine(to: CGPoint(x: 16.6667*sx, y: 7.5*sy))
        p.addLine(to: CGPoint(x: 0, y: 7.5*sy))
        p.addLine(to: CGPoint(x: 0, y: 4.16667*sy))
        p.closeSubpath()

        // Small circular window on the pediment (eoFill turns this into a hole)
        p.move(to: CGPoint(x: 8.33333*sx, y: 5*sy))
        p.addCurve(
            to: CGPoint(x: 9.16667*sx, y: 4.16667*sy),
            control1: CGPoint(x: 8.79358*sx, y: 5*sy),
            control2: CGPoint(x: 9.16667*sx, y: 4.6269*sy)
        )
        p.addCurve(
            to: CGPoint(x: 8.33333*sx, y: 3.33333*sy),
            control1: CGPoint(x: 9.16667*sx, y: 3.70643*sy),
            control2: CGPoint(x: 8.79358*sx, y: 3.33333*sy)
        )
        p.addCurve(
            to: CGPoint(x: 7.5*sx, y: 4.16667*sy),
            control1: CGPoint(x: 7.87308*sx, y: 3.33333*sy),
            control2: CGPoint(x: 7.5*sx, y: 3.70643*sy)
        )
        p.addCurve(
            to: CGPoint(x: 8.33333*sx, y: 5*sy),
            control1: CGPoint(x: 7.5*sx, y: 4.6269*sy),
            control2: CGPoint(x: 7.87308*sx, y: 5*sy)
        )
        p.closeSubpath()

        return p
    }
}

/// Outlined envelope/mail icon (20x18 viewBox) — used on the "Pay to email"
/// coming-soon card. Outer rounded rect + inner V-flap cutout (eoFill).
struct MailLineIconShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 20
        let sy = rect.height / 18
        var p = Path()

        // Outer rounded rectangle (envelope outline)
        p.move(to: CGPoint(x: 1*sx, y: 0))
        p.addLine(to: CGPoint(x: 19*sx, y: 0))
        p.addCurve(
            to: CGPoint(x: 20*sx, y: 1*sy),
            control1: CGPoint(x: 19.5523*sx, y: 0),
            control2: CGPoint(x: 20*sx, y: 0.44772*sy)
        )
        p.addLine(to: CGPoint(x: 20*sx, y: 17*sy))
        p.addCurve(
            to: CGPoint(x: 19*sx, y: 18*sy),
            control1: CGPoint(x: 20*sx, y: 17.5523*sy),
            control2: CGPoint(x: 19.5523*sx, y: 18*sy)
        )
        p.addLine(to: CGPoint(x: 1*sx, y: 18*sy))
        p.addCurve(
            to: CGPoint(x: 0, y: 17*sy),
            control1: CGPoint(x: 0.44772*sx, y: 18*sy),
            control2: CGPoint(x: 0, y: 17.5523*sy)
        )
        p.addLine(to: CGPoint(x: 0, y: 1*sy))
        p.addCurve(
            to: CGPoint(x: 1*sx, y: 0),
            control1: CGPoint(x: 0, y: 0.44772*sy),
            control2: CGPoint(x: 0.44772*sx, y: 0)
        )
        p.closeSubpath()

        // Inner cutout — V-shape under the flap that defines the body interior
        p.move(to: CGPoint(x: 18*sx, y: 4.23792*sy))
        p.addLine(to: CGPoint(x: 10.0718*sx, y: 11.338*sy))
        p.addLine(to: CGPoint(x: 2*sx, y: 4.21594*sy))
        p.addLine(to: CGPoint(x: 2*sx, y: 16*sy))
        p.addLine(to: CGPoint(x: 18*sx, y: 16*sy))
        p.addLine(to: CGPoint(x: 18*sx, y: 4.23792*sy))
        p.closeSubpath()

        // Top flap V (cuts the seam down to the contents)
        p.move(to: CGPoint(x: 2.51146*sx, y: 2*sy))
        p.addLine(to: CGPoint(x: 10.0619*sx, y: 8.662*sy))
        p.addLine(to: CGPoint(x: 17.501*sx, y: 2*sy))
        p.addLine(to: CGPoint(x: 2.51146*sx, y: 2*sy))
        p.closeSubpath()

        return p
    }
}

/// Single filled chevron pointing right (4.74986x7.99986 viewBox).
struct ChevronRightIconShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 4.74986
        let sy = rect.height / 7.99986
        var p = Path()

        p.move(to: CGPoint(x: 0.21967*sx, y: 0.21967*sy))
        p.addCurve(
            to: CGPoint(x: 1.28022*sx, y: 0.21967*sy),
            control1: CGPoint(x: 0.512563*sx, y: -0.0732233*sy),
            control2: CGPoint(x: 0.987324*sx, y: -0.0732233*sy)
        )
        p.addLine(to: CGPoint(x: 4.53022*sx, y: 3.46967*sy))
        p.addCurve(
            to: CGPoint(x: 4.53022*sx, y: 4.53022*sy),
            control1: CGPoint(x: 4.82305*sx, y: 3.76257*sy),
            control2: CGPoint(x: 4.82309*sx, y: 4.23734*sy)
        )
        p.addLine(to: CGPoint(x: 1.28022*sx, y: 7.78022*sy))
        p.addCurve(
            to: CGPoint(x: 0.21967*sx, y: 7.78022*sy),
            control1: CGPoint(x: 0.987342*sx, y: 8.07309*sy),
            control2: CGPoint(x: 0.512568*sx, y: 8.07305*sy)
        )
        p.addCurve(
            to: CGPoint(x: 0.21967*sx, y: 6.71967*sy),
            control1: CGPoint(x: -0.0732233*sx, y: 7.48732*sy),
            control2: CGPoint(x: -0.0732233*sx, y: 7.01256*sy)
        )
        p.addLine(to: CGPoint(x: 2.9394*sx, y: 3.99994*sy))
        p.addLine(to: CGPoint(x: 0.21967*sx, y: 1.28022*sy))
        p.addCurve(
            to: CGPoint(x: 0.21967*sx, y: 0.21967*sy),
            control1: CGPoint(x: -0.0732233*sx, y: 0.987324*sy),
            control2: CGPoint(x: -0.0732233*sx, y: 0.512563*sy)
        )
        p.closeSubpath()

        return p
    }
}

/// Upload-2-Fill (Streamline Remix) — tray at the bottom with an arrow
/// pointing up out of it (12x12 viewBox).
struct WithdrawTrayIconShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 12
        let sy = rect.height / 12
        var p = Path()
        // Tray (same outline as Download-2-Fill)
        p.move(to: CGPoint(x: 2*sx, y: 9.5*sy))
        p.addLine(to: CGPoint(x: 10*sx, y: 9.5*sy))
        p.addLine(to: CGPoint(x: 10*sx, y: 6*sy))
        p.addLine(to: CGPoint(x: 11*sx, y: 6*sy))
        p.addLine(to: CGPoint(x: 11*sx, y: 10*sy))
        p.addCurve(
            to: CGPoint(x: 10.5*sx, y: 10.5*sy),
            control1: CGPoint(x: 11*sx, y: 10.2762*sy),
            control2: CGPoint(x: 10.7761*sx, y: 10.5*sy)
        )
        p.addLine(to: CGPoint(x: 1.5*sx, y: 10.5*sy))
        p.addCurve(
            to: CGPoint(x: 1*sx, y: 10*sy),
            control1: CGPoint(x: 1.22386*sx, y: 10.5*sy),
            control2: CGPoint(x: 1*sx, y: 10.2762*sy)
        )
        p.addLine(to: CGPoint(x: 1*sx, y: 6*sy))
        p.addLine(to: CGPoint(x: 2*sx, y: 6*sy))
        p.closeSubpath()

        // Up arrow
        p.move(to: CGPoint(x: 7*sx, y: 4.5*sy))
        p.addLine(to: CGPoint(x: 7*sx, y: 7.5*sy))
        p.addLine(to: CGPoint(x: 5*sx, y: 7.5*sy))
        p.addLine(to: CGPoint(x: 5*sx, y: 4.5*sy))
        p.addLine(to: CGPoint(x: 2.5*sx, y: 4.5*sy))
        p.addLine(to: CGPoint(x: 6*sx, y: 1*sy))
        p.addLine(to: CGPoint(x: 9.5*sx, y: 4.5*sy))
        p.closeSubpath()
        return p
    }
}
