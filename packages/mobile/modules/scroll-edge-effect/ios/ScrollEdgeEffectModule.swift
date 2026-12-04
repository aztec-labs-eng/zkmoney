import ExpoModulesCore
import UIKit

/// UIKit's scroll edge effect under a band that floats over a scroll view's top edge, from iOS 26.
public final class ScrollEdgeEffectModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ScrollEdgeEffect")

    View(ScrollEdgeEffectView.self) {
      Prop("scrollView") { (view: ScrollEdgeEffectView, tag: Int?) in
        view.scrollViewTag = tag
      }
    }
  }
}

/// A band over a scroll view's top edge. UIKit draws a scroll view's edge effect under the elements of
/// a container that holds a `UIScrollEdgeElementContainerInteraction`, and it counts images, labels,
/// controls and glass as elements, which React Native's views are not. So the band holds one clear
/// image as large as itself, and the effect covers the whole band, whatever floats over it.
final class ScrollEdgeEffectView: ExpoView {
  /// The React tag of the scroll view under the band.
  var scrollViewTag: Int? {
    didSet { attach() }
  }

  /// Watches the scroll view's offset, to show the effect only once its content scrolls.
  private var offset: NSKeyValueObservation?

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    isUserInteractionEnabled = false
    let element = UIImageView(image: UIGraphicsImageRenderer(size: CGSize(width: 1, height: 1)).image { _ in })
    element.frame = bounds
    element.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    addSubview(element)
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    attach()
  }

  /// Ties the band to its scroll view once both exist. The tag can arrive before its scroll view has
  /// mounted, so the band tries again when it moves to a window.
  private func attach() {
    guard #available(iOS 26, *) else { return }
    guard let tag = scrollViewTag, let host = appContext?.findView(withTag: tag, ofType: UIView.self) else { return }
    // React Native's scroll view is a component view that holds the UIScrollView.
    guard let scrollView = host as? UIScrollView ?? host.subviews.lazy.compactMap({ $0 as? UIScrollView }).first else {
      return
    }
    // Soft, not automatic: from the iOS 27 SDK, automatic draws the hard style, an opaque band with a
    // line along its lower edge, so the bar would stand apart from the page.
    scrollView.topEdgeEffect.style = .soft
    // Under the band, UIKit draws the effect even at rest, where its own bars draw none.
    offset = scrollView.observe(\.contentOffset, options: .initial) { scrollView, _ in
      let hidden = scrollView.contentOffset.y + scrollView.adjustedContentInset.top <= 0
      if scrollView.topEdgeEffect.isHidden != hidden {
        scrollView.topEdgeEffect.isHidden = hidden
      }
    }
    if let interaction = interactions.lazy.compactMap({ $0 as? UIScrollEdgeElementContainerInteraction }).first {
      interaction.scrollView = scrollView
      return
    }
    let interaction = UIScrollEdgeElementContainerInteraction()
    interaction.edge = .top
    interaction.scrollView = scrollView
    addInteraction(interaction)
  }
}
