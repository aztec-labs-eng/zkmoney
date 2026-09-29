# Figma Code Connect templates

One `<Component>.figma.ts` per published Figma component, mapping it to the matching
`@obsidion/web-ds` export. With these published, the Figma MCP's `get_design_context` returns
`<TabBar ... />` instead of a raw layout, so screen work composes the design system instead of
rebuilding it (see the "Figma-driven UI work" rule in the root `CLAUDE.md`).

## Workflow

1. Publish the component to the team library in Figma. Code Connect only sees published components.
2. Give the agent the component's Figma URL (it must carry `node-id`). The agent runs the
   `figma-code-connect` skill, which reads the component's property definitions through the MCP and
   writes the template here. Property names and variant values come from Figma, never from memory.
3. `pnpm figma:typecheck` from `packages/design-system`.
4. `FIGMA_ACCESS_TOKEN=... pnpm figma:publish` from `packages/design-system`. The token needs Code
   Connect write scope on the file. Templates are parserless (`figma.code` tagged templates), so no
   `.figma.tsx` and no `figma.connect()`.

`figma.config.json` at the package root owns the include globs, the Dev Mode label, and the
`@obsidion/web-ds` import alias.

## Inventory

Every design-system component, its source, and its Figma component URL once mapped. A blank URL
means the component is not in Figma yet. `TopNavIconButton` shares the `GlassCircleButton` node: in
code it is that component with a 16px icon. `Icon` points at the Icons page, one `icon/<name>`
component per glyph. The two docs-only rows have no design-system source and stay unmapped until the
component moves here.

