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

/// Eye-Fill (Streamline Remix) — almond eye outline with a hollow iris ring
/// and a solid pupil (24x24 viewBox). Three subpaths whose winding directions
/// (almond CW, iris-ring CCW → hole, pupil CW → solid) produce the ring+pupil
/// look under the default non-zero fill rule. Used by the balance visibility
/// toggle. The glyph spans x 1.181–22.819, y 3–21 — matching the Figma node's
/// 4.92%×12.5% inset.
struct EyeFillIconShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 24
        let sy = rect.height / 24
        func pt(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: x*sx, y: y*sy) }
        var p = Path()

        // Outer almond (clockwise).
        p.move(to: pt(12, 3))
        p.addCurve(to: pt(22.819, 12), control1: pt(17.392, 3), control2: pt(21.878, 6.88))
        p.addCurve(to: pt(12, 21), control1: pt(21.879, 17.12), control2: pt(17.392, 21))
        p.addCurve(to: pt(1.181, 12), control1: pt(6.608, 21), control2: pt(2.122, 17.12))
        p.addCurve(to: pt(12, 3), control1: pt(2.121, 6.88), control2: pt(6.608, 3))
        p.closeSubpath()

        // Iris ring, radius 5 (counter-clockwise → punches a hole).
        p.move(to: pt(12, 17))
        p.addCurve(to: pt(17, 12), control1: pt(14.761, 17), control2: pt(17, 14.761))
        p.addCurve(to: pt(12, 7), control1: pt(17, 9.239), control2: pt(14.761, 7))
        p.addCurve(to: pt(7, 12), control1: pt(9.239, 7), control2: pt(7, 9.239))
        p.addCurve(to: pt(12, 17), control1: pt(7, 14.761), control2: pt(9.239, 17))
        p.closeSubpath()

        // Pupil, radius 3 (clockwise → fills back in).
        p.move(to: pt(12, 15))
        p.addCurve(to: pt(9, 12), control1: pt(10.343, 15), control2: pt(9, 13.657))
        p.addCurve(to: pt(12, 9), control1: pt(9, 10.343), control2: pt(10.343, 9))
        p.addCurve(to: pt(15, 12), control1: pt(13.657, 9), control2: pt(15, 10.343))
        p.addCurve(to: pt(12, 15), control1: pt(15, 13.657), control2: pt(13.657, 15))
        p.closeSubpath()

        return p
    }
}

/// Diagonal strike-through line (top-left → bottom-right) in a 24x24 viewBox,
/// matching the slash direction of Remix `eye-off`. Stroked by the consumer —
/// the balance toggle pairs it with `EyeFillIconShape` for the hidden state.
struct EyeSlashLineShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 24
        let sy = rect.height / 24
        var p = Path()
        p.move(to: CGPoint(x: 3.5*sx, y: 3.5*sy))
        p.addLine(to: CGPoint(x: 20.5*sx, y: 20.5*sy))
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

/// Receive (download) arrow icon — exact Figma vector (frame 1 "Receive" tab,
/// node 7074:18061). A vertical stem with a downward chevron. Source path lives
/// in Figma's 24x24 box; its natural bounds (15.556 x 16) are normalized here so
/// the glyph fills whatever frame it's given.
struct ReceiveIconShape: Shape {
    func path(in rect: CGRect) -> Path {
        let minX: CGFloat = 4.22192
        let minY: CGFloat = 4
        let sx = rect.width / 15.55638  // 19.7783 - 4.22192
        let sy = rect.height / 16       // 20 - 4
        func pt(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
            CGPoint(x: rect.minX + (x - minX) * sx, y: rect.minY + (y - minY) * sy)
        }
        var p = Path()
        p.move(to: pt(13.0001, 16.1716))
        p.addLine(to: pt(18.3641, 10.8076))
        p.addLine(to: pt(19.7783, 12.2218))
        p.addLine(to: pt(12.0001, 20))
        p.addLine(to: pt(4.22192, 12.2218))
        p.addLine(to: pt(5.63614, 10.8076))
        p.addLine(to: pt(11.0001, 16.1716))
        p.addLine(to: pt(11.0001, 4))
        p.addLine(to: pt(13.0001, 4))
        p.addLine(to: pt(13.0001, 16.1716))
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

// MARK: - Security section icons (Streamline Remix)

/// Streamline Remix Admin-Fill (24x24) — person silhouette + small shield lock.
/// 4 subpaths: body, head, lock body, lock-shackle cutout. eoFill renders the
/// shackle as a hole.
struct AdminFillIconShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 24
        let sy = rect.height / 24
        var p = Path()

        // Body
        p.move(to: CGPoint(x: 12*sx, y: 14*sy))
        p.addLine(to: CGPoint(x: 12*sx, y: 22*sy))
        p.addLine(to: CGPoint(x: 4*sx, y: 22*sy))
        p.addCurve(
            to: CGPoint(x: 12*sx, y: 14*sy),
            control1: CGPoint(x: 4*sx, y: 17.5817*sy),
            control2: CGPoint(x: 7.58172*sx, y: 14*sy)
        )
        p.closeSubpath()

        // Head
        p.move(to: CGPoint(x: 12*sx, y: 13*sy))
        p.addCurve(
            to: CGPoint(x: 6*sx, y: 7*sy),
            control1: CGPoint(x: 8.685*sx, y: 13*sy),
            control2: CGPoint(x: 6*sx, y: 10.315*sy)
        )
        p.addCurve(
            to: CGPoint(x: 12*sx, y: 1*sy),
            control1: CGPoint(x: 6*sx, y: 3.685*sy),
            control2: CGPoint(x: 8.685*sx, y: 1*sy)
        )
        p.addCurve(
            to: CGPoint(x: 18*sx, y: 7*sy),
            control1: CGPoint(x: 15.315*sx, y: 1*sy),
            control2: CGPoint(x: 18*sx, y: 3.685*sy)
        )
        p.addCurve(
            to: CGPoint(x: 12*sx, y: 13*sy),
            control1: CGPoint(x: 18*sx, y: 10.315*sy),
            control2: CGPoint(x: 15.315*sx, y: 13*sy)
        )
        p.closeSubpath()

        // Lock body
        p.move(to: CGPoint(x: 21*sx, y: 17*sy))
        p.addLine(to: CGPoint(x: 22*sx, y: 17*sy))
        p.addLine(to: CGPoint(x: 22*sx, y: 22*sy))
        p.addLine(to: CGPoint(x: 14*sx, y: 22*sy))
        p.addLine(to: CGPoint(x: 14*sx, y: 17*sy))
        p.addLine(to: CGPoint(x: 15*sx, y: 17*sy))
        p.addLine(to: CGPoint(x: 15*sx, y: 16*sy))
        p.addCurve(
            to: CGPoint(x: 18*sx, y: 13*sy),
            control1: CGPoint(x: 15*sx, y: 14.3431*sy),
            control2: CGPoint(x: 16.3431*sx, y: 13*sy)
        )
        p.addCurve(
            to: CGPoint(x: 21*sx, y: 16*sy),
            control1: CGPoint(x: 19.6569*sx, y: 13*sy),
            control2: CGPoint(x: 21*sx, y: 14.3431*sy)
        )
        p.addLine(to: CGPoint(x: 21*sx, y: 17*sy))
        p.closeSubpath()

        // Shackle cutout (eoFill hole)
        p.move(to: CGPoint(x: 19*sx, y: 17*sy))
        p.addLine(to: CGPoint(x: 19*sx, y: 16*sy))
        p.addCurve(
            to: CGPoint(x: 18*sx, y: 15*sy),
            control1: CGPoint(x: 19*sx, y: 15.4477*sy),
            control2: CGPoint(x: 18.5523*sx, y: 15*sy)
        )
        p.addCurve(
            to: CGPoint(x: 17*sx, y: 16*sy),
            control1: CGPoint(x: 17.4477*sx, y: 15*sy),
            control2: CGPoint(x: 17*sx, y: 15.4477*sy)
        )
        p.addLine(to: CGPoint(x: 17*sx, y: 17*sy))
        p.addLine(to: CGPoint(x: 19*sx, y: 17*sy))
        p.closeSubpath()

        return p
    }
}

/// Streamline Remix Mail-Fill (24x24) — envelope with V flap line.
/// eoFill renders the inner V as a cutout.
struct MailFillIconShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 24
        let sy = rect.height / 24
        var p = Path()

        // Outer rounded envelope
        p.move(to: CGPoint(x: 3*sx, y: 3*sy))
        p.addLine(to: CGPoint(x: 21*sx, y: 3*sy))
        p.addCurve(
            to: CGPoint(x: 22*sx, y: 4*sy),
            control1: CGPoint(x: 21.5523*sx, y: 3*sy),
            control2: CGPoint(x: 22*sx, y: 3.44772*sy)
        )
        p.addLine(to: CGPoint(x: 22*sx, y: 20*sy))
        p.addCurve(
            to: CGPoint(x: 21*sx, y: 21*sy),
            control1: CGPoint(x: 22*sx, y: 20.5523*sy),
            control2: CGPoint(x: 21.5523*sx, y: 21*sy)
        )
        p.addLine(to: CGPoint(x: 3*sx, y: 21*sy))
        p.addCurve(
            to: CGPoint(x: 2*sx, y: 20*sy),
            control1: CGPoint(x: 2.44772*sx, y: 21*sy),
            control2: CGPoint(x: 2*sx, y: 20.5523*sy)
        )
        p.addLine(to: CGPoint(x: 2*sx, y: 4*sy))
        p.addCurve(
            to: CGPoint(x: 3*sx, y: 3*sy),
            control1: CGPoint(x: 2*sx, y: 3.44772*sy),
            control2: CGPoint(x: 2.44772*sx, y: 3*sy)
        )
        p.closeSubpath()

        // Inner V flap (eoFill cutout)
        p.move(to: CGPoint(x: 12.0606*sx, y: 11.6829*sy))
        p.addLine(to: CGPoint(x: 5.64722*sx, y: 6.2377*sy))
        p.addLine(to: CGPoint(x: 4.35278*sx, y: 7.7623*sy))
        p.addLine(to: CGPoint(x: 12.0731*sx, y: 14.3171*sy))
        p.addLine(to: CGPoint(x: 19.6544*sx, y: 7.75616*sy))
        p.addLine(to: CGPoint(x: 18.3456*sx, y: 6.24384*sy))
        p.addLine(to: CGPoint(x: 12.0606*sx, y: 11.6829*sy))
        p.closeSubpath()

        return p
    }
}

