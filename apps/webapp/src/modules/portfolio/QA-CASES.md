# Portfolio module — QA cases, Figma coverage & e2e curation

Companion to the redesign module QA goal. Covers `/portfolio` for connected and
disconnected wallets: earnings card, Supplied/Idle tabs, positions carousel,
rewards sections, transactions, statistics, and onboarding callouts.

## 1. Figma coverage map

Swept 2026-08-26 via Figma MCP against Sky App UI (`1aCQfCwuGx90hVwGcD2ZLS`),
section `🟢 Portfolio` (`772:36720`).

**Status legend:** `implemented` · `partial` · `missing` · `deferred`

### Disconnected & onboarding

| Frame (node)                                               | Surface                                         | Status      | Notes                                    |
| ---------------------------------------------------------- | ----------------------------------------------- | ----------- | ---------------------------------------- |
| Portfolio (Not connected) (`1036:189276`)                  | Connect prompt + marketplace cards + statistics | implemented | `UnconnectedPortfolio.tsx`               |
| Portfolio / Empty / No position / Idle (`1036:188968`)     | Simulation banner + Idle tab                    | implemented | `AllocateStablecoinsBanner` + idle table |
| Portfolio / Empty / No position / Supplied (`1036:189205`) | Supplied tab empty state                        | implemented | Positions empty + promos                 |
| Simulate earnings modal (`1036:189329`)                    | Simulation overlay                              | implemented | `SimulateEarningsModal.tsx`              |
| Portoflio / Idle / Conversion banner (`1036:189039`)       | Idle allocate CTA                               | implemented | Typo in Figma frame name only            |

### Connected — earnings & positions

| Frame (node)                                                           | Surface                 | Status      | Notes                                                                                                                |
| ---------------------------------------------------------------------- | ----------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------- |
| Portfolio / Your earning positions (`1036:189460`)                     | Full connected layout   | implemented | Header, earnings card, positions, tx table                                                                           |
| Portfolio / Pie chart hover (`1036:189538`)                            | Donut hover state       | implemented | `PortfolioDonutChart.tsx`; hover is recharts-driven                                                                  |
| Portfolio / Network selection (`1036:190373`)                          | Header network filter   | removed     | APP-547: no global network filter; positions carry their own chain mark                                              |
| Portfolio (Active) / Positions (`1036:189696`)                         | Supplied carousel       | implemented | `PortfolioPositionsSection`                                                                                          |
| Portfolio (Active) / Positions / Supply (`1036:189774`, `1036:189824`) | Supply modal entry      | partial     | Modal lives in product modules; portfolio triggers via `usePortfolioPositionActions` — e2e deferred to product specs |
| Portfolio (Active) / Positions / Merkl Rewards (`1036:189973`)         | Merkl rewards block     | implemented | `PortfolioRewardsSection`                                                                                            |
| Portfolio (Active) / Positions / Ecosystem rewards (`1036:190212`)     | Ecosystem rewards block | implemented | Same section family                                                                                                  |

### Restricted region (APP-737)

| Frame (node)                        | Surface                               | Status      | Notes                                               |
| ----------------------------------- | ------------------------------------- | ----------- | --------------------------------------------------- |
| Withdraw only (`5220:79932`)        | Banner + Withdraw-only position cards | implemented | `RestrictionBanner.tsx`; no flag beside the country |
| View only / Supplied (`5220:81813`) | Banner, empty Supplied tab            | implemented |                                                     |
| View only / Idle (`5068:97064`)     | Disabled Supply + tooltip             | implemented | `IdleStablecoinsTable.tsx`                          |
| Not connected (`5068:95605`)        | "Sky products" cards                  | implemented | `EarnWithSkySection.tsx`                            |

---

## 2. Behavioral QA matrix

