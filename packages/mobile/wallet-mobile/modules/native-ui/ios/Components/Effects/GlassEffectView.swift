import SwiftUI
import UIKit

/// UIViewRepresentable wrapping UIVisualEffectView for blur/glass effects (iOS 15+ fallback).
struct GlassEffectView: UIViewRepresentable {
    let style: UIBlurEffect.Style
    var tintColor: UIColor?
    var tintAlpha: CGFloat = 0.1

    func makeUIView(context: Context) -> UIVisualEffectView {
        let blurEffect = UIBlurEffect(style: style)
        let view = UIVisualEffectView(effect: blurEffect)

        if let tint = tintColor {
            let tintView = UIView()
            tintView.backgroundColor = tint.withAlphaComponent(tintAlpha)
            tintView.translatesAutoresizingMaskIntoConstraints = false
            view.contentView.addSubview(tintView)
            NSLayoutConstraint.activate([
                tintView.topAnchor.constraint(equalTo: view.contentView.topAnchor),
                tintView.bottomAnchor.constraint(equalTo: view.contentView.bottomAnchor),
                tintView.leadingAnchor.constraint(equalTo: view.contentView.leadingAnchor),
                tintView.trailingAnchor.constraint(equalTo: view.contentView.trailingAnchor),
            ])
        }

        return view
    }

    func updateUIView(_ uiView: UIVisualEffectView, context: Context) {}
}

// MARK: - iOS 26 Liquid Glass modifiers

/// Capsule-shaped Liquid Glass with fallback for older iOS.
struct LiquidGlassCapsuleModifier: ViewModifier {
    var fallbackColor: Color
    var tintColor: Color? = nil
    var tintOpacity: Double = 0
    var shadowColor: Color? = nil
    var shadowRadius: CGFloat? = nil

    func body(content: Content) -> some View {
        if #available(iOS 26, *) {
            if let tintColor {
                content
                    .glassEffect(.regular.tint(tintColor.opacity(tintOpacity)), in: .capsule)
                    .environment(\.colorScheme, .light)
            } else {
                content
                    .glassEffect(.clear, in: .capsule)
                    .environment(\.colorScheme, .light)
            }
        } else {
            let base = content
                .background(fallbackColor)
                .overlay(
                    Capsule()
                        .strokeBorder(Color.white.opacity(0.08), lineWidth: 1)
                )
                .clipShape(Capsule())
            if let sc = shadowColor, let sr = shadowRadius {
                base.shadow(color: sc, radius: sr, x: 0, y: 0)
            } else {
                base
            }
        }
    }
}

/// Circle-shaped Liquid Glass with fallback for older iOS.
struct LiquidGlassCircleModifier: ViewModifier {
    var fallbackColor: Color
    var isProminent: Bool = false
    var shadowColor: Color? = nil
    var shadowRadius: CGFloat? = nil

    func body(content: Content) -> some View {
        if #available(iOS 26, *) {
            let glass = content
                .glassEffect(.clear, in: .circle)
                .environment(\.colorScheme, .light)
            if isProminent {
                glass.overlay(
                    Circle()
                        .fill(Color.white.opacity(0.12))
                        .allowsHitTesting(false)
                )
            } else {
                glass
            }
        } else {
            let base = content
                .background(
                    ZStack {
                        fallbackColor
                        if isProminent {
                            Color.white.opacity(0.08)
                        }
                    }
                )
                .overlay(
                    Circle()
                        .strokeBorder(Color.white.opacity(isProminent ? 0.15 : 0.08), lineWidth: 1)
                )
                .clipShape(Circle())
            if let sc = shadowColor, let sr = shadowRadius {
                base.shadow(color: sc, radius: sr, x: 0, y: 0)
            } else {
                base
            }
        }
    }
}

/// Rounded-rectangle Liquid Glass with fallback for older iOS.
struct LiquidGlassRoundedRectModifier: ViewModifier {
    var cornerRadius: CGFloat
    var fallbackColor: Color
    var darkMode: Bool = false

    func body(content: Content) -> some View {
        if #available(iOS 26, *) {
            content
                .glassEffect(.clear, in: .rect(cornerRadius: cornerRadius))
                .environment(\.colorScheme, darkMode ? .dark : .light)
        } else {
            content
                .background(fallbackColor)
                .clipShape(RoundedRectangle(cornerRadius: cornerRadius))
        }
    }
}

/// Conditional capsule Liquid Glass (for active tab pill).
struct ConditionalLiquidGlassCapsuleModifier: ViewModifier {
    var isActive: Bool
    var fallbackColor: Color
    var tintColor: Color? = nil
    var tintOpacity: Double = 0

    func body(content: Content) -> some View {
        if isActive {
            if #available(iOS 26, *) {
                content
                    .glassEffect(.clear, in: .capsule)
                    .environment(\.colorScheme, .light)
            } else {
                content
                    .background(fallbackColor)
                    .clipShape(Capsule())
            }
        } else {
            content
        }
    }
}