/// Streamline Remix Fingerprint-Fill (24x24) — concentric U-curves.
/// 5 subpaths, all closed; non-zero fill leaves a layered fingerprint look.
struct FingerprintFillIconShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 24
        let sy = rect.height / 24
        var p = Path()

        // Innermost top cap
        p.move(to: CGPoint(x: 17.0003*sx, y: 13*sy))
        p.addLine(to: CGPoint(x: 17.0003*sx, y: 14*sy))
        p.addCurve(
            to: CGPoint(x: 15.0853*sx, y: 21.8455*sy),
            control1: CGPoint(x: 17.0003*sx, y: 16.7696*sy),
            control2: CGPoint(x: 16.3364*sx, y: 19.445*sy)
        )
        p.addLine(to: CGPoint(x: 14.8585*sx, y: 22.2663*sy))
        p.addLine(to: CGPoint(x: 13.1116*sx, y: 21.2924*sy))
        p.addCurve(
            to: CGPoint(x: 14.9935*sx, y: 14.4559*sy),
            control1: CGPoint(x: 14.2716*sx, y: 19.2115*sy),
            control2: CGPoint(x: 14.9211*sx, y: 16.8817*sy)
        )
        p.addLine(to: CGPoint(x: 15.0003*sx, y: 14*sy))
        p.addLine(to: CGPoint(x: 15.0003*sx, y: 13*sy))
        p.addLine(to: CGPoint(x: 17.0003*sx, y: 13*sy))
        p.closeSubpath()

        // Innermost ring with stem
        p.move(to: CGPoint(x: 11.0003*sx, y: 10*sy))
        p.addLine(to: CGPoint(x: 13.0003*sx, y: 10*sy))
        p.addLine(to: CGPoint(x: 13.0003*sx, y: 14*sy))
        p.addLine(to: CGPoint(x: 12.9948*sx, y: 14.3787*sy))
        p.addCurve(
            to: CGPoint(x: 10.3038*sx, y: 21.928*sy),
            control1: CGPoint(x: 12.9153*sx, y: 17.1495*sy),
            control2: CGPoint(x: 11.9645*sx, y: 19.7731*sy)
        )
        p.addLine(to: CGPoint(x: 10.073*sx, y: 22.2189*sy))
        p.addLine(to: CGPoint(x: 8.52406*sx, y: 20.9536*sy))
        p.addCurve(
            to: CGPoint(x: 10.9943*sx, y: 14.3663*sy),
            control1: CGPoint(x: 10.0408*sx, y: 19.0969*sy),
            control2: CGPoint(x: 10.9145*sx, y: 16.8017*sy)
        )
        p.addLine(to: CGPoint(x: 11.0003*sx, y: 14*sy))
        p.addLine(to: CGPoint(x: 11.0003*sx, y: 10*sy))
        p.closeSubpath()

        // Middle ring
        p.move(to: CGPoint(x: 12.0003*sx, y: 6*sy))
        p.addCurve(
            to: CGPoint(x: 17.0003*sx, y: 11*sy),
            control1: CGPoint(x: 14.7617*sx, y: 6*sy),
            control2: CGPoint(x: 17.0003*sx, y: 8.23858*sy)
        )
        p.addLine(to: CGPoint(x: 15.0003*sx, y: 11*sy))
        p.addCurve(
            to: CGPoint(x: 12.0003*sx, y: 8*sy),
            control1: CGPoint(x: 15.0003*sx, y: 9.34315*sy),
            control2: CGPoint(x: 13.6571*sx, y: 8*sy)
        )
        p.addCurve(
            to: CGPoint(x: 9.00025*sx, y: 11*sy),
            control1: CGPoint(x: 10.3434*sx, y: 8*sy),
            control2: CGPoint(x: 9.00025*sx, y: 9.34315*sy)
        )
        p.addLine(to: CGPoint(x: 9.00025*sx, y: 14*sy))
        p.addCurve(
            to: CGPoint(x: 6.72928*sx, y: 19.9768*sy),
            control1: CGPoint(x: 9.00025*sx, y: 16.2354*sy),
            control2: CGPoint(x: 8.1806*sx, y: 18.3444*sy)
        )
        p.addLine(to: CGPoint(x: 6.51767*sx, y: 20.2067*sy))
        p.addLine(to: CGPoint(x: 5.06955*sx, y: 18.8273*sy))
        p.addCurve(
            to: CGPoint(x: 6.99381*sx, y: 14.3027*sy),
            control1: CGPoint(x: 6.23328*sx, y: 17.6056*sy),
            control2: CGPoint(x: 6.92099*sx, y: 16.0118*sy)
        )
        p.addLine(to: CGPoint(x: 7.00025*sx, y: 14*sy))
        p.addLine(to: CGPoint(x: 7.00025*sx, y: 11*sy))
        p.addCurve(
            to: CGPoint(x: 12.0003*sx, y: 6*sy),
            control1: CGPoint(x: 7.00025*sx, y: 8.23858*sy),
            control2: CGPoint(x: 9.23883*sx, y: 6*sy)
        )
        p.closeSubpath()

        // Outer ring
        p.move(to: CGPoint(x: 12.0003*sx, y: 2*sy))
        p.addCurve(
            to: CGPoint(x: 21.0003*sx, y: 11*sy),
            control1: CGPoint(x: 16.9708*sx, y: 2*sy),
            control2: CGPoint(x: 21.0003*sx, y: 6.02944*sy)
        )
        p.addLine(to: CGPoint(x: 21.0003*sx, y: 14*sy))
        p.addCurve(
            to: CGPoint(x: 20.4035*sx, y: 18.9903*sy),
            control1: CGPoint(x: 21.0003*sx, y: 15.6979*sy),
            control2: CGPoint(x: 20.7985*sx, y: 17.3699*sy)
        )
        p.addLine(to: CGPoint(x: 20.2647*sx, y: 19.5285*sy))
        p.addLine(to: CGPoint(x: 18.3349*sx, y: 19.0032*sy))
        p.addCurve(
            to: CGPoint(x: 18.9919*sx, y: 14.5684*sy),
            control1: CGPoint(x: 18.726*sx, y: 17.5662*sy),
            control2: CGPoint(x: 18.9475*sx, y: 16.0808*sy)
        )
        p.addLine(to: CGPoint(x: 19.0003*sx, y: 14*sy))
        p.addLine(to: CGPoint(x: 19.0003*sx, y: 11*sy))
        p.addCurve(
            to: CGPoint(x: 12.0003*sx, y: 4*sy),
            control1: CGPoint(x: 19.0003*sx, y: 7.13401*sy),
            control2: CGPoint(x: 15.8662*sx, y: 4*sy)
        )
        p.addCurve(
            to: CGPoint(x: 7.80805*sx, y: 5.39364*sy),
            control1: CGPoint(x: 10.4279*sx, y: 4*sy),
            control2: CGPoint(x: 8.97663*sx, y: 4.51841*sy)
        )
        p.addLine(to: CGPoint(x: 6.38308*sx, y: 3.96769*sy))
        p.addCurve(
            to: CGPoint(x: 12.0003*sx, y: 2*sy),
            control1: CGPoint(x: 7.92267*sx, y: 2.73631*sy),
            control2: CGPoint(x: 9.87547*sx, y: 2*sy)
        )
        p.closeSubpath()

        // Leftmost (bottom-left) curve
        p.move(to: CGPoint(x: 4.96794*sx, y: 5.38282*sy))
        p.addLine(to: CGPoint(x: 6.39389*sx, y: 6.8078*sy))
        p.addCurve(
            to: CGPoint(x: 5.00431*sx, y: 10.7593*sy),
            control1: CGPoint(x: 5.5635*sx, y: 7.91652*sy),
            control2: CGPoint(x: 5.0543*sx, y: 9.27971*sy)
        )
        p.addLine(to: CGPoint(x: 4.99961*sx, y: 10.999*sy))
        p.addLine(to: CGPoint(x: 5.00378*sx, y: 13*sy))
        p.addCurve(
            to: CGPoint(x: 4.24263*sx, y: 16.1772*sy),
            control1: CGPoint(x: 5.00378*sx, y: 14.1195*sy),
            control2: CGPoint(x: 4.73991*sx, y: 15.2026*sy)
        )
        p.addLine(to: CGPoint(x: 4.08648*sx, y: 16.4663*sy))
        p.addLine(to: CGPoint(x: 2.34961*sx, y: 15.4747*sy))
        p.addCurve(
            to: CGPoint(x: 2.99539*sx, y: 13.2924*sy),
            control1: CGPoint(x: 2.72889*sx, y: 14.8103*sy),
            control2: CGPoint(x: 2.95077*sx, y: 14.0681*sy)
        )
        p.addLine(to: CGPoint(x: 3.00378*sx, y: 13*sy))
        p.addLine(to: CGPoint(x: 3.00361*sx, y: 11*sy))
        p.addCurve(
            to: CGPoint(x: 4.96794*sx, y: 5.38282*sy),
            control1: CGPoint(x: 3.00025*sx, y: 8.87522*sy),
            control2: CGPoint(x: 3.73656*sx, y: 6.92242*sy)
        )
        p.closeSubpath()

        return p
    }
}

/// Streamline Remix Upload-Cloud-Fill (24x24) — cloud with up arrow inside.
/// 2 subpaths; eoFill so the arrow reads as a cutout.
struct UploadCloudFillIconShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 24
        let sy = rect.height / 24
        var p = Path()

        // Cloud
        p.move(to: CGPoint(x: 7*sx, y: 20.9811*sy))
        p.addCurve(
            to: CGPoint(x: 1*sx, y: 14.5*sy),
            control1: CGPoint(x: 3.64378*sx, y: 20.7257*sy),
            control2: CGPoint(x: 1*sx, y: 17.9216*sy)
        )
        p.addCurve(
            to: CGPoint(x: 4.06426*sx, y: 8.9812*sy),
            control1: CGPoint(x: 1*sx, y: 12.1716*sy),
            control2: CGPoint(x: 2.22429*sx, y: 10.1291*sy)
        )
        p.addCurve(
            to: CGPoint(x: 12*sx, y: 2*sy),
            control1: CGPoint(x: 4.56469*sx, y: 5.044*sy),
            control2: CGPoint(x: 7.92686*sx, y: 2*sy)
        )
        p.addCurve(
            to: CGPoint(x: 19.9357*sx, y: 8.9812*sy),
            control1: CGPoint(x: 16.0731*sx, y: 2*sy),
            control2: CGPoint(x: 19.4353*sx, y: 5.044*sy)
        )
        p.addCurve(
            to: CGPoint(x: 23*sx, y: 14.5*sy),
            control1: CGPoint(x: 21.7757*sx, y: 10.1291*sy),
            control2: CGPoint(x: 23*sx, y: 12.1716*sy)
        )
        p.addCurve(
            to: CGPoint(x: 17*sx, y: 20.9811*sy),
            control1: CGPoint(x: 23*sx, y: 17.9216*sy),
            control2: CGPoint(x: 20.3562*sx, y: 20.7257*sy)
        )
        p.addLine(to: CGPoint(x: 17*sx, y: 21*sy))
        p.addLine(to: CGPoint(x: 7*sx, y: 21*sy))
        p.addLine(to: CGPoint(x: 7*sx, y: 20.9811*sy))
        p.closeSubpath()

        // Up arrow (cutout)
        p.move(to: CGPoint(x: 13*sx, y: 13*sy))
        p.addLine(to: CGPoint(x: 16*sx, y: 13*sy))
        p.addLine(to: CGPoint(x: 12*sx, y: 8*sy))
        p.addLine(to: CGPoint(x: 8*sx, y: 13*sy))
        p.addLine(to: CGPoint(x: 11*sx, y: 13*sy))
        p.addLine(to: CGPoint(x: 11*sx, y: 17*sy))
        p.addLine(to: CGPoint(x: 13*sx, y: 17*sy))
        p.addLine(to: CGPoint(x: 13*sx, y: 13*sy))
        p.closeSubpath()

        return p
    }
}

