import SwiftUI

/// Pill-shaped toggle. ON: purple→cyan gradient track + white knob. OFF:
/// translucent white track + dim knob.
struct GradientToggle: View {
    @Binding var isOn: Bool

    var body: some View {
        Button(action: { isOn.toggle() }) {
            ZStack(alignment: isOn ? .trailing : .leading) {
                Capsule()
                    .fill(trackStyle)
                    .frame(width: 64, height: 28)

                Circle()
                    .fill(isOn ? Color.white : AppTheme.secondaryText)
                    .frame(width: 24, height: 24)
                    .padding(.horizontal, 2)
            }
        }
        .buttonStyle(.plain)
        .animation(.easeInOut(duration: 0.18), value: isOn)
    }

    private var trackStyle: AnyShapeStyle {
        if isOn {
            return AnyShapeStyle(AppTheme.purpleCyanGradient)
        } else {
            return AnyShapeStyle(Color.white.opacity(0.1))
        }
    }
}

// MARK: - Preview

#Preview("On") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        GradientToggle(isOn: .constant(true))
    }
}

#Preview("Off") {
    ZStack {
        AppTheme.backgroundGradient.ignoresSafeArea()
        GradientToggle(isOn: .constant(false))
    }
}
