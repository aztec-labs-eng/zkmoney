---
category: Buttons
---
A small glass capsule with a 12px label, as "View all" beside a section title or "New request" at the end of a page title. `icon` puts a 12px glyph before the label and `trailingIcon` one after it; the padding is wider on the side without a glyph. `size="md"` is the larger capsule, a 14px label and glyph in a 34px pill, for a page's own action in `PageHeader`'s `trailing` where the frame asks for it, as "Add contact +". `tone="brand"` fills it with the brand gradient, as View beside a neutral Decline on a request row; `disabled` dims it while its action runs, as Decline all.

`size="control"` is the 32px capsule on the brighter `--surface-segment-selected` fill, with a 14px label and a 16px glyph, for a control that opens a panel over the page, as the Activity "Filters" pill with the `equalizer-line` glyph. `count` adds a small brand capsule (`CountBadge size="sm"`) after the label, as the number of filters applied; set `ariaLabel` to say what it counts, such as "Filters, 3 applied". `ariaExpanded`, `ariaControls` and `ariaHasPopup` pass through to the button for a trigger of a `Popover` or menu.

`iconOnly` shows just `icon` in a round capsule and makes `label` its accessible name, as Export CSV in the phone Activity header, where the title needs the room.

`size="lg"` is the 48px capsule with a 16px label on the `--surface-icon` fill, for a page's main pair, as Wallet's New payment and Add funds; with `tone="brand"` it carries the gradient. `tone="ghost"` drops the capsule and keeps a 14px label, as the "View all" under a list. `testId` lands on the button for e2e.

Use it for a light secondary action in a header or card. A screen's main action is `PrimaryGradientButton`.