/// Streamline Remix Key-2-Fill (24x24) — diagonal key with ring head + hole.
/// eoFill so the ring shows the hole.
struct Key2FillIconShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 24
        let sy = rect.height / 24
        var p = Path()

        // Key body
        p.move(to: CGPoint(x: 10.313*sx, y: 11.5656*sy))
        p.addLine(to: CGPoint(x: 18.253*sx, y: 3.62561*sy))
        p.addLine(to: CGPoint(x: 20.3744*sx, y: 5.74693*sy))
        p.addLine(to: CGPoint(x: 18.9602*sx, y: 7.16114*sy))
        p.addLine(to: CGPoint(x: 21.0815*sx, y: 9.28246*sy))
        p.addLine(to: CGPoint(x: 17.5459*sx, y: 12.818*sy))
        p.addLine(to: CGPoint(x: 15.4246*sx, y: 10.6967*sy))
        p.addLine(to: CGPoint(x: 12.4343*sx, y: 13.687*sy))
        p.addCurve(
            to: CGPoint(x: 11.5355*sx, y: 19.5355*sy),
            control1: CGPoint(x: 13.4182*sx, y: 15.5719*sy),
            control2: CGPoint(x: 13.1186*sx, y: 17.9524*sy)
        )
        p.addCurve(
            to: CGPoint(x: 4.46447*sx, y: 19.5355*sy),
            control1: CGPoint(x: 9.58291*sx, y: 21.4881*sy),
            control2: CGPoint(x: 6.41709*sx, y: 21.4881*sy)
        )
        p.addCurve(
            to: CGPoint(x: 4.46447*sx, y: 12.4644*sy),
            control1: CGPoint(x: 2.51184*sx, y: 17.5829*sy),
            control2: CGPoint(x: 2.51184*sx, y: 14.4171*sy)
        )
        p.addCurve(
            to: CGPoint(x: 10.313*sx, y: 11.5656*sy),
            control1: CGPoint(x: 6.04755*sx, y: 10.8814*sy),
            control2: CGPoint(x: 8.42809*sx, y: 10.5818*sy)
        )
        p.closeSubpath()

        // Ring hole (eoFill cutout)
        p.move(to: CGPoint(x: 9.41421*sx, y: 17.4142*sy))
        p.addCurve(
            to: CGPoint(x: 9.41421*sx, y: 14.5858*sy),
            control1: CGPoint(x: 10.1953*sx, y: 16.6331*sy),
            control2: CGPoint(x: 10.1953*sx, y: 15.3668*sy)
        )
        p.addCurve(
            to: CGPoint(x: 6.58579*sx, y: 14.5858*sy),
            control1: CGPoint(x: 8.63316*sx, y: 13.8047*sy),
            control2: CGPoint(x: 7.36684*sx, y: 13.8047*sy)
        )
        p.addCurve(
            to: CGPoint(x: 6.58579*sx, y: 17.4142*sy),
            control1: CGPoint(x: 5.80474*sx, y: 15.3668*sy),
            control2: CGPoint(x: 5.80474*sx, y: 16.6331*sy)
        )
        p.addCurve(
            to: CGPoint(x: 9.41421*sx, y: 17.4142*sy),
            control1: CGPoint(x: 7.36684*sx, y: 18.1952*sy),
            control2: CGPoint(x: 8.63316*sx, y: 18.1952*sy)
        )
        p.closeSubpath()

        return p
    }
}

/// Streamline Remix Spam-2-Fill (24x24, icon centered in original 32x32 viewBox).
/// Octagonal warning sign with exclamation. 3 subpaths; eoFill cuts the
/// exclamation bar and dot into the body.
struct Spam2FillIconShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 24
        let sy = rect.height / 24
        var p = Path()

        // Octagonal body
        p.move(to: CGPoint(x: 15.936*sx, y: 2.50098*sy))
        p.addLine(to: CGPoint(x: 21.501*sx, y: 8.06595*sy))
        p.addLine(to: CGPoint(x: 21.501*sx, y: 15.936*sy))
        p.addLine(to: CGPoint(x: 15.936*sx, y: 21.501*sy))
        p.addLine(to: CGPoint(x: 8.06595*sx, y: 21.501*sy))
        p.addLine(to: CGPoint(x: 2.50098*sx, y: 15.936*sy))
        p.addLine(to: CGPoint(x: 2.50098*sx, y: 8.06595*sy))
        p.addLine(to: CGPoint(x: 8.06595*sx, y: 2.50098*sy))
        p.addLine(to: CGPoint(x: 15.936*sx, y: 2.50098*sy))
        p.closeSubpath()

        // Exclamation dot
        p.move(to: CGPoint(x: 11.0002*sx, y: 15.0002*sy))
        p.addLine(to: CGPoint(x: 11.0002*sx, y: 17.0002*sy))
        p.addLine(to: CGPoint(x: 13.0002*sx, y: 17.0002*sy))
        p.addLine(to: CGPoint(x: 13.0002*sx, y: 15.0002*sy))
        p.addLine(to: CGPoint(x: 11.0002*sx, y: 15.0002*sy))
        p.closeSubpath()

        // Exclamation bar
        p.move(to: CGPoint(x: 11.0002*sx, y: 7.00024*sy))
        p.addLine(to: CGPoint(x: 11.0002*sx, y: 13.0002*sy))
        p.addLine(to: CGPoint(x: 13.0002*sx, y: 13.0002*sy))
        p.addLine(to: CGPoint(x: 13.0002*sx, y: 7.00024*sy))
        p.addLine(to: CGPoint(x: 11.0002*sx, y: 7.00024*sy))
        p.closeSubpath()

        return p
    }
}

// MARK: - Profile section icons (Streamline Remix)

/// Solid user silhouette (16.4983x21 viewBox) — Account & Privacy row.
struct SolidUserIconShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 16.4983
        let sy = rect.height / 21
        var p = Path()

        // Body (lower oval)
        p.move(to: CGPoint(x: 8.24914*sx, y: 10.5*sy))
        p.addCurve(
            to: CGPoint(x: 16.4982*sx, y: 18.6055*sy),
            control1: CGPoint(x: 12.7571*sx, y: 10.5*sy),
            control2: CGPoint(x: 16.4208*sx, y: 14.1157*sy)
        )
        p.addCurve(
            to: CGPoint(x: 16.0607*sx, y: 19.3008*sy),
            control1: CGPoint(x: 16.5033*sx, y: 18.9032*sy),
            control2: CGPoint(x: 16.3313*sx, y: 19.1766*sy)
        )
        p.addCurve(
            to: CGPoint(x: 8.24914*sx, y: 21*sy),
            control1: CGPoint(x: 13.6818*sx, y: 20.3923*sy),
            control2: CGPoint(x: 11.0352*sx, y: 21*sy)
        )
        p.addCurve(
            to: CGPoint(x: 0.437612*sx, y: 19.2998*sy),
            control1: CGPoint(x: 5.4628*sx, y: 21*sy),
            control2: CGPoint(x: 2.81663*sx, y: 20.3915*sy)
        )
        p.addCurve(
            to: CGPoint(x: 0.000111666*sx, y: 18.6055*sy),
            control1: CGPoint(x: 0.166942*sx, y: 19.1756*sy),
            control2: CGPoint(x: -0.00501766*sx, y: 18.9032*sy)
        )
        p.addCurve(
            to: CGPoint(x: 8.24914*sx, y: 10.5*sy),
            control1: CGPoint(x: 0.0774792*sx, y: 14.1157*sy),
            control2: CGPoint(x: 3.74114*sx, y: 10.5*sy)
        )
        p.closeSubpath()

        // Head (upper circle)
        p.move(to: CGPoint(x: 8.24914*sx, y: 0))
        p.addCurve(
            to: CGPoint(x: 12.7491*sx, y: 4.5*sy),
            control1: CGPoint(x: 10.7343*sx, y: 0),
            control2: CGPoint(x: 12.749*sx, y: 2.01482*sy)
        )
        p.addCurve(
            to: CGPoint(x: 8.24914*sx, y: 9*sy),
            control1: CGPoint(x: 12.7491*sx, y: 6.98527*sy),
            control2: CGPoint(x: 10.7344*sx, y: 8.99999*sy)
        )
        p.addCurve(
            to: CGPoint(x: 3.74914*sx, y: 4.5*sy),
            control1: CGPoint(x: 5.76385*sx, y: 9*sy),
            control2: CGPoint(x: 3.74914*sx, y: 6.98528*sy)
        )
        p.addCurve(
            to: CGPoint(x: 8.24914*sx, y: 0),
            control1: CGPoint(x: 3.74924*sx, y: 2.01481*sy),
            control2: CGPoint(x: 5.76392*sx, y: 0)
        )
        p.closeSubpath()

        return p
    }
}

/// Mini lock-closed icon (16.7998x21.5996 viewBox) — Security row.
/// Lock body + shackle hole rendered with eoFill.
struct MiniLockClosedIconShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 16.7998
        let sy = rect.height / 21.5996
        var p = Path()

        // Outer lock shape
        p.move(to: CGPoint(x: 8.39941*sx, y: 0))
        p.addCurve(
            to: CGPoint(x: 13.7998*sx, y: 5.39941*sy),
            control1: CGPoint(x: 11.3817*sx, y: 0),
            control2: CGPoint(x: 13.7997*sx, y: 2.41717*sy)
        )
        p.addLine(to: CGPoint(x: 13.7998*sx, y: 9.59961*sy))
        p.addLine(to: CGPoint(x: 14.3994*sx, y: 9.59961*sy))
        p.addCurve(
            to: CGPoint(x: 16.7998*sx, y: 12*sy),
            control1: CGPoint(x: 15.7249*sx, y: 9.59961*sy),
            control2: CGPoint(x: 16.7998*sx, y: 10.6745*sy)
        )
        p.addLine(to: CGPoint(x: 16.7998*sx, y: 19.1992*sy))
        p.addCurve(
            to: CGPoint(x: 14.3994*sx, y: 21.5996*sy),
            control1: CGPoint(x: 16.7998*sx, y: 20.5247*sy),
            control2: CGPoint(x: 15.7249*sx, y: 21.5996*sy)
        )
        p.addLine(to: CGPoint(x: 2.39941*sx, y: 21.5996*sy))
        p.addCurve(
            to: CGPoint(x: 0, y: 19.1992*sy),
            control1: CGPoint(x: 1.07411*sx, y: 21.5994*sy),
            control2: CGPoint(x: 0, y: 20.5246*sy)
        )
        p.addLine(to: CGPoint(x: 0, y: 12*sy))
        p.addCurve(
            to: CGPoint(x: 2.39941*sx, y: 9.59961*sy),
            control1: CGPoint(x: 0, y: 10.6746*sy),
            control2: CGPoint(x: 1.07411*sx, y: 9.59982*sy)
        )
        p.addLine(to: CGPoint(x: 3*sx, y: 9.59961*sy))
        p.addLine(to: CGPoint(x: 3*sx, y: 5.39941*sy))
        p.addCurve(
            to: CGPoint(x: 8.39941*sx, y: 0),
            control1: CGPoint(x: 3.00011*sx, y: 2.4173*sy),
            control2: CGPoint(x: 5.41732*sx, y: 0.000211059*sy)
        )
        p.closeSubpath()

        // Inner shackle cutout
        p.move(to: CGPoint(x: 8.39941*sx, y: 1.7998*sy))
        p.addCurve(
            to: CGPoint(x: 4.7998*sx, y: 5.39941*sy),
            control1: CGPoint(x: 6.41143*sx, y: 1.80002*sy),
            control2: CGPoint(x: 4.79991*sx, y: 3.41141*sy)
        )
        p.addLine(to: CGPoint(x: 4.7998*sx, y: 9.59961*sy))
        p.addLine(to: CGPoint(x: 12*sx, y: 9.59961*sy))
        p.addLine(to: CGPoint(x: 12*sx, y: 5.39941*sy))
        p.addCurve(
            to: CGPoint(x: 8.39941*sx, y: 1.7998*sy),
            control1: CGPoint(x: 11.9999*sx, y: 3.41128*sy),
            control2: CGPoint(x: 10.3876*sx, y: 1.7998*sy)
        )
        p.closeSubpath()

        return p
    }
}

