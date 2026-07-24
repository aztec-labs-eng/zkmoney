import XCTest

/// Walks the StorybookKit catalogue and screenshots every `#Preview` of the key screen files below.
/// CI runs it alone (`-only-testing:StorybookAppUITests/ScreenshotCatalogueTests`) with
/// `TEST_RUNNER_SCREENSHOT_CATALOGUE=1`; without that env var the test skips, so a plain
/// `xcodebuild test` stays the quick catalogue smoke.
///
/// Navigation contract (swift-storybook 2.9.1): the root list is `.searchable`; searching a file
/// stem surfaces a "Search Result" folder titled `<File>.swift`; expanding it lists one row per
/// `#Preview`, captioned `NativeUIKit/<File>.swift:<line>`; tapping a row pushes the preview with
/// its `#Preview` title as the inline navigation title.
final class ScreenshotCatalogueTests: XCTestCase {

  /// Key screen files (top-level ContentViews + primary sheets/views). Every `#Preview` in each
  /// file is captured. Keep entries in sync with renames under `ios/Screens/` — a missing file
  /// fails the test so drift is visible, not silently dropped from the gallery.
  private static let keyScreenFiles: [String] = [
    "BootLoadingContentView.swift",
    "OnboardingV3WelcomeContentView.swift",
    "OnboardingV3TutorialContentView.swift",
    "StoryReelView.swift",
    "ConnectWalletContentView.swift",
    "HomeBalanceSection.swift",
    "HomeGetStartedView.swift",
    "HomeTransactionsCard.swift",
    "ActivityView.swift",
    "ActivityTransactionDetailSheet.swift",
    "NotificationsView.swift",
    "NewPaymentContentView.swift",
    "ContactsView.swift",
    "ContactDetailContentView.swift",
    "ContactAmountFlowContentView.swift",
    "ContactConfirmationSheet.swift",
    "SendSuccessView.swift",
    "ClaimPaylinkContentView.swift",
    "SendFundsLinkContentView.swift",
    "ReceiveMoneyLinkContentView.swift",
    "RequestPayContentView.swift",
    "ReceiveDetailContentView.swift",
    "AddFundsSheetContentView.swift",
    "ManualTransferContentView.swift",
    "WithdrawFundsContentView.swift",
    "OnchainWithdrawContentView.swift",
    "WalletDetailContentView.swift",
    "ProfileTabContentView.swift",
    "QRCodeView.swift",
    "QRScannerView.swift",
    "AccountPrivacyContentView.swift",
    "SecurityPrivacyContentView.swift",
    "EditTagSheetContentView.swift",
    "ErrorModalContentView.swift",
  ]

  private var shotCounter = 0

  override func setUpWithError() throws {
    continueAfterFailure = true
    try XCTSkipUnless(
      ProcessInfo.processInfo.environment["SCREENSHOT_CATALOGUE"] == "1",
      "Screenshot walk only runs when TEST_RUNNER_SCREENSHOT_CATALOGUE=1 is set (CI)"
    )
  }

  @MainActor
  func testCaptureKeyScreens() throws {
    let app = XCUIApplication()
    app.launch()
    popToRoot(app)

    var missing: [String] = []
    var captured = 0

    for file in Self.keyScreenFiles {
      let count = captureFile(app, file: file)
      if count == 0 {
        missing.append(file)
      }
      captured += count
    }

    let summary = """
      captured: \(captured)
      missing files (\(missing.count)):
      \(missing.joined(separator: "\n"))
      """
    let summaryAttachment = XCTAttachment(string: summary)
    summaryAttachment.name = "capture-summary"
    summaryAttachment.lifetime = .keepAlways
    add(summaryAttachment)

    XCTAssertTrue(missing.isEmpty, "No previews captured for: \(missing.joined(separator: ", "))")
    XCTAssertGreaterThan(captured, 0, "Screenshot walk captured nothing")
  }

  // MARK: - Per-file walk

  /// Searches for `file`, expands its search-result folder, screenshots each preview row.
  /// Returns the number of screenshots taken.
  @MainActor
  private func captureFile(_ app: XCUIApplication, file: String) -> Int {
    let rowQuery = app.staticTexts.matching(
      NSPredicate(format: "label BEGINSWITH %@", "NativeUIKit/\(file):")
    )
    guard openFolder(app, file: file, rowQuery: rowQuery) else { return 0 }

    // The results list virtualizes — only rendered rows exist in the accessibility tree — so
    // walk by exact caption label ("NativeUIKit/<File>.swift:<line>"), swiping up to surface
    // more rows until two consecutive swipes reveal nothing new.
    let stem = file.replacingOccurrences(of: ".swift", with: "")
    var visited = Set<String>()
    var taken = 0
    var quietSwipes = 0
    while quietSwipes < 2 {
      let fresh = rowQuery.allElementsBoundByIndex
        .compactMap { $0.exists ? $0.label : nil }
        .filter { !visited.contains($0) }
      if fresh.isEmpty {
        app.swipeUp()
        quietSwipes += 1
        continue
      }
      quietSwipes = 0
      for label in fresh {
        visited.insert(label)
        if capturePreview(app, stem: stem, label: label, file: file, rowQuery: rowQuery) {
          taken += 1
        }
      }
    }
    return taken
  }

