import SwiftUI

/// Centered-title top nav used across Activity, Notifications, and other tab
/// screens. Leading and trailing slots take any view — typically a
/// `GlassCircleButton` or `GradientInitialAvatar`. The center is also a slot,
/// so callers can use the `String` convenience init for a plain title or pass
/// a custom view (e.g. `TopNavBarStackedTitle` for a name + handle stack).
struct TopNavBar<Title: View, Leading: View, Trailing: View>: View {
    @ViewBuilder let title: () -> Title
    @ViewBuilder let leading: () -> Leading
    @ViewBuilder let trailing: () -> Trailing

    var body: some View {
        ZStack {
            title()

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

// MARK: - String-title convenience

/// Default text title view rendered by the String-title `TopNavBar` init.
struct TopNavBarTitle: View {
    let text: String
    var body: some View {
        Text(text)
            .font(.system(size: 18, weight: .semibold))
            .tracking(0.3)
            .foregroundColor(.white)
    }
}

extension TopNavBar where Title == TopNavBarTitle {
    init(
        title: String,
        @ViewBuilder leading: @escaping () -> Leading,
        @ViewBuilder trailing: @escaping () -> Trailing
    ) {
        self.init(
            title: { TopNavBarTitle(text: title) },
            leading: leading,
            trailing: trailing
        )
    }
}

extension TopNavBar where Title == TopNavBarTitle, Trailing == EmptyView {
    init(title: String, @ViewBuilder leading: @escaping () -> Leading) {
        self.init(title: title, leading: leading, trailing: { EmptyView() })
    }
}

extension TopNavBar where Title == TopNavBarTitle, Leading == EmptyView {
    init(title: String, @ViewBuilder trailing: @escaping () -> Trailing) {
        self.init(title: title, leading: { EmptyView() }, trailing: trailing)
    }
}

// MARK: - Stacked title (name + handle)

/// Two-line center title — bold name on top, faint @handle below. Used by
/// the contact-detail screen.
struct TopNavBarStackedTitle: View {
    let name: String
    let handle: String

    var body: some View {
        VStack(spacing: 0) {
            Text(name)
                .font(.system(size: 18, weight: .semibold))
                .tracking(0.3)
                .foregroundColor(.white)
            Text(handle)
                .font(.system(size: 12, weight: .medium))
                .foregroundColor(AppTheme.secondaryText)
        }
    }
}

// MARK: - Common icon button helper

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