/// Solid bell icon (18.1227x19.5 viewBox) — Notifications row.
/// Bell body + clapper, eoFill so the clapper reads as a separate piece.
struct SolidBellIconShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 18.1227
        let sy = rect.height / 19.5
        var p = Path()

        // Bell body
        p.move(to: CGPoint(x: 9.06186*sx, y: 0))
        p.addCurve(
            to: CGPoint(x: 15.8119*sx, y: 6.75*sy),
            control1: CGPoint(x: 12.7896*sx, y: 0.000187578*sy),
            control2: CGPoint(x: 15.8119*sx, y: 3.02219*sy)
        )
        p.addLine(to: CGPoint(x: 15.8109*sx, y: 6.79883*sy))
        p.addLine(to: CGPoint(x: 15.8109*sx, y: 7.5*sy))
        p.addCurve(
            to: CGPoint(x: 17.93*sx, y: 13.0195*sy),
            control1: CGPoint(x: 15.8109*sx, y: 9.62305*sy),
            control2: CGPoint(x: 16.6125*sx, y: 11.5571*sy)
        )
        p.addCurve(
            to: CGPoint(x: 18.1009*sx, y: 13.7012*sy),
            control1: CGPoint(x: 18.0965*sx, y: 13.2043*sy),
            control2: CGPoint(x: 18.1604*sx, y: 13.4597*sy)
        )
        p.addCurve(
            to: CGPoint(x: 17.6322*sx, y: 14.2256*sy),
            control1: CGPoint(x: 18.0413*sx, y: 13.9427*sy),
            control2: CGPoint(x: 17.8655*sx, y: 14.1394*sy)
        )
        p.addCurve(
            to: CGPoint(x: 12.8011*sx, y: 15.4688*sy),
            control1: CGPoint(x: 16.0883*sx, y: 14.7955*sy),
            control2: CGPoint(x: 14.4719*sx, y: 15.2154*sy)
        )
        p.addCurve(
            to: CGPoint(x: 12.8119*sx, y: 15.75*sy),
            control1: CGPoint(x: 12.808*sx, y: 15.5615*sy),
            control2: CGPoint(x: 12.8119*sx, y: 15.6556*sy)
        )
        p.addCurve(
            to: CGPoint(x: 9.06186*sx, y: 19.5*sy),
            control1: CGPoint(x: 12.8118*sx, y: 17.8209*sy),
            control2: CGPoint(x: 11.1327*sx, y: 19.4998*sy)
        )
        p.addCurve(
            to: CGPoint(x: 5.31186*sx, y: 15.75*sy),
            control1: CGPoint(x: 6.99086*sx, y: 19.5*sy),
            control2: CGPoint(x: 5.31196*sx, y: 17.821*sy)
        )
        p.addCurve(
            to: CGPoint(x: 5.32162*sx, y: 15.4688*sy),
            control1: CGPoint(x: 5.31186*sx, y: 15.6556*sy),
            control2: CGPoint(x: 5.31474*sx, y: 15.5615*sy)
        )
        p.addCurve(
            to: CGPoint(x: 0.49057*sx, y: 14.2256*sy),
            control1: CGPoint(x: 3.65081*sx, y: 15.2155*sy),
            control2: CGPoint(x: 2.03448*sx, y: 14.7955*sy)
        )
        p.addCurve(
            to: CGPoint(x: 0.0218202*sx, y: 13.7012*sy),
            control1: CGPoint(x: 0.257208*sx, y: 14.1394*sy),
            control2: CGPoint(x: 0.0814149*sx, y: 13.9427*sy)
        )
        p.addCurve(
            to: CGPoint(x: 0.192719*sx, y: 13.0195*sy),
            control1: CGPoint(x: -0.0376987*sx, y: 13.4597*sy),
            control2: CGPoint(x: 0.0262597*sx, y: 13.2043*sy)
        )
        p.addCurve(
            to: CGPoint(x: 2.31088*sx, y: 7.5*sy),
            control1: CGPoint(x: 1.51018*sx, y: 11.5571*sy),
            control2: CGPoint(x: 2.31083*sx, y: 9.62302*sy)
        )
        p.addLine(to: CGPoint(x: 2.31186*sx, y: 6.75*sy))
        p.addCurve(
            to: CGPoint(x: 9.06186*sx, y: 0),
            control1: CGPoint(x: 2.31197*sx, y: 3.02217*sy),
            control2: CGPoint(x: 5.334*sx, y: 0)
        )
        p.closeSubpath()

        // Clapper
        p.move(to: CGPoint(x: 11.3089*sx, y: 15.6494*sy))
        p.addCurve(
            to: CGPoint(x: 9.06088*sx, y: 15.75*sy),
            control1: CGPoint(x: 10.5685*sx, y: 15.7161*sy),
            control2: CGPoint(x: 9.81834*sx, y: 15.75*sy)
        )
        p.addCurve(
            to: CGPoint(x: 6.81381*sx, y: 15.6494*sy),
            control1: CGPoint(x: 8.30361*sx, y: 15.75*sy),
            control2: CGPoint(x: 7.55408*sx, y: 15.7161*sy)
        )
        p.addCurve(
            to: CGPoint(x: 6.81186*sx, y: 15.75*sy),
            control1: CGPoint(x: 6.81236*sx, y: 15.6827*sy),
            control2: CGPoint(x: 6.81186*sx, y: 15.7163*sy)
        )
        p.addCurve(
            to: CGPoint(x: 9.06186*sx, y: 18*sy),
            control1: CGPoint(x: 6.81196*sx, y: 16.9926*sy),
            control2: CGPoint(x: 7.81928*sx, y: 18*sy)
        )
        p.addCurve(
            to: CGPoint(x: 11.3119*sx, y: 15.75*sy),
            control1: CGPoint(x: 10.3043*sx, y: 17.9998*sy),
            control2: CGPoint(x: 11.3118*sx, y: 16.9924*sy)
        )
        p.addCurve(
            to: CGPoint(x: 11.3089*sx, y: 15.6494*sy),
            control1: CGPoint(x: 11.3119*sx, y: 15.7163*sy),
            control2: CGPoint(x: 11.3104*sx, y: 15.6827*sy)
        )
        p.closeSubpath()

        return p
    }
}

/// Solid chat bubble with ellipsis dots (19.5x18.75 viewBox) — Support row.
struct SolidChatBubbleIconShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 19.5
        let sy = rect.height / 18.75
        var p = Path()

        // Bubble outline
        p.move(to: CGPoint(x: 9.75*sx, y: 0))
        p.addCurve(
            to: CGPoint(x: 19.5*sx, y: 9*sy),
            control1: CGPoint(x: 15.0718*sx, y: 0),
            control2: CGPoint(x: 19.4998*sx, y: 3.96959*sy)
        )
        p.addCurve(
            to: CGPoint(x: 9.75*sx, y: 18*sy),
            control1: CGPoint(x: 19.5*sx, y: 14.0306*sy),
            control2: CGPoint(x: 15.0719*sx, y: 17.9999*sy)
        )
        p.addCurve(
            to: CGPoint(x: 7.33301*sx, y: 17.7217*sy),
            control1: CGPoint(x: 8.9168*sx, y: 18*sy),
            control2: CGPoint(x: 8.10673*sx, y: 17.9038*sy)
        )
        p.addCurve(
            to: CGPoint(x: 3.75*sx, y: 18.75*sy),
            control1: CGPoint(x: 6.29436*sx, y: 18.3734*sy),
            control2: CGPoint(x: 5.06523*sx, y: 18.75*sy)
        )
        p.addCurve(
            to: CGPoint(x: 3.08691*sx, y: 18.7178*sy),
            control1: CGPoint(x: 3.52652*sx, y: 18.75*sy),
            control2: CGPoint(x: 3.30512*sx, y: 18.7391*sy)
        )
        p.addCurve(
            to: CGPoint(x: 2.55371*sx, y: 18.6445*sy),
            control1: CGPoint(x: 2.9074*sx, y: 18.7003*sy),
            control2: CGPoint(x: 2.72929*sx, y: 18.676*sy)
        )
        p.addCurve(
            to: CGPoint(x: 1.97949*sx, y: 18.1602*sy),
            control1: CGPoint(x: 2.28966*sx, y: 18.5973*sy),
            control2: CGPoint(x: 2.07031*sx, y: 18.4126*sy)
        )
        p.addCurve(
            to: CGPoint(x: 2.11328*sx, y: 17.4219*sy),
            control1: CGPoint(x: 1.88883*sx, y: 17.9079*sy),
            control2: CGPoint(x: 1.9401*sx, y: 17.6265*sy)
        )
        p.addCurve(
            to: CGPoint(x: 2.92773*sx, y: 15.7354*sy),
            control1: CGPoint(x: 2.51656*sx, y: 16.9459*sy),
            control2: CGPoint(x: 2.80205*sx, y: 16.3689*sy)
        )
        p.addCurve(
            to: CGPoint(x: 2.67383*sx, y: 15.1924*sy),
            control1: CGPoint(x: 2.95059*sx, y: 15.6201*sy),
            control2: CGPoint(x: 2.90583*sx, y: 15.4182*sy)
        )
        p.addCurve(
            to: CGPoint(x: 0, y: 9*sy),
            control1: CGPoint(x: 1.02473*sx, y: 13.5872*sy),
            control2: CGPoint(x: 0, y: 11.4086*sy)
        )
        p.addCurve(
            to: CGPoint(x: 9.75*sx, y: 0),
            control1: CGPoint(x: 0.000229441*sx, y: 3.96953*sy),
            control2: CGPoint(x: 4.42813*sx, y: 0)
        )
        p.closeSubpath()

        // Three dots (left, center, right)
        let dotCenters: [CGFloat] = [6.0, 9.75, 13.5]
        for cx in dotCenters {
            p.move(to: CGPoint(x: cx*sx, y: 7.875*sy))
            p.addCurve(
                to: CGPoint(x: (cx - 1.125)*sx, y: 9*sy),
                control1: CGPoint(x: (cx - 0.62119)*sx, y: 7.875*sy),
                control2: CGPoint(x: (cx - 1.12479)*sx, y: 8.37886*sy)
            )
            p.addCurve(
                to: CGPoint(x: cx*sx, y: 10.125*sy),
                control1: CGPoint(x: (cx - 1.125)*sx, y: 9.62132*sy),
                control2: CGPoint(x: (cx - 0.62132)*sx, y: 10.125*sy)
            )
            p.addCurve(
                to: CGPoint(x: (cx + 1.125)*sx, y: 9*sy),
                control1: CGPoint(x: (cx + 0.62123)*sx, y: 10.1249*sy),
                control2: CGPoint(x: (cx + 1.125)*sx, y: 9.62126*sy)
            )
            p.addCurve(
                to: CGPoint(x: cx*sx, y: 7.875*sy),
                control1: CGPoint(x: (cx + 1.12479)*sx, y: 8.37892*sy),
                control2: CGPoint(x: (cx + 0.6211)*sx, y: 7.87511*sy)
            )
            p.closeSubpath()
        }

        return p
    }
}

