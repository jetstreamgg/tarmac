# Earn marketplace — QA cases, Figma coverage & e2e curation

Covers `/earn` (the marketplace index): hero, featured cards, opportunities
table, filters, the requires-action section, restricted regions, and deep-link
contracts (`?token=`, `#earn-opportunities`). Product detail pages (`/earn/savings`,
`/earn/vaults/...`, etc.) belong to the Earn product-pages pass (goal item 4).

## 1. Figma coverage map

Swept 2026-08-26 via Figma MCP against Sky App UI (`1aCQfCwuGx90hVwGcD2ZLS`),
section `🟢 Earn page` (`772:56592`).

| Frame (node)                                            | Surface                                     | Status      | Notes                                                   |
| ------------------------------------------------------- | ------------------------------------------- | ----------- | ------------------------------------------------------- |
| Earn / Default view (`1036:201228`)                     | Hero + featured cards + opportunities table | implemented | `EarnPage.tsx`                                          |
| Earn / Default view / "Low" risk hover (`1036:201512`)  | Risk filter hover + tooltip                 | implemented | `EarnTableFilters` + `RiskTierDetails`                  |
| Risk profile tooltip (`1036:201215`)                    | Risk tier explainer                         | implemented | Shared product component                                |
| Earn / Filtering (Network + stablecoin) (`1036:201582`) | URL + dropdown filters                      | implemented | `useEarnTableState`, `EarnTableFilters`                 |
| Earn (Only one highlighted) (`1036:201301`)             | Featured card emphasis                      | implemented | `EarnFeaturedCards.tsx`                                 |
| Earn (US regulations) (`1036:201400`)                   | Geo-restricted + unavailable sections       | superseded  | Replaced by `5068:95457` (APP-736): no separate section |
| Earn, restricted region (`5068:95457`)                  | One list, featured cards say "View"         | implemented | `EarnPage.tsx`, `EarnFeaturedCards.tsx`                 |

**Status legend:** `implemented` · `partial` · `missing` · `deferred` · `superseded`

No `missing` or `deferred` marketplace frames in the swept section.

---

## 2. Behavioral QA matrix

| #    | Case                                                       | Verdict  | Evidence                                                             |
| ---- | ---------------------------------------------------------- | -------- | -------------------------------------------------------------------- |
| A-1  | Default marketplace mounts hero, featured cards, table     | **pass** | `earn-marketplace.spec.ts` smoke                                     |
| A-2  | `?token=` URL filter narrows visible rows                  | **pass** | `EarnPage.test.tsx`, `earn-marketplace.spec.ts`                      |
| A-3  | Risk filter persisted in localStorage                      | **pass** | `EarnPage.test.tsx`, `useEarnTableState.test.tsx`                    |
| A-4  | Clear-filters control counts hidden rows                   | **pass** | `EarnPage.test.tsx`                                                  |
| A-5  | `#earn-opportunities` deep link scrolls to heading         | **pass** | `EarnPage.test.tsx`                                                  |
| A-6  | Filter edit drops hash (no re-scroll)                      | **pass** | `EarnPage.test.tsx`                                                  |
| A-7  | Row click navigates to product detail                      | **pass** | `network-switching.spec.ts`, `earn-marketplace.spec.ts`              |
| A-8  | Restricted region: one list, every product opens           | **pass** | `EarnPage.test.tsx`, `restricted-region.spec.ts`                     |
| A-9  | Matured Pendle "Requires action" section                   | **pass** | `EarnPage.test.tsx` (mocked matured positions)                       |
| A-10 | Earn marketplace never auto-switches network on nav        | **pass** | `network-switching.spec.ts` A2 control                               |
| A-11 | Mobile marketplace layout                                  | **n/e**  | No shippable mobile-specific earn comp beyond responsive breakpoints |
| A-12 | Restricted region: featured cards say "View"               | **pass** | `EarnFeaturedCards.test.tsx`, `EarnPage.test.tsx`                    |
| A-13 | Restricted region: matured and ended positions stay listed | **pass** | `EarnPage.test.tsx`                                                  |
| A-14 | Failed Fixed Yield read shows "–", not $0.00               | **pass** | `failedPositionReads.test.tsx`                                       |

---

## 3. e2e promotion table

Specs: `src/test/e2e/tests/earn-marketplace.spec.ts` · contracts `earn-*.contract.ts` ·
page object `pages/EarnMarketplacePage.ts`.

### Promotions

| #   | Spec                                                                                              | Contract                     | Covers (§2) | Why promoted                                                 |
| --- | ------------------------------------------------------------------------------------------------- | ---------------------------- | ----------- | ------------------------------------------------------------ |
| 1   | smoke: marketplace shell                                                                          | `earn-marketplace-default`   | A-1         | Core destination; catches route/build breakage               |
| 2   | smoke: token URL filter                                                                           | `earn-marketplace-filter`    | A-2, A-4    | Public deep-link API from Portfolio idle supply              |
| 3   | smoke: row navigates to savings detail                                                            | `earn-marketplace-drilldown` | A-7         | Drill-down IA contract                                       |
| 4   | restricted: one list, products open (`restricted-region.spec.ts`)                                 | `restricted-product`         | A-8         | A restricted user must still reach every product to withdraw |
| 5   | restricted: five product pages ask for a wallet, then are view only (`restricted-region.spec.ts`) | `restricted-product`         | A-8         | Supply must be closed on every restricted product            |

### Rejections

| Candidate                             | Why not e2e                                    |
| ------------------------------------- | ---------------------------------------------- |
| Risk hover tooltip copy               | Design-review + `EarnTable.test.tsx`           |
| Featured card wide layout             | Visual; `EarnFeaturedCards.test.tsx`           |
| Restricted region copy                | Copy may change (APP-741); specs read test ids |
| Requires-action matured Pendle writes | Pendle module e2e (skipped scaffold)           |
| Sort column toggles                   | `EarnTable.test.tsx`                           |
| Hash scroll pixel position            | `EarnPage.test.tsx` scrollIntoView spy         |

### Cross-module coverage

Restricted region: withdrawals from each product are in `restricted-region-withdraw.spec.ts`, and Stake and Convert
staying usable in `restricted-region.spec.ts`. Both mock the geo config with `restrictRegion()`.

Network-switch matrix cases that touch Earn rows remain in
`network-switching.spec.ts` (Shell/Earn boundary) — not duplicated here.

### Migration (`e2e-migration.md`)

| Spec                                 | State        | Notes                                                              |
| ------------------------------------ | ------------ | ------------------------------------------------------------------ |
| `earn-marketplace.spec.ts`           | rewritten-V2 | First dedicated Earn marketplace e2e; **Gate 7: 3/3** (2026-08-27) |
| `restricted-region.spec.ts`          | new-V2       | APP-739; also covers Shell, Portfolio, Stake and Convert           |
| `restricted-region-withdraw.spec.ts` | new-V2       | APP-739; on-chain withdrawals as a restricted user                 |

**Module complete (Gates 1–7):** Marketplace IA §1–§2 · drill-down + filter e2e · contracts + `EarnMarketplacePage` · product writes delegated to sub-module specs · Gate 7 green.

---

## 4. Theming drift (Gate 6)

Earn marketplace uses semantic tokens via shared product components (`EarnTable`,
`PageHeaderHero`, filter chips). No earn-module magic hex drift flagged in this pass.
