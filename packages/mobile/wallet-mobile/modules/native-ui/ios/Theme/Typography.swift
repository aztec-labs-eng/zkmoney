import SwiftUI

/// Semantic typography vocabulary for the SwiftUI native UI.
///
/// Use `Font.appXxx` rather than `.font(.system(size:weight:))`. Each token resolves
/// to a Sen or Inter variant scaled with iOS Dynamic Type via `Font.scaledSen` /
/// `Font.scaledInter` (see `FontLoader.swift`).
///
/// Token *names* are stable; token *values* (font, size, weight) may shift after a
/// designer Figma walkthrough — call sites do not change in that case.
///
/// Long-tail policy: `.font(.system(...))` patterns with ≥10 uses get a token; smaller
/// patterns either migrate to the nearest-fit token or are listed in
/// `Theme/EXEMPT_FONT_SITES.md` with a justification.
///
/// See `docs/plans/2026-04-27-002-refactor-swift-theme-tokens-typography-plan.md`.
extension Font {
    // MARK: - Display / hero

    /// 50pt Sen semibold — transaction amount on the activity detail sheet.
    static let appHero = Font.scaledSen(50, weight: .semibold, relativeTo: .largeTitle)

    /// 32pt Sen semibold — large emphatic numerals (e.g. balance hero).
    static let appDisplay = Font.scaledSen(32, weight: .semibold, relativeTo: .largeTitle)

    // MARK: - Title family

    /// 24pt Sen semibold — top-level section titles.
    static let appTitleMedium = Font.scaledSen(24, weight: .semibold, relativeTo: .title2)

    /// 20pt Sen semibold — secondary section titles.
    static let appTitleSmall = Font.scaledSen(20, weight: .semibold, relativeTo: .title3)

    /// 18pt Sen semibold — section headers within a screen.
    static let appSectionHead = Font.scaledSen(18, weight: .semibold, relativeTo: .headline)

    /// 18pt Sen medium — section headers when a softer weight reads better.
    static let appSectionHeadMedium = Font.scaledSen(18, weight: .medium, relativeTo: .headline)

    /// 16pt Sen semibold — card titles, primary CTAs, button labels.
    static let appCardTitle = Font.scaledSen(16, weight: .semibold, relativeTo: .headline)

    /// 16pt Sen medium — card titles when a softer weight reads better.
    static let appCardTitleMedium = Font.scaledSen(16, weight: .medium, relativeTo: .headline)

    // MARK: - Body family

    /// 14pt Inter regular — body text.
    static let appBody = Font.scaledInter(14, relativeTo: .body)

    /// 14pt Inter medium — body text and inline action labels.
    static let appBodyMedium = Font.scaledInter(14, weight: .medium, relativeTo: .body)

    /// 14pt Inter semibold — emphasised body text and secondary CTAs.
    static let appBodySemibold = Font.scaledInter(14, weight: .semibold, relativeTo: .body)

    /// 13pt Inter regular — dense rows and inline labels.
    static let appBodySmall = Font.scaledInter(13, relativeTo: .callout)

    // MARK: - Caption / micro

    /// 12pt Inter regular — small auxiliary copy.
    static let appCaption = Font.scaledInter(12, relativeTo: .caption)

    /// 12pt Inter medium — labels, captions, pill text.
    static let appCaptionMedium = Font.scaledInter(12, weight: .medium, relativeTo: .caption)

    /// 11pt Inter regular — smallest meta copy.
    static let appMicro = Font.scaledInter(11, relativeTo: .caption2)
}

// MARK: - EXEMPT_FONT_SITES
// `.font(.system(...))` call sites that don't fit the vocabulary are tracked in
// `Theme/EXEMPT_FONT_SITES.md`, parsed by `scripts/check-theme-drift.sh`.