/// Mini info-circle icon (19.2x19.2 viewBox) — About us row.
/// Outer circle + inner "i" body + dot, eoFill cuts the negative space.
struct MiniInfoCircleIconShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 19.2002
        let sy = rect.height / 19.2002
        var p = Path()

        // Outer circle
        p.move(to: CGPoint(x: 9.60059*sx, y: 0))
        p.addCurve(
            to: CGPoint(x: 19.2002*sx, y: 9.60059*sy),
            control1: CGPoint(x: 14.9023*sx, y: 0.000210838*sy),
            control2: CGPoint(x: 19.2002*sx, y: 4.29878*sy)
        )
        p.addCurve(
            to: CGPoint(x: 9.60059*sx, y: 19.2002*sy),
            control1: CGPoint(x: 19.2*sx, y: 14.9022*sy),
            control2: CGPoint(x: 14.9022*sx, y: 19.2*sy)
        )
        p.addCurve(
            to: CGPoint(x: 0, y: 9.60059*sy),
            control1: CGPoint(x: 4.29878*sx, y: 19.2002*sy),
            control2: CGPoint(x: 0.000210843*sx, y: 14.9023*sy)
        )
        p.addCurve(
            to: CGPoint(x: 9.60059*sx, y: 0),
            control1: CGPoint(x: 0, y: 4.29865*sy),
            control2: CGPoint(x: 4.29865*sx, y: 0)
        )
        p.closeSubpath()

        // "i" body
        p.move(to: CGPoint(x: 8.40039*sx, y: 8.40039*sy))
        p.addCurve(
            to: CGPoint(x: 7.5*sx, y: 9.2998*sy),
            control1: CGPoint(x: 7.90347*sx, y: 8.40039*sy),
            control2: CGPoint(x: 7.50021*sx, y: 8.80293*sy)
        )
        p.addCurve(
            to: CGPoint(x: 8.40039*sx, y: 10.2002*sy),
            control1: CGPoint(x: 7.5*sx, y: 9.79686*sy),
            control2: CGPoint(x: 7.90333*sx, y: 10.2002*sy)
        )
        p.addLine(to: CGPoint(x: 8.7041*sx, y: 10.2002*sy))
        p.addCurve(
            to: CGPoint(x: 8.99707*sx, y: 10.5654*sy),
            control1: CGPoint(x: 8.89567*sx, y: 10.2004*sy),
            control2: CGPoint(x: 9.03834*sx, y: 10.3784*sy)
        )
        p.addLine(to: CGPoint(x: 8.44629*sx, y: 13.0439*sy))
        p.addCurve(
            to: CGPoint(x: 10.4971*sx, y: 15.6006*sy),
            control1: CGPoint(x: 8.15485*sx, y: 14.3554*sy),
            control2: CGPoint(x: 9.1536*sx, y: 15.6006*sy)
        )
        p.addLine(to: CGPoint(x: 10.7998*sx, y: 15.6006*sy))
        p.addCurve(
            to: CGPoint(x: 11.7002*sx, y: 14.7002*sy),
            control1: CGPoint(x: 11.2969*sx, y: 15.6006*sy),
            control2: CGPoint(x: 11.7002*sx, y: 15.1973*sy)
        )
        p.addCurve(
            to: CGPoint(x: 10.7998*sx, y: 13.7998*sy),
            control1: CGPoint(x: 11.7002*sx, y: 14.2031*sy),
            control2: CGPoint(x: 11.2969*sx, y: 13.7998*sy)
        )
        p.addLine(to: CGPoint(x: 10.4971*sx, y: 13.7998*sy))
        p.addCurve(
            to: CGPoint(x: 10.2041*sx, y: 13.4346*sy),
            control1: CGPoint(x: 10.3051*sx, y: 13.7998*sy),
            control2: CGPoint(x: 10.1625*sx, y: 13.6219*sy)
        )
        p.addLine(to: CGPoint(x: 10.7549*sx, y: 10.9561*sy))
        p.addCurve(
            to: CGPoint(x: 8.7041*sx, y: 8.40039*sy),
            control1: CGPoint(x: 11.0462*sx, y: 9.64473*sy),
            control2: CGPoint(x: 10.0473*sx, y: 8.40063*sy)
        )
        p.addLine(to: CGPoint(x: 8.40039*sx, y: 8.40039*sy))
        p.closeSubpath()

        // "i" dot
        p.move(to: CGPoint(x: 9.60059*sx, y: 3.60059*sy))
        p.addCurve(
            to: CGPoint(x: 8.40039*sx, y: 4.7998*sy),
            control1: CGPoint(x: 8.93797*sx, y: 3.60059*sy),
            control2: CGPoint(x: 8.4006*sx, y: 4.13724*sy)
        )
        p.addCurve(
            to: CGPoint(x: 9.60059*sx, y: 6*sy),
            control1: CGPoint(x: 8.40039*sx, y: 5.46255*sy),
            control2: CGPoint(x: 8.93784*sx, y: 6*sy)
        )
        p.addCurve(
            to: CGPoint(x: 10.7998*sx, y: 4.7998*sy),
            control1: CGPoint(x: 10.2631*sx, y: 5.99979*sy),
            control2: CGPoint(x: 10.7998*sx, y: 5.46242*sy)
        )
        p.addCurve(
            to: CGPoint(x: 9.60059*sx, y: 3.60059*sy),
            control1: CGPoint(x: 10.7996*sx, y: 4.13737*sy),
            control2: CGPoint(x: 10.263*sx, y: 3.6008*sy)
        )
        p.closeSubpath()

        return p
    }
}

// MARK: - Profile action icons

/// X (Twitter) brand logo (24x24 viewBox). Two subpaths: filled body +
/// inner negative cutout. Use `eoFill` so the cutout reads as a hole.
struct XLogoIconShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 24
        let sy = rect.height / 24
        var p = Path()

        // Outer X body
        p.move(to: CGPoint(x: 2.04884*sx, y: 2.99998*sy))
        p.addCurve(
            to: CGPoint(x: 3.67534*sx, y: 3.00604*sy),
            control1: CGPoint(x: 2.56264*sx, y: 3.0194*sy),
            control2: CGPoint(x: 3.15765*sx, y: 3.00601*sy)
        )
        p.addLine(to: CGPoint(x: 6.61054*sx, y: 3.00648*sy))
        p.addLine(to: CGPoint(x: 7.71207*sx, y: 3.00668*sy))
        p.addCurve(
            to: CGPoint(x: 8.40303*sx, y: 3.09686*sy),
            control1: CGPoint(x: 7.87821*sx, y: 3.00701*sy),
            control2: CGPoint(x: 8.30302*sx, y: 2.97093*sy)
        )
        p.addCurve(
            to: CGPoint(x: 8.84801*sx, y: 3.68654*sy),
            control1: CGPoint(x: 8.55282*sx, y: 3.28549*sy),
            control2: CGPoint(x: 8.70297*sx, y: 3.49232*sy)
        )
        p.addLine(to: CGPoint(x: 9.65723*sx, y: 4.75478*sy))
        p.addLine(to: CGPoint(x: 12.6829*sx, y: 8.75276*sy))
        p.addCurve(
            to: CGPoint(x: 13.9789*sx, y: 7.26891*sy),
            control1: CGPoint(x: 13.0949*sx, y: 8.25987*sy),
            control2: CGPoint(x: 13.5539*sx, y: 7.75459*sy)
        )
        p.addLine(to: CGPoint(x: 16.3849*sx, y: 4.52022*sy))
        p.addLine(to: CGPoint(x: 17.22*sx, y: 3.56247*sy))
        p.addCurve(
            to: CGPoint(x: 17.7133*sx, y: 3.01931*sy),
            control1: CGPoint(x: 17.3089*sx, y: 3.45961*sy),
            control2: CGPoint(x: 17.6275*sx, y: 3.08207*sy)
        )
        p.addCurve(
            to: CGPoint(x: 18.6492*sx, y: 3.00601*sy),
            control1: CGPoint(x: 18.0051*sx, y: 3.00093*sy),
            control2: CGPoint(x: 18.3536*sx, y: 3.00612*sy)
        )
        p.addLine(to: CGPoint(x: 20.044*sx, y: 3.00637*sy))
        p.addCurve(
            to: CGPoint(x: 20.7653*sx, y: 3.0043*sy),
            control1: CGPoint(x: 20.2593*sx, y: 3.00657*sy),
            control2: CGPoint(x: 20.5589*sx, y: 3.01712*sy)
        )
        p.addCurve(
            to: CGPoint(x: 20.2121*sx, y: 3.64239*sy),
            control1: CGPoint(x: 20.6321*sx, y: 3.18495*sy),
            control2: CGPoint(x: 20.3648*sx, y: 3.47119*sy)
        )
        p.addLine(to: CGPoint(x: 19.5187*sx, y: 4.43343*sy))
        p.addLine(to: CGPoint(x: 16.4472*sx, y: 7.94393*sy))
        p.addLine(to: CGPoint(x: 14.7303*sx, y: 9.90476*sy))
        p.addCurve(
            to: CGPoint(x: 14.0876*sx, y: 10.6206*sy),
            control1: CGPoint(x: 14.6071*sx, y: 10.0451*sy),
            control2: CGPoint(x: 14.2046*sx, y: 10.5298*sy)
        )
        p.addCurve(
            to: CGPoint(x: 14.6768*sx, y: 11.3921*sy),
            control1: CGPoint(x: 14.2763*sx, y: 10.8475*sy),
            control2: CGPoint(x: 14.4966*sx, y: 11.154*sy)
        )
        p.addLine(to: CGPoint(x: 15.8798*sx, y: 12.9852*sy))
        p.addLine(to: CGPoint(x: 20.0457*sx, y: 18.4922*sy))
        p.addLine(to: CGPoint(x: 21.3549*sx, y: 20.2225*sy))
        p.addCurve(
            to: CGPoint(x: 21.9511*sx, y: 20.9879*sy),
            control1: CGPoint(x: 21.4662*sx, y: 20.3692*sy),
            control2: CGPoint(x: 21.8405*sx, y: 20.8832*sy)
        )
        p.addCurve(
            to: CGPoint(x: 20.9448*sx, y: 20.9843*sy),
            control1: CGPoint(x: 21.6858*sx, y: 20.9691*sy),
            control2: CGPoint(x: 21.2256*sx, y: 20.9837*sy)
        )
        p.addLine(to: CGPoint(x: 17.6066*sx, y: 20.9845*sy))
        p.addLine(to: CGPoint(x: 16.5356*sx, y: 20.9847*sy))
        p.addCurve(
            to: CGPoint(x: 15.7882*sx, y: 20.9722*sy),
            control1: CGPoint(x: 16.2893*sx, y: 20.9847*sy),
            control2: CGPoint(x: 16.0329*sx, y: 20.9903*sy)
        )
        p.addCurve(
            to: CGPoint(x: 15.5031*sx, y: 20.6084*sy),
            control1: CGPoint(x: 15.7086*sx, y: 20.8881*sy),
            control2: CGPoint(x: 15.5766*sx, y: 20.7044*sy)
        )
        p.addLine(to: CGPoint(x: 14.9583*sx, y: 19.8942*sy))
        p.addLine(to: CGPoint(x: 13.1037*sx, y: 17.4696*sy))
        p.addLine(to: CGPoint(x: 11.6707*sx, y: 15.5961*sy))
        p.addLine(to: CGPoint(x: 11.2545*sx, y: 15.0554*sy))
        p.addCurve(
            to: CGPoint(x: 10.9928*sx, y: 14.7047*sy),
            control1: CGPoint(x: 11.1721*sx, y: 14.9495*sy),
            control2: CGPoint(x: 11.06*sx, y: 14.8162*sy)
        )
        p.addCurve(
            to: CGPoint(x: 9.58606*sx, y: 16.3127*sy),
            control1: CGPoint(x: 10.5467*sx, y: 15.2391*sy),
            control2: CGPoint(x: 10.047*sx, y: 15.7859*sy)
        )
        p.addLine(to: CGPoint(x: 7.19988*sx, y: 19.0397*sy))
        p.addLine(to: CGPoint(x: 6.15709*sx, y: 20.2308*sy))
        p.addCurve(
            to: CGPoint(x: 5.49177*sx, y: 20.9727*sy),
            control1: CGPoint(x: 6.02005*sx, y: 20.3896*sy),
            control2: CGPoint(x: 5.63328*sx, y: 20.8514*sy)
        )
        p.addCurve(
            to: CGPoint(x: 4.68283*sx, y: 20.9842*sy),
            control1: CGPoint(x: 5.25292*sx, y: 20.9925*sy),
            control2: CGPoint(x: 4.92576*sx, y: 20.9842*sy)
        )
        p.addLine(to: CGPoint(x: 3.28032*sx, y: 20.9849*sy))
        p.addCurve(
            to: CGPoint(x: 2.40768*sx, y: 21*sy),
            control1: CGPoint(x: 2.99839*sx, y: 20.9856*sy),
            control2: CGPoint(x: 2.68627*sx, y: 20.9804*sy)
        )
        p.addCurve(
            to: CGPoint(x: 4.20588*sx, y: 18.9552*sy),
            control1: CGPoint(x: 3.01739*sx, y: 20.3387*sy),
            control2: CGPoint(x: 3.61301*sx, y: 19.6337*sy)
        )
        p.addLine(to: CGPoint(x: 7.78715*sx, y: 14.8673*sy))
        p.addCurve(
            to: CGPoint(x: 9.56843*sx, y: 12.8355*sy),
            control1: CGPoint(x: 8.37134*sx, y: 14.1997*sy),
            control2: CGPoint(x: 8.97144*sx, y: 13.4872*sy)
        )
        p.addCurve(
            to: CGPoint(x: 9.11427*sx, y: 12.2586*sy),
            control1: CGPoint(x: 9.49962*sx, y: 12.7701*sy),
            control2: CGPoint(x: 9.18462*sx, y: 12.3497*sy)
        )
        p.addLine(to: CGPoint(x: 7.98974*sx, y: 10.7872*sy))
        p.addLine(to: CGPoint(x: 3.65727*sx, y: 5.12077*sy))
        p.addLine(to: CGPoint(x: 2.50051*sx, y: 3.60831*sy))
        p.addCurve(
            to: CGPoint(x: 2.04884*sx, y: 2.99998*sy),
            control1: CGPoint(x: 2.42919*sx, y: 3.5145*sy),
            control2: CGPoint(x: 2.0689*sx, y: 3.07186*sy)
        )
        p.closeSubpath()

        // Inner cutout (the diagonal X negative space)
        p.move(to: CGPoint(x: 16.6441*sx, y: 19.1485*sy))
        p.addCurve(
            to: CGPoint(x: 17.8369*sx, y: 19.1337*sy),
            control1: CGPoint(x: 17.028*sx, y: 19.1624*sy),
            control2: CGPoint(x: 17.4482*sx, y: 19.1136*sy)
        )
        p.addCurve(
            to: CGPoint(x: 18.2691*sx, y: 19.1405*sy),
            control1: CGPoint(x: 17.9771*sx, y: 19.141*sy),
            control2: CGPoint(x: 18.1291*sx, y: 19.1222*sy)
        )
        p.addLine(to: CGPoint(x: 18.2805*sx, y: 19.1258*sy))
        p.addCurve(
            to: CGPoint(x: 18.0021*sx, y: 18.7419*sy),
            control1: CGPoint(x: 18.22*sx, y: 19.0085*sy),
            control2: CGPoint(x: 18.0862*sx, y: 18.8527*sy)
        )
        p.addLine(to: CGPoint(x: 17.5387*sx, y: 18.1266*sy))
        p.addLine(to: CGPoint(x: 15.7169*sx, y: 15.7192*sy))
        p.addLine(to: CGPoint(x: 9.62381*sx, y: 7.66426*sy))
        p.addLine(to: CGPoint(x: 7.99536*sx, y: 5.51178*sy))
        p.addCurve(
            to: CGPoint(x: 7.63569*sx, y: 5.03102*sy),
            control1: CGPoint(x: 7.87386*sx, y: 5.35274*sy),
            control2: CGPoint(x: 7.75396*sx, y: 5.19247*sy)
        )
        p.addCurve(
            to: CGPoint(x: 7.44983*sx, y: 4.78146*sy),
            control1: CGPoint(x: 7.59357*sx, y: 4.97354*sy),
            control2: CGPoint(x: 7.49078*sx, y: 4.82822*sy)
        )
        p.addCurve(
            to: CGPoint(x: 6.96907*sx, y: 4.7477*sy),
            control1: CGPoint(x: 7.40274*sx, y: 4.72767*sy),
            control2: CGPoint(x: 7.04774*sx, y: 4.74686*sy)
        )
        p.addCurve(
            to: CGPoint(x: 6.10441*sx, y: 4.74911*sy),
            control1: CGPoint(x: 6.68086*sx, y: 4.7499*sy),
            control2: CGPoint(x: 6.39263*sx, y: 4.75037*sy)
        )
        p.addCurve(
            to: CGPoint(x: 5.64721*sx, y: 4.74546*sy),
            control1: CGPoint(x: 5.98999*sx, y: 4.74926*sy),
            control2: CGPoint(x: 5.74449*sx, y: 4.75868*sy)
        )
        p.addCurve(
            to: CGPoint(x: 5.64342*sx, y: 4.77426*sy),
            control1: CGPoint(x: 5.64594*sx, y: 4.75505*sy),
            control2: CGPoint(x: 5.64469*sx, y: 4.76466*sy)
        )
        p.addCurve(
            to: CGPoint(x: 6.3219*sx, y: 5.66973*sy),
            control1: CGPoint(x: 5.84297*sx, y: 5.04811*sy),
            control2: CGPoint(x: 6.12397*sx, y: 5.41173*sy)
        )
        p.addLine(to: CGPoint(x: 13.6522*sx, y: 15.2519*sy))
        p.addLine(to: CGPoint(x: 15.6057*sx, y: 17.8034*sy))
        p.addLine(to: CGPoint(x: 16.2299*sx, y: 18.6213*sy))
        p.addCurve(
            to: CGPoint(x: 16.6441*sx, y: 19.1485*sy),
            control1: CGPoint(x: 16.3434*sx, y: 18.7717*sy),
            control2: CGPoint(x: 16.519*sx, y: 19.0225*sy)
        )
        p.closeSubpath()

        return p
    }
}