| #    | Case                                                                                                                                                                 | Verdict  | Evidence                                                                                                                               |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| A-1  | Disconnected `/portfolio` renders connect card + statistics                                                                                                          | **pass** | `portfolio.spec.ts` smoke                                                                                                              |
| A-2  | Connected `/portfolio` renders earnings card + positions shell                                                                                                       | **pass** | `portfolio.spec.ts` smoke                                                                                                              |
| A-3  | Supplied/Idle tabs sync across sections                                                                                                                              | **pass** | `ConnectedPortfolio.test.tsx`, `portfolio.spec.ts` (`.first()` on synced chip groups)                                                  |
| A-4  | Network filter scopes positions + idle table                                                                                                                         | **pass** | `ConnectedPortfolio.test.tsx`, `idleView.test.ts`                                                                                      |
| A-5  | Simulate earnings banner for sub-threshold wallets                                                                                                                   | **pass** | `ConnectedPortfolio.test.tsx`, `portfolioCallout.test.ts`                                                                              |
| A-6  | Idle supply navigates to `/earn#earn-opportunities`                                                                                                                  | **pass** | `IdleStablecoinsTable.test.tsx`                                                                                                        |
| A-7  | Rewards claim rows + claim-all                                                                                                                                       | **pass** | `PortfolioRewardsSection.test.tsx`                                                                                                     |
| A-8  | Transaction filters (network / stablecoin / product)                                                                                                                 | **pass** | `PortfolioTransactionsSection.test.tsx`                                                                                                |
| A-9  | Donut chart empty vs populated bands                                                                                                                                 | **pass** | `PortfolioDonutChart.test.tsx`                                                                                                         |
| A-10 | Restricted region: positions, totals and earnings match an unrestricted user                                                                                         | **pass** | `ConnectedPortfolio.test.tsx`; compared on a fork, 2026-12-15                                                                          |
| A-11 | Supply from position card (network auto-switch)                                                                                                                      | **n/e**  | `usePortfolioPositionActions.test.tsx`; product-modal e2e deferred                                                                     |
| A-12 | Matured Pendle redeem section                                                                                                                                        | **pass** | `portfolio.spec.ts` (cheat-mint + UI clock + chain warp)                                                                               |
| A-13 | Restricted region: withdraw-only or view-only banner, never the savings promos                                                                                       | **pass** | `RestrictionBanner.test.tsx`, `ConnectedPortfolio.test.tsx`, `restricted-region.spec.ts`, `restricted-region-withdraw.spec.ts`         |
| A-14 | Restricted region: position card offers Withdraw alone, in place, switching network first                                                                            | **pass** | `PortfolioPositionsSection.test.tsx`, `usePortfolioPositionActions.test.tsx`, `restricted-region-withdraw.spec.ts` (no network switch) |
| A-15 | Restricted region: Idle Supply disabled, with a tooltip on hover and focus; it mentions withdrawing only to a wallet with an Earn position                           | **pass** | `IdleStablecoinsTable.test.tsx`                                                                                                        |
| A-16 | Restricted region: claims (farm, Merkl, matured Pendle) stay available                                                                                               | **pass** | `PortfolioPositionsSection.test.tsx`; rewards sections are not geo-gated                                                               |
| A-17 | Restricted region, no wallet: products open as View / Explore, Stake unchanged                                                                                       | **pass** | `EarnWithSkySection.test.tsx`, `earnWithSky.test.ts`                                                                                   |
| A-18 | Restricted region: a position with no card (ended farm), alone or beside others, points to Earn                                                                      | **pass** | `ConnectedPortfolio.test.tsx`, `RestrictionBanner.test.tsx`                                                                            |
| A-19 | L2 savings keep their value while a changed balance is revalued; a full withdrawal reads 0                                                                           | **pass** | `l2SavingsValue.test.tsx`                                                                                                              |
| A-20 | Restricted region, Safe on another network: Withdraw disabled with a hint, shorter banner                                                                            | **pass** | `PortfolioPositionsSection.test.tsx`, `ConnectedPortfolio.test.tsx`, `RestrictionBanner.test.tsx`                                      |
| A-21 | Region lookup failed: the copy says so, and claims nothing about the user's jurisdiction                                                                             | **pass** | `RestrictionBanner.test.tsx`, `IdleStablecoinsTable.test.tsx`                                                                          |
| A-22 | Restricted region, with a listed position: opens on Supplied whatever its size or the remembered tab; a tab picked in the visit wins; unrestricted wallets unchanged | **pass** | `ConnectedPortfolio.test.tsx`                                                                                                          |
| A-23 | Restricted region: the banner's Learn more is a button that opens the limited access modal in place (Shell C-12)                                                     | **pass** | `RestrictionBanner.test.tsx`, `LimitedAccessModal.test.tsx`                                                                            |

---

## 3. e2e promotion table

Specs: `src/test/e2e/tests/portfolio.spec.ts` · contracts `portfolio-*.contract.ts` ·
page object `pages/PortfolioPage.ts`.

### Promotions

| #   | Spec                                                                            | Contract                   | Covers (§2) | Why promoted                                                 |
| --- | ------------------------------------------------------------------------------- | -------------------------- | ----------- | ------------------------------------------------------------ |
| 1   | smoke: disconnected portfolio shell                                             | `portfolio-disconnected`   | A-1         | Public route; no wallet required                             |
| 2   | smoke: connected portfolio shell                                                | `portfolio-connected`      | A-2, A-3    | Core destination mount + tab contract                        |
| 4   | matured PT-sUSDS in Supplied carousel                                           | `portfolio-pendle-matured` | A-12        | UI clock + chain warp; PT via on-chain storage-slot mint     |
| 5   | restricted: banner, withdraw from a card (`restricted-region-withdraw.spec.ts`) | `restricted-portfolio`     | A-13, A-14  | Main way out for a restricted holder; write checked on-chain |
| 6   | restricted: view-only banner (`restricted-region.spec.ts`)                      | `restricted-portfolio`     | A-13        | The other banner state                                       |

### Rejections

| Candidate                        | Why not e2e                                                           |
| -------------------------------- | --------------------------------------------------------------------- |
| Donut hover tooltip copy         | Visual/recharts — `PortfolioDonutChart.test.tsx`                      |
| Earnings stat partial/error gaps | Aggregator edge cases — unit tests on `EarningsStat`                  |
| Simulate modal calculator math   | Client-only — component tests                                         |
| Supply modal write path          | Product-module concern; triggers from portfolio covered in unit tests |
| Transaction table pagination     | Indexer-backed; filter wiring unit-tested                             |
| Rewards claim on-chain writes    | Claim panel e2e belongs with rewards/claim module                     |

### Migration (`e2e-migration.md`)

| Spec                | State        | Notes                                                                   |
| ------------------- | ------------ | ----------------------------------------------------------------------- |
| `portfolio.spec.ts` | rewritten-V2 | **Gate 7: 4/4** (2026-08-27); matured Pendle via cheat-mint + time warp |

**Module complete (Gates 1–7):** Figma map §1 · behavioral matrix §2 · `portfolio.spec.ts` smokes · Gate 4 contracts + `PortfolioPage` · rejected paths in component tests · theming §4 · Gate 7 green.

## 4. Theming drift (Gate 6)

Portfolio surfaces consume semantic tokens (`bg-secondary`, `text-fgPrimary`, etc.)
via shared product components. No portfolio-specific magic hex drift flagged in
this pass. Wallet drawer header literals belong to Shell module (`shell/QA-CASES.md` §4).