  /// Makes the file's caption rows reachable: relaunches a dead app, runs the search, and
  /// expands the file's search-result folder.
  @MainActor
  private func openFolder(_ app: XCUIApplication, file: String, rowQuery: XCUIElementQuery) -> Bool {
    if app.state != .runningForeground {
      app.launch()
    }
    if rowQuery.firstMatch.exists { return true }
    guard search(app, query: file.replacingOccurrences(of: ".swift", with: "")) else { return false }
    let folderRow = app.staticTexts[file].firstMatch
    guard folderRow.waitForExistence(timeout: 10) else { return false }
    if rowQuery.count == 0 {
      folderRow.tap()
    }
    return rowQuery.firstMatch.waitForExistence(timeout: 10)
  }

  /// Taps one preview row, screenshots the pushed page, pops back. A preview that crashes the
  /// host app (e.g. camera access under TCC) is skipped after relaunch + re-open.
  @MainActor
  private func capturePreview(
    _ app: XCUIApplication, stem: String, label: String, file: String, rowQuery: XCUIElementQuery
  ) -> Bool {
    let row = app.staticTexts[label].firstMatch
    if !row.waitForExistence(timeout: 3) {
      guard openFolder(app, file: file, rowQuery: rowQuery), row.waitForExistence(timeout: 3) else {
        return false
      }
    }
    scrollIntoView(app, element: row)
    guard row.isHittable else { return false }
    let lineRef = label.components(separatedBy: ":").last ?? "?"
    row.tap()

    // Preview content loads lazily on appear; give it a beat to render.
    Thread.sleep(forTimeInterval: 1.5)

    guard app.state == .runningForeground else {
      XCTContext.runActivity(named: "app died on \(stem) L\(lineRef) — relaunching, preview skipped") { _ in }
      _ = openFolder(app, file: file, rowQuery: rowQuery)
      return false
    }

    // Full-bleed screens hide the navigation bar; querying .identifier on a matchless
    // firstMatch is a throwing snapshot lookup that aborts the test, so gate on .exists.
    let navBar = app.navigationBars.firstMatch
    let navTitle = navBar.exists ? navBar.identifier : ""
    shotCounter += 1
    let title = navTitle.isEmpty ? "L\(lineRef)" : navTitle
    let shot = XCTAttachment(screenshot: app.screenshot())
    shot.name = String(format: "%03d %@ — %@", shotCounter, stem, title)
    shot.lifetime = .keepAlways
    add(shot)
    popOnce(app)
    return true
  }

  // MARK: - Navigation helpers

  /// Focuses the root search field and types `query`, replacing any prior text.
  /// Retries focus a few times — simulator keyboard attach is the classic flake.
  @MainActor
  private func search(_ app: XCUIApplication, query: String) -> Bool {
    let field = app.searchFields.firstMatch
    for attempt in 0..<3 {
      if !field.waitForExistence(timeout: 10) {
        popToRoot(app)
        if attempt == 1, !field.exists {
          // Stuck on a page the pop swipe can't escape — cold relaunch and pop the auto-opened page.
          app.terminate()
          app.launch()
          popToRoot(app)
        }
        continue
      }
      if !field.isHittable {
        app.swipeDown()
      }
      field.tap()
      let clear = field.buttons["Clear text"]
      if clear.exists {
        clear.tap()
        field.tap()
      }
      if app.keyboards.firstMatch.waitForExistence(timeout: 5) {
        field.typeText(query)
        return true
      }
      XCTContext.runActivity(named: "search focus retry \(attempt + 1)") { _ in }
    }
    return false
  }

  @MainActor
  private func scrollIntoView(_ app: XCUIApplication, element: XCUIElement) {
    var swipes = 0
    while element.exists && !element.isHittable && swipes < 8 {
      app.swipeUp()
      swipes += 1
    }
  }

  /// Pops one pushed page. The back button lives in the nav bar, which full-bleed screens hide —
  /// fall back to the interactive left-edge pop swipe.
  @MainActor
  private func popOnce(_ app: XCUIApplication) {
    let back = app.navigationBars.firstMatch.buttons.firstMatch
    if back.waitForExistence(timeout: 3) {
      back.tap()
    } else {
      edgeSwipeBack(app)
    }
  }

  @MainActor
  private func edgeSwipeBack(_ app: XCUIApplication) {
    let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.01, dy: 0.5))
    let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5))
    start.press(forDuration: 0.05, thenDragTo: end)
  }

  /// StorybookKit auto-opens the last visited page on launch; pop until the root search field
  /// is reachable, escaping nav-bar-less pages via the edge swipe.
  @MainActor
  private func popToRoot(_ app: XCUIApplication) {
    for _ in 0..<4 {
      if app.searchFields.firstMatch.exists { return }
      let back = app.navigationBars.firstMatch.buttons.firstMatch
      if back.exists {
        back.tap()
      } else {
        edgeSwipeBack(app)
      }
    }
  }
}