/// Streamline Remix Bug-Fill (24x24 viewBox) — Report a bug row.
/// Beetle silhouette with antennae cap (head segment).
struct BugFillIconShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 24
        let sy = rect.height / 24
        var p = Path()

        // Beetle body with limbs
        p.move(to: CGPoint(x: 6.05636*sx, y: 8.30049*sy))
        p.addCurve(
            to: CGPoint(x: 6.25469*sx, y: 8*sy),
            control1: CGPoint(x: 6.11995*sx, y: 8.19854*sy),
            control2: CGPoint(x: 6.18609*sx, y: 8.09835*sy)
        )
        p.addLine(to: CGPoint(x: 17.7453*sx, y: 8*sy))
        p.addCurve(
            to: CGPoint(x: 17.9436*sx, y: 8.30049*sy),
            control1: CGPoint(x: 17.8139*sx, y: 8.09835*sy),
            control2: CGPoint(x: 17.88*sx, y: 8.19854*sy)
        )
        p.addLine(to: CGPoint(x: 19.9641*sx, y: 7.13397*sy))
        p.addLine(to: CGPoint(x: 20.9641*sx, y: 8.86602*sy))
        p.addLine(to: CGPoint(x: 18.7512*sx, y: 10.1436*sy))
        p.addCurve(
            to: CGPoint(x: 19*sx, y: 12*sy),
            control1: CGPoint(x: 18.9134*sx, y: 10.7348*sy),
            control2: CGPoint(x: 19*sx, y: 11.3573*sy)
        )
        p.addLine(to: CGPoint(x: 19*sx, y: 13*sy))
        p.addLine(to: CGPoint(x: 22*sx, y: 13*sy))
        p.addLine(to: CGPoint(x: 22*sx, y: 15*sy))
        p.addLine(to: CGPoint(x: 19*sx, y: 15*sy))
        p.addCurve(
            to: CGPoint(x: 18.4642*sx, y: 17.6907*sy),
            control1: CGPoint(x: 19*sx, y: 15.9534*sy),
            control2: CGPoint(x: 18.8094*sx, y: 16.8623*sy)
        )
        p.addLine(to: CGPoint(x: 20.9641*sx, y: 19.134*sy))
        p.addLine(to: CGPoint(x: 19.9641*sx, y: 20.866*sy))
        p.addLine(to: CGPoint(x: 17.4383*sx, y: 19.4077*sy))
        p.addCurve(
            to: CGPoint(x: 13*sx, y: 21.9291*sy),
            control1: CGPoint(x: 16.3533*sx, y: 20.7447*sy),
            control2: CGPoint(x: 14.7853*sx, y: 21.6737*sy)
        )
        p.addLine(to: CGPoint(x: 13*sx, y: 14*sy))
        p.addLine(to: CGPoint(x: 11*sx, y: 14*sy))
        p.addLine(to: CGPoint(x: 11*sx, y: 21.9291*sy))
        p.addCurve(
            to: CGPoint(x: 6.56171*sx, y: 19.4077*sy),
            control1: CGPoint(x: 9.21467*sx, y: 21.6737*sy),
            control2: CGPoint(x: 7.64665*sx, y: 20.7447*sy)
        )
        p.addLine(to: CGPoint(x: 4.0359*sx, y: 20.866*sy))
        p.addLine(to: CGPoint(x: 3.0359*sx, y: 19.134*sy))
        p.addLine(to: CGPoint(x: 5.5358*sx, y: 17.6907*sy))
        p.addCurve(
            to: CGPoint(x: 5*sx, y: 15*sy),
            control1: CGPoint(x: 5.19061*sx, y: 16.8623*sy),
            control2: CGPoint(x: 5*sx, y: 15.9534*sy)
        )
        p.addLine(to: CGPoint(x: 2*sx, y: 15*sy))
        p.addLine(to: CGPoint(x: 2*sx, y: 13*sy))
        p.addLine(to: CGPoint(x: 5*sx, y: 13*sy))
        p.addLine(to: CGPoint(x: 5*sx, y: 12*sy))
        p.addCurve(
            to: CGPoint(x: 5.2488*sx, y: 10.1436*sy),
            control1: CGPoint(x: 5*sx, y: 11.3573*sy),
            control2: CGPoint(x: 5.08661*sx, y: 10.7348*sy)
        )
        p.addLine(to: CGPoint(x: 3.0359*sx, y: 8.86602*sy))
        p.addLine(to: CGPoint(x: 4.0359*sx, y: 7.13397*sy))
        p.addLine(to: CGPoint(x: 6.05636*sx, y: 8.30049*sy))
        p.closeSubpath()

        // Head segment
        p.move(to: CGPoint(x: 8*sx, y: 6*sy))
        p.addCurve(
            to: CGPoint(x: 12*sx, y: 2*sy),
            control1: CGPoint(x: 8*sx, y: 3.79086*sy),
            control2: CGPoint(x: 9.79086*sx, y: 2*sy)
        )
        p.addCurve(
            to: CGPoint(x: 16*sx, y: 6*sy),
            control1: CGPoint(x: 14.2091*sx, y: 2*sy),
            control2: CGPoint(x: 16*sx, y: 3.79086*sy)
        )
        p.addLine(to: CGPoint(x: 8*sx, y: 6*sy))
        p.closeSubpath()

        return p
    }
}

