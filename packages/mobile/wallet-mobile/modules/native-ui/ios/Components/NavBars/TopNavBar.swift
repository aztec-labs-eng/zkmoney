import SwiftUI

struct TopNavBar<Leading: View, Trailing: View>: View {
    let title: String
    @ViewBuilder let leading: () -> Leading
    @ViewBuilder let trailing: () -> Trailing

    var body: some View {
        ZStack {
            Text(title)
                .font(.system(size: 18, weight: .semibold))
                .tracking(0.3)
                .foregroundColor(.white)

            HStack {
                leading()
                Spacer()
                trailing()
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 20)
        .padding(.bottom, 13)
    }
}

extension TopNavBar where Trailing == EmptyView {
    init(title: String, @ViewBuilder leading: @escaping () -> Leading) {
        self.init(title: title, leading: leading, trailing: { EmptyView() })
    }
}

extension TopNavBar where Leading == EmptyView {
    init(title: String, @ViewBuilder trailing: @escaping () -> Trailing) {
        self.init(title: title, leading: { EmptyView() }, trailing: trailing)
    }
}

struct TopNavIconButton: View {
    let systemName: String
    let accessibilityLabel: String
    let action: () -> Void

    var body: some View {
        GlassCircleButton(action: action, accessibilityLabel: accessibilityLabel) {
            Image(systemName: systemName)
                .font(.system(size: 16, weight: .semibold))
                .foregroundColor(.white)
        }
    }
}
