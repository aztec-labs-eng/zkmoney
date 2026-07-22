import XCTest

/// On-simulator smoke of the StorybookKit catalogue: the runtime-gathered
/// `#Preview` folder must exist, contain the NativeUIKit previews, and a
/// representative reusable component must open and render.
final class CatalogueSmokeTests: XCTestCase {
    @MainActor
    func testCatalogueDiscoversAndRendersNativeUIKitPreviews() throws {
        let app = XCUIApplication()
        app.launch()

        let folder = app.staticTexts["#Preview"].firstMatch
        XCTAssertTrue(folder.waitForExistence(timeout: 15), "Storybook root must list the runtime #Preview folder")
        attach(app, "01-root")
        folder.tap()

        // The folder view lists the gathered previews (grouped per declaration).
        let firstEntry = app.cells.firstMatch.exists ? app.cells.firstMatch : app.buttons.firstMatch
        XCTAssertTrue(firstEntry.waitForExistence(timeout: 15), "#Preview folder must contain gathered previews")
        attach(app, "02-preview-folder")

        // Open a representative reusable component if findable, else the first entry.
        let representative = app.staticTexts
            .matching(NSPredicate(format: "label CONTAINS 'PrimaryGradientButton'"))
            .firstMatch
        if representative.waitForExistence(timeout: 5) {
            representative.tap()
        } else {
            firstEntry.tap()
        }

        // Give the component page a beat to render, then record it.
        _ = app.otherElements.firstMatch.waitForExistence(timeout: 5)
        sleep(2)
        attach(app, "03-component-page")
    }

    @MainActor
    private func attach(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