/// Streamline Remix Vip-Diamond-Fill (24x24 viewBox) — Suggest a feature row.
struct VipDiamondFillIconShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 24
        let sy = rect.height / 24
        var p = Path()

        p.move(to: CGPoint(x: 4.87759*sx, y: 3.00275*sy))
        p.addLine(to: CGPoint(x: 19.1319*sx, y: 3.00275*sy))
        p.addCurve(
            to: CGPoint(x: 19.9406*sx, y: 3.41457*sy),
            control1: CGPoint(x: 19.4518*sx, y: 3.00275*sy),
            control2: CGPoint(x: 19.7524*sx, y: 3.15583*sy)
        )
        p.addLine(to: CGPoint(x: 23.7634*sx, y: 8.67097*sy))
        p.addCurve(
            to: CGPoint(x: 23.7265*sx, y: 9.30419*sy),
            control1: CGPoint(x: 23.9037*sx, y: 8.86385*sy),
            control2: CGPoint(x: 23.8882*sx, y: 9.12895*sy)
        )
        p.addLine(to: CGPoint(x: 12.3721*sx, y: 21.6047*sy))
        p.addCurve(
            to: CGPoint(x: 11.6656*sx, y: 21.633*sy),
            control1: CGPoint(x: 12.1848*sx, y: 21.8076*sy),
            control2: CGPoint(x: 11.8685*sx, y: 21.8203*sy)
        )
        p.addCurve(
            to: CGPoint(x: 11.6373*sx, y: 21.6047*sy),
            control1: CGPoint(x: 11.6558*sx, y: 21.6239*sy),
            control2: CGPoint(x: 11.6464*sx, y: 21.6145*sy)
        )
        p.addLine(to: CGPoint(x: 0.282992*sx, y: 9.30419*sy))
        p.addCurve(
            to: CGPoint(x: 0.246026*sx, y: 8.67097*sy),
            control1: CGPoint(x: 0.121226*sx, y: 9.12895*sy),
            control2: CGPoint(x: 0.10575*sx, y: 8.86385*sy)
        )
        p.addLine(to: CGPoint(x: 4.06886*sx, y: 3.41457*sy))
        p.addCurve(
            to: CGPoint(x: 4.87759*sx, y: 3.00275*sy),
            control1: CGPoint(x: 4.25704*sx, y: 3.15583*sy),
            control2: CGPoint(x: 4.55766*sx, y: 3.00275*sy)
        )
        p.closeSubpath()

        return p
    }
}

/// Streamline Remix Share-Box-Line (16x16 viewBox) — external-link trailing
/// glyph on social rows.
struct ShareBoxLineIconShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 16
        let sy = rect.height / 16
        var p = Path()

        // Outer box (lower-left rectangle with curved corners)
        p.move(to: CGPoint(x: 6.66667*sx, y: 2*sy))
        p.addLine(to: CGPoint(x: 6.66667*sx, y: 3.33333*sy))
        p.addLine(to: CGPoint(x: 3.33333*sx, y: 3.33333*sy))
        p.addLine(to: CGPoint(x: 3.33333*sx, y: 12.6667*sy))
        p.addLine(to: CGPoint(x: 12.6667*sx, y: 12.6667*sy))
        p.addLine(to: CGPoint(x: 12.6667*sx, y: 9.33333*sy))
        p.addLine(to: CGPoint(x: 14*sx, y: 9.33333*sy))
        p.addLine(to: CGPoint(x: 14*sx, y: 13.3333*sy))
        p.addCurve(
            to: CGPoint(x: 13.3333*sx, y: 14*sy),
            control1: CGPoint(x: 14*sx, y: 13.7015*sy),
            control2: CGPoint(x: 13.7015*sx, y: 14*sy)
        )
        p.addLine(to: CGPoint(x: 2.66667*sx, y: 14*sy))
        p.addCurve(
            to: CGPoint(x: 2*sx, y: 13.3333*sy),
            control1: CGPoint(x: 2.29848*sx, y: 14*sy),
            control2: CGPoint(x: 2*sx, y: 13.7015*sy)
        )
        p.addLine(to: CGPoint(x: 2*sx, y: 2.66667*sy))
        p.addCurve(
            to: CGPoint(x: 2.66667*sx, y: 2*sy),
            control1: CGPoint(x: 2*sx, y: 2.29848*sy),
            control2: CGPoint(x: 2.29848*sx, y: 2*sy)
        )
        p.addLine(to: CGPoint(x: 6.66667*sx, y: 2*sy))
        p.closeSubpath()

        // Arrow + corner triangle
        p.move(to: CGPoint(x: 11.7239*sx, y: 3.33333*sy))
        p.addLine(to: CGPoint(x: 8.66667*sx, y: 3.33333*sy))
        p.addLine(to: CGPoint(x: 8.66667*sx, y: 2*sy))
        p.addLine(to: CGPoint(x: 14*sx, y: 2*sy))
        p.addLine(to: CGPoint(x: 14*sx, y: 7.33333*sy))
        p.addLine(to: CGPoint(x: 12.6667*sx, y: 7.33333*sy))
        p.addLine(to: CGPoint(x: 12.6667*sx, y: 4.27614*sy))
        p.addLine(to: CGPoint(x: 8*sx, y: 8.9428*sy))
        p.addLine(to: CGPoint(x: 7.0572*sx, y: 8*sy))
        p.addLine(to: CGPoint(x: 11.7239*sx, y: 3.33333*sy))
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

/// Streamline Remix Share-Forward-Fill (12x12 viewBox) — curved arrow with
/// hooked tail. Default points to the right (use `.scaleEffect(x: -1, y: 1)`
/// for the left-facing "You receive" variant).
struct ShareForwardFillIconShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 12
        let sy = rect.height / 12
        var p = Path()

        p.move(to: CGPoint(x: 6.5*sx, y: 7*sy))
        p.addLine(to: CGPoint(x: 5.5*sx, y: 7*sy))
        p.addCurve(
            to: CGPoint(x: 1.51619*sx, y: 9.40535*sy),
            control1: CGPoint(x: 3.77101*sx, y: 7*sy),
            control2: CGPoint(x: 2.26977*sx, y: 7.9751*sy)
        )
        p.addCurve(
            to: CGPoint(x: 1.5*sx, y: 9*sy),
            control1: CGPoint(x: 1.50546*sx, y: 9.27165*sy),
            control2: CGPoint(x: 1.5*sx, y: 9.13645*sy)
        )
        p.addCurve(
            to: CGPoint(x: 6.5*sx, y: 4*sy),
            control1: CGPoint(x: 1.5*sx, y: 6.2386*sy),
            control2: CGPoint(x: 3.73858*sx, y: 4*sy)
        )
        p.addLine(to: CGPoint(x: 6.5*sx, y: 1.5*sy))
        p.addLine(to: CGPoint(x: 11.5*sx, y: 5.5*sy))
        p.addLine(to: CGPoint(x: 6.5*sx, y: 9.5*sy))
        p.addLine(to: CGPoint(x: 6.5*sx, y: 7*sy))
        p.closeSubpath()

        return p
    }
}

/// Remix `share-forward-2-line` (18.3179x18.3179 viewBox) — an open tray with
/// a right-pointing arrow above it. Used on row action buttons (e.g. the
/// "Share" CTA on a "Requested via link" row).
struct ShareActionIconShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 18.3179
        let sy = rect.height / 18.3179
        var p = Path()

        // Tray
        p.move(to: CGPoint(x: 3.05298*sx, y: 14.5014*sy))
        p.addLine(to: CGPoint(x: 15.2649*sx, y: 14.5014*sy))
        p.addLine(to: CGPoint(x: 15.2649*sx, y: 10.6852*sy))
        p.addLine(to: CGPoint(x: 16.7914*sx, y: 10.6852*sy))
        p.addLine(to: CGPoint(x: 16.7914*sx, y: 15.2647*sy))
        p.addCurve(
            to: CGPoint(x: 16.0282*sx, y: 16.0279*sy),
            control1: CGPoint(x: 16.7914*sx, y: 15.6862*sy),
            control2: CGPoint(x: 16.4497*sx, y: 16.0279*sy)
        )
        p.addLine(to: CGPoint(x: 2.28974*sx, y: 16.0279*sy))
        p.addCurve(
            to: CGPoint(x: 1.52649*sx, y: 15.2647*sy),
            control1: CGPoint(x: 1.86821*sx, y: 16.0279*sy),
            control2: CGPoint(x: 1.52649*sx, y: 15.6862*sy)
        )
        p.addLine(to: CGPoint(x: 1.52649*sx, y: 10.6852*sy))
        p.addLine(to: CGPoint(x: 3.05298*sx, y: 10.6852*sy))
        p.addLine(to: CGPoint(x: 3.05298*sx, y: 14.5014*sy))
        p.closeSubpath()

        // Arrow
        p.move(to: CGPoint(x: 12.3429*sx, y: 5.34249*sy))
        p.addLine(to: CGPoint(x: 9.32824*sx, y: 2.32787*sy))
        p.addLine(to: CGPoint(x: 10.4076*sx, y: 1.24847*sy))
        p.addLine(to: CGPoint(x: 15.2649*sx, y: 6.10574*sy))
        p.addLine(to: CGPoint(x: 10.4076*sx, y: 10.963*sy))
        p.addLine(to: CGPoint(x: 9.32824*sx, y: 9.88365*sy))
        p.addLine(to: CGPoint(x: 12.3429*sx, y: 6.86898*sy))
        p.addLine(to: CGPoint(x: 3.81623*sx, y: 6.86898*sy))
        p.addLine(to: CGPoint(x: 3.81623*sx, y: 5.34249*sy))
        p.addLine(to: CGPoint(x: 12.3429*sx, y: 5.34249*sy))
        p.closeSubpath()

        return p
    }
}

/// Streamline Remix `micro/check` (14x14 viewBox) — two overlapping cursive
/// checkmarks (the "delivered" double-check). Default color is the Figma
/// green `#56E79D`. Use as a confirmed-delivery footer indicator.
struct MicroDoubleCheckIconShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 14
        let sy = rect.height / 14
        var p = Path()

        // First (leading) checkmark
        p.move(to: CGPoint(x: 7.55551*sx, y: 4.84156*sy))
        p.addCurve(
            to: CGPoint(x: 8.28305*sx, y: 4.69606*sy),
            control1: CGPoint(x: 7.71641*sx, y: 4.60082*sy),
            control2: CGPoint(x: 8.04199*sx, y: 4.53555*sy)
        )
        p.addCurve(
            to: CGPoint(x: 8.42855*sx, y: 5.42457*sy),
            control1: CGPoint(x: 8.5243*sx, y: 4.85689*sy),
            control2: CGPoint(x: 8.58939*sx, y: 5.18332*sy)
        )
        p.addLine(to: CGPoint(x: 4.92855*sx, y: 10.6746*sy))
        p.addCurve(
            to: CGPoint(x: 4.54379*sx, y: 10.906*sy),
            control1: CGPoint(x: 4.84131*sx, y: 10.8053*sy),
            control2: CGPoint(x: 4.70021*sx, y: 10.8905*sy)
        )
        p.addCurve(
            to: CGPoint(x: 4.12094*sx, y: 10.7546*sy),
            control1: CGPoint(x: 4.38736*sx, y: 10.9215*sy),
            control2: CGPoint(x: 4.23214*sx, y: 10.8657*sy)
        )
        p.addLine(to: CGPoint(x: 2.02035*sx, y: 8.65406*sy))
        p.addCurve(
            to: CGPoint(x: 2.02035*sx, y: 7.91188*sy),
            control1: CGPoint(x: 1.81576*sx, y: 8.44904*sy),
            control2: CGPoint(x: 1.81556*sx, y: 8.11678*sy)
        )
        p.addCurve(
            to: CGPoint(x: 2.76352*sx, y: 7.91188*sy),
            control1: CGPoint(x: 2.22538*sx, y: 7.70685*sy),
            control2: CGPoint(x: 2.55849*sx, y: 7.70685*sy)
        )
        p.addLine(to: CGPoint(x: 4.41*sx, y: 9.55934*sy))
        p.addLine(to: CGPoint(x: 7.55551*sx, y: 4.84156*sy))
        p.closeSubpath()

        // Second (trailing) checkmark, offset to the right
        p.move(to: CGPoint(x: 11.289*sx, y: 4.84154*sy))
        p.addCurve(
            to: CGPoint(x: 12.0165*sx, y: 4.69604*sy),
            control1: CGPoint(x: 11.4499*sx, y: 4.60081*sy),
            control2: CGPoint(x: 11.7755*sx, y: 4.53549*sy)
        )
        p.addCurve(
            to: CGPoint(x: 12.162*sx, y: 5.42455*sy),
            control1: CGPoint(x: 12.2578*sx, y: 4.85687*sy),
            control2: CGPoint(x: 12.3229*sx, y: 5.1833*sy)
        )
        p.addLine(to: CGPoint(x: 8.66202*sx, y: 10.6746*sy))
        p.addCurve(
            to: CGPoint(x: 8.27726*sx, y: 10.906*sy),
            control1: CGPoint(x: 8.5748*sx, y: 10.8053*sy),
            control2: CGPoint(x: 8.43366*sx, y: 10.8905*sy)
        )
        p.addCurve(
            to: CGPoint(x: 7.8544*sx, y: 10.7546*sy),
            control1: CGPoint(x: 8.12084*sx, y: 10.9215*sy),
            control2: CGPoint(x: 7.96561*sx, y: 10.8657*sy)
        )
        p.addLine(to: CGPoint(x: 5.75382*sx, y: 8.65404*sy))
        p.addCurve(
            to: CGPoint(x: 5.75382*sx, y: 7.91186*sy),
            control1: CGPoint(x: 5.54917*sx, y: 8.44901*sy),
            control2: CGPoint(x: 5.54897*sx, y: 8.11677*sy)
        )
        p.addCurve(
            to: CGPoint(x: 6.49698*sx, y: 7.91186*sy),
            control1: CGPoint(x: 5.95884*sx, y: 7.70683*sy),
            control2: CGPoint(x: 6.29196*sx, y: 7.70683*sy)
        )
        p.addLine(to: CGPoint(x: 8.14347*sx, y: 9.55932*sy))
        p.addLine(to: CGPoint(x: 11.289*sx, y: 4.84154*sy))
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