| Component                       | Source                                    | Figma URL                                                                        |
| ------------------------------- | ----------------------------------------- | -------------------------------------------------------------------------------- |
| `ActivityListRow`               | `src/components/ActivityListRow.tsx`      |                                                                                  |
| `AmountChipRow`                 | `src/components/Buttons.tsx`              |                                                                                  |
| `AmountSourceCard`              | `src/components/AmountSourceCard.tsx`     |                                                                                  |
| `AuroraBackground`              | `src/components/Backgrounds.tsx`          |                                                                                  |
| `CancelConfirmSheet`            | docs only                                 |                                                                                  |
| `Card`                          | `src/components/Card.tsx`                 | https://www.figma.com/design/pKKv849V8HOa9TCGaJ19Jh/Design-System?node-id=41-6   |
| `ComingSoonPill`                | `src/components/Rows.tsx`                 | https://www.figma.com/design/pKKv849V8HOa9TCGaJ19Jh/Design-System?node-id=34-6   |
| `ConfirmationSheetDetailRow`    | `src/components/Sheets.tsx`               |                                                                                  |
| `ConfirmationSheetHeader`       | `src/components/Sheets.tsx`               |                                                                                  |
| `ConfirmationSheetPartyCard`    | `src/components/Sheets.tsx`               |                                                                                  |
| `ConfirmationSheetSectionLabel` | `src/components/Sheets.tsx`               |                                                                                  |
| `ConfirmationSheetShell`        | `src/components/Sheets.tsx`               |                                                                                  |
| `ContactRow`                    | `src/components/Rows.tsx`                 | https://www.figma.com/design/pKKv849V8HOa9TCGaJ19Jh/Design-System?node-id=34-29  |
| `DestructiveActionButton`       | `src/components/Buttons.tsx`              |                                                                                  |
| `DoubleCheckIcon`               | `src/components/Effects.tsx`              |                                                                                  |
| `GlassCircleButton`             | `src/components/GlassCircle.tsx`          | https://www.figma.com/design/pKKv849V8HOa9TCGaJ19Jh/Design-System?node-id=31-7   |
| `GlassRowCard`                  | `src/components/Effects.tsx`              |                                                                                  |
| `GradientInitialAvatar`         | `src/components/Avatars.tsx`              | https://www.figma.com/design/pKKv849V8HOa9TCGaJ19Jh/Design-System?node-id=33-19  |
| `GradientSpinner`               | `src/components/Effects.tsx`              |                                                                                  |
| `GradientText`                  | `src/components/GradientText.tsx`         |                                                                                  |
| `GradientToggle`                | `src/components/Buttons.tsx`              |                                                                                  |
| `HomeQuickActionsRow`           | `src/components/Buttons.tsx`              |                                                                                  |
| `Icon`                          | `src/components/Icon.tsx`                 | https://www.figma.com/design/pKKv849V8HOa9TCGaJ19Jh/Design-System?node-id=19-2   |
| `IconCircle`                    | `src/components/GlassCircle.tsx`          | https://www.figma.com/design/pKKv849V8HOa9TCGaJ19Jh/Design-System?node-id=31-10  |
| `LiquidGlassPill`               | `src/components/LiquidGlassPill.tsx`      |                                                                                  |
| `ListRow`                       | `src/components/Rows.tsx`                 | https://www.figma.com/design/pKKv849V8HOa9TCGaJ19Jh/Design-System?node-id=35-86  |
| `ModalBackground`               | `src/components/Backgrounds.tsx`          |                                                                                  |
| `OnchainPrivacyBanner`          | `src/components/OnchainPrivacyBanner.tsx` |                                                                                  |
| `PaymentMethodGrid`             | `src/components/PaymentMethodGrid.tsx`    |                                                                                  |
| `PrimaryGradientButton`         | `src/components/Buttons.tsx`              | https://www.figma.com/design/pKKv849V8HOa9TCGaJ19Jh/Design-System?node-id=24-92  |
| `ProfileBackground`             | `src/components/Backgrounds.tsx`          |                                                                                  |
| `PromoBanner`                   | `src/components/PromoBanner.tsx`          |                                                                                  |
| `PurpleBlueGradientBackground`  | `src/components/Backgrounds.tsx`          |                                                                                  |
| `RadialPurpleBackground`        | `src/components/Backgrounds.tsx`          |                                                                                  |
| `RowChevron`                    | `src/components/GlassCircle.tsx`          | https://www.figma.com/design/pKKv849V8HOa9TCGaJ19Jh/Design-System?node-id=31-13  |
| `ScreenNavBar`                  | `src/components/NavBars.tsx`              | https://www.figma.com/design/pKKv849V8HOa9TCGaJ19Jh/Design-System?node-id=39-59  |
| `SearchResultRow`               | `src/components/Rows.tsx`                 | https://www.figma.com/design/pKKv849V8HOa9TCGaJ19Jh/Design-System?node-id=35-87  |
| `SettingsRow`                   | `src/components/Rows.tsx`                 | https://www.figma.com/design/pKKv849V8HOa9TCGaJ19Jh/Design-System?node-id=34-28  |
| `SheetDragHandle`               | `src/components/Sheets.tsx`               |                                                                                  |
| `SheetSurface`                  | `src/components/Sheets.tsx`               |                                                                                  |
| `Shimmer`                       | `src/components/Effects.tsx`              |                                                                                  |
| `Spinner`                       | `src/components/Effects.tsx`              |                                                                                  |
| `StatusBadge`                   | `src/components/StatusPill.tsx`           | https://www.figma.com/design/pKKv849V8HOa9TCGaJ19Jh/Design-System?node-id=27-31  |
| `StatusPill`                    | `src/components/StatusPill.tsx`           | https://www.figma.com/design/pKKv849V8HOa9TCGaJ19Jh/Design-System?node-id=26-7   |
| `StoryRingAvatar`               | `src/components/Avatars.tsx`              | https://www.figma.com/design/pKKv849V8HOa9TCGaJ19Jh/Design-System?node-id=33-36  |
| `TabBar`                        | `src/components/TabBar.tsx`               | https://www.figma.com/design/pKKv849V8HOa9TCGaJ19Jh/Design-System?node-id=29-179 |
| `TabBarShell`                   | `src/components/TabBar.tsx`               | https://www.figma.com/design/pKKv849V8HOa9TCGaJ19Jh/Design-System?node-id=30-119 |
| `TitleGradientText`             | `src/components/GradientText.tsx`         |                                                                                  |
| `TitledGlassRowCard`            | `src/components/Effects.tsx`              |                                                                                  |
| `Toast`                         | `src/components/Toast.tsx`                |                                                                                  |
| `TopNavBar`                     | `src/components/NavBars.tsx`              | https://www.figma.com/design/pKKv849V8HOa9TCGaJ19Jh/Design-System?node-id=38-9   |
| `TopNavBarStackedTitle`         | `src/components/NavBars.tsx`              | https://www.figma.com/design/pKKv849V8HOa9TCGaJ19Jh/Design-System?node-id=38-6   |
| `TopNavIconButton`              | `src/components/NavBars.tsx`              | https://www.figma.com/design/pKKv849V8HOa9TCGaJ19Jh/Design-System?node-id=31-7   |
| `TransactionKindChip`           | `src/components/TransactionKindChip.tsx`  |                                                                                  |
| `TransferAmountCard`            | `src/components/AmountSourceCard.tsx`     |                                                                                  |
| `TwoPartyAmountCard`            | `src/components/TwoPartyAmountCard.tsx`   |                                                                                  |
| `TxRaceTerminalPill`            | docs only                                 |                                                                                  |
| `ZkMoneyRoot`                   | `src/components/ZkMoneyRoot.tsx`          |                                                                                  |