/// User-Search-Line (Streamline Remix) — a person silhouette with a
/// magnifying glass (18.9497x21.9497 viewBox). Outline style: head ring,
/// shoulder crescent, and magnifier ring. Render with `FillStyle(eoFill: true)`
/// so the inner circles read as holes. Used on the New Payment empty-contacts
/// CTA that routes to the Contacts page.
struct UserSearchLineIconShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 18.9497
        let sy = rect.height / 21.9497
        func pt(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: x * sx, y: y * sy) }
        var p = Path()

        // Shoulder crescent
        p.move(to: pt(8, 13))
        p.addLine(to: pt(8, 15))
        p.addCurve(to: pt(2, 21), control1: pt(4.68629, 15), control2: pt(2, 17.6863))
        p.addLine(to: pt(0, 21))
        p.addCurve(to: pt(8, 13), control1: pt(0, 16.5817), control2: pt(3.58172, 13))
        p.closeSubpath()

        // Head — outer
        p.move(to: pt(8, 12))
        p.addCurve(to: pt(2, 6), control1: pt(4.685, 12), control2: pt(2, 9.315))
        p.addCurve(to: pt(8, 0), control1: pt(2, 2.685), control2: pt(4.685, 0))
        p.addCurve(to: pt(14, 6), control1: pt(11.315, 0), control2: pt(14, 2.685))
        p.addCurve(to: pt(8, 12), control1: pt(14, 9.315), control2: pt(11.315, 12))
        p.closeSubpath()

        // Head — inner (hole)
        p.move(to: pt(8, 10))
        p.addCurve(to: pt(12, 6), control1: pt(10.21, 10), control2: pt(12, 8.21))
        p.addCurve(to: pt(8, 2), control1: pt(12, 3.79), control2: pt(10.21, 2))
        p.addCurve(to: pt(4, 6), control1: pt(5.79, 2), control2: pt(4, 3.79))
        p.addCurve(to: pt(8, 10), control1: pt(4, 8.21), control2: pt(5.79, 10))
        p.closeSubpath()

        // Magnifier — outer + handle
        p.move(to: pt(17.4462, 19.032))
        p.addLine(to: pt(18.9497, 20.5355))
        p.addLine(to: pt(17.5355, 21.9497))
        p.addLine(to: pt(16.032, 20.4462))
        p.addCurve(to: pt(14, 21), control1: pt(15.4365, 20.7981), control2: pt(14.7418, 21))
        p.addCurve(to: pt(10, 17), control1: pt(11.7909, 21), control2: pt(10, 19.2091))
        p.addCurve(to: pt(14, 13), control1: pt(10, 14.7909), control2: pt(11.7909, 13))
        p.addCurve(to: pt(18, 17), control1: pt(16.2091, 13), control2: pt(18, 14.7909))
        p.addCurve(to: pt(17.4462, 19.032), control1: pt(18, 17.7418), control2: pt(17.7981, 18.4365))
        p.closeSubpath()

        // Magnifier — inner (hole)
        p.move(to: pt(14, 19))
        p.addCurve(to: pt(16, 17), control1: pt(15.1046, 19), control2: pt(16, 18.1046))
        p.addCurve(to: pt(14, 15), control1: pt(16, 15.8954), control2: pt(15.1046, 15))
        p.addCurve(to: pt(12, 17), control1: pt(12.8954, 15), control2: pt(12, 15.8954))
        p.addCurve(to: pt(14, 19), control1: pt(12, 18.1046), control2: pt(12.8954, 19))
        p.closeSubpath()

        return p
    }
}

/// Person bust silhouette (head ring + shoulders crescent) traced from the
/// Figma contacts illustration (node 5895:4925, 80.41x80.41 viewBox). Meant to
/// be `.stroke()`d in white over the gradient card — see `ContactsEmptyState`.
/// The shoulders path is intentionally left open at the bottom (it runs off the
/// card edge in Figma); the head is a closed circle subpath.
struct ContactsPersonShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 80.41
        let sy = rect.height / 80.41
        func pt(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: x * sx, y: y * sy) }
        var p = Path()

        // Shoulders (open path, runs off the bottom edge)
        p.move(to: pt(71.7309, 80.4099))
        p.addLine(to: pt(71.7309, 69.1306))
        p.addCurve(to: pt(69.9067, 62.5267), control1: pt(71.7309, 66.693), control2: pt(71.1295, 64.4944))
        p.addCurve(to: pt(64.9199, 58.1175), control1: pt(68.6839, 60.5551), control2: pt(67.0269, 59.0934))
        p.addCurve(to: pt(51.9949, 53.3339), control1: pt(60.1203, 55.9029), control2: pt(55.8146, 54.3097))
        p.addCurve(to: pt(40.2528, 51.8721), control1: pt(48.2229, 52.366), control2: pt(44.3036, 51.8801))
        p.addCurve(to: pt(40.205, 51.8721), control1: pt(40.2528, 51.8721), control2: pt(40.221, 51.8721))
        p.addCurve(to: pt(40.1572, 51.8721), control1: pt(40.1891, 51.8721), control2: pt(40.1732, 51.8721))
        p.addCurve(to: pt(28.4152, 53.3339), control1: pt(36.1065, 51.8801), control2: pt(32.1872, 52.366))
        p.addCurve(to: pt(15.4902, 58.1175), control1: pt(24.5955, 54.3097), control2: pt(20.2858, 55.9029))
        p.addCurve(to: pt(10.5034, 62.5267), control1: pt(13.3832, 59.0934), control2: pt(11.7262, 60.5551))
        p.addCurve(to: pt(8.6792, 69.1306), control1: pt(9.28064, 64.4984), control2: pt(8.6792, 66.693))
        p.addLine(to: pt(8.6792, 80.4099))

        // Head (closed circle: cx 40.205, cy 30.1505, r 15.9322)
        p.addEllipse(in: CGRect(
            x: (40.205 - 15.9322) * sx,
            y: (30.1505 - 15.9322) * sy,
            width: 2 * 15.9322 * sx,
            height: 2 * 15.9322 * sy
        ))

        return p
    }
}

// MARK: - Contact chat "No transactions yet" illustration (node 3717:19045)

/// Invoice/document body with rounded corners and a notched top-right corner,
/// traced from Figma node 3811:2526 (89.3564x107.512 viewBox). Fill with white
/// at 10% opacity; the corner fold is drawn separately by `InvoiceDocFoldShape`.
struct InvoiceDocBodyShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 89.3564
        let sy = rect.height / 107.512
        func pt(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: x * sx, y: y * sy) }
        var p = Path()
        p.move(to: pt(62.3411, 0))
        p.addLine(to: pt(4.64917, 0))
        p.addCurve(to: pt(0, 3.94989), control1: pt(2.07804, 0), control2: pt(0, 1.75871))
        p.addLine(to: pt(0, 103.562))
        p.addCurve(to: pt(4.64917, 107.512), control1: pt(0, 105.753), control2: pt(2.07804, 107.512))
        p.addLine(to: pt(84.7065, 107.512))
        p.addCurve(to: pt(89.3556, 103.562), control1: pt(87.2776, 107.512), control2: pt(89.3556, 105.753))
        p.addLine(to: pt(89.3556, 22.1136))
        p.addLine(to: pt(62.3411, 0))
        p.closeSubpath()
        return p
    }
}

/// The folded top-right corner of the invoice document (Figma 3811:2526,
/// 89.3564x107.512 viewBox). Fill with the zk.money purple→blue gradient.
struct InvoiceDocFoldShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 89.3564
        let sy = rect.height / 107.512
        func pt(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: x * sx, y: y * sy) }
        var p = Path()
        p.move(to: pt(62.3418, 0))
        p.addLine(to: pt(62.3418, 19.144))
        p.addCurve(to: pt(65.9696, 22.1136), control1: pt(62.3418, 20.7873), control2: pt(63.962, 22.1136))
        p.addLine(to: pt(89.3563, 22.1136))
        p.addLine(to: pt(62.3418, 0))
        p.closeSubpath()
        return p
    }
}

/// The three "text lines" on the invoice document (Figma 3811:2529,
/// 71.9797x21.1809 viewBox). Meant to be `.stroke()`d in white with round caps.
struct InvoiceLinesShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 71.9797
        let sy = rect.height / 21.1809
        func pt(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: x * sx, y: y * sy) }
        var p = Path()
        for y in [20.7462, 10.5906, 0.434693] as [CGFloat] {
            p.move(to: pt(71.545, y))
            p.addLine(to: pt(0.434693, y))
        }
        return p
    }
}

/// The "$" glyph inside the coin badge (Figma 3811:2520, 40.7818x40.7818
/// viewBox) — an S-curve plus top/bottom ticks. Meant to be `.stroke()`d in
/// white with round caps/joins over the gradient circle.
struct DollarSignShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 40.7818
        let sy = rect.height / 40.7818
        func pt(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: x * sx, y: y * sy) }
        var p = Path()

        // S-curve (open path)
        p.move(to: pt(15.0814, 25.6573))
        p.addCurve(to: pt(20.264, 29.0802), control1: pt(15.9251, 27.6821), control2: pt(17.9258, 29.0802))
        p.addCurve(to: pt(25.8805, 24.669), control1: pt(23.3736, 29.0802), control2: pt(25.8805, 27.7785))
        p.addCurve(to: pt(19.9747, 20.6193), control1: pt(25.8805, 24.669), control2: pt(26.0251, 20.6193))
        p.addCurve(to: pt(14.6475, 16.2081), control1: pt(14.3342, 20.6193), control2: pt(14.6475, 16.2081))
        p.addCurve(to: pt(20.264, 11.7005), control1: pt(14.6475, 13.0986), control2: pt(17.1545, 11.7005))
        p.addCurve(to: pt(25.4466, 15.1234), control1: pt(22.6022, 11.7005), control2: pt(24.6029, 13.1227))

        // Bottom tick
        p.move(to: pt(20.2644, 29.0812))
        p.addLine(to: pt(20.2644, 31.3712))

        // Top tick
        p.move(to: pt(20.2644, 9.41243))
        p.addLine(to: pt(20.2644, 11.7024))

        return p
    }
}
