---
name: bridge-cctp-l2-ethereum
description: >-
  Write and run the Appium test for Bridge: L2 to Ethereum through CCTP
  (USDS from Base, Optimism, Unichain, or Arbitrum). Use when automating that
  bridge on an Android emulator or any Android device, or when the user names
  the CCTP L2-to-Ethereum flow, a Claim card, or /__fork-iris on device.
---

# Bridge: L2 to Ethereum through CCTP (Appium)

Follow [appium-android-web](../appium-android-web/SKILL.md) for the device, Appium, and Chrome session. This skill is the flow.

The source of truth is `apps/webapp/src/test/e2e/tests/bridge-cctp.spec.ts` and `pages/BridgePage.ts`. Reproduce those two cases. Do not port recovery (`bridge-cctp-recovery.spec.ts`), the gate spec, or Safe.

CCTP L2s are `base`, `optimism`, `unichain`, `arbitrum` (`CCTP_L2_NETWORKS`). Default source is **Base**. Another L2 is the same steps with its Tenderly chain name. Destination is Ethereum. The claim runs on Ethereum; the card switches the wallet. Do not switch to mainnet before Claim.

## What the device cannot do

Circle never attests a Tenderly fork burn. Playwright stubs `https://iris-api.circle.com`. Device Chrome cannot. The mock wallet keeps real L2 chain ids, so it is not the multichain fork and it asks Circle unless the dev server was started with `VITE_CCTP_FORK_IRIS_URL=/__fork-iris`. Set that in the server's environment. Do not write it into `.env`: Playwright's CCTP specs stub Circle and depend on that request. With the variable set, the page polls **`/__fork-iris`** on the same origin. The dev server signs the burn from the mock wallet's vnets (`tenderlyTestnetData.json`). The test waits for the card. It does not intercept Iris and it does not sign an attestation.

If status stays `Pending` past 90s: the page origin must be that dev server, and the dev server log must not be stuck on the fork-iris warning. Fix that. Do not add a proxy stub.

## Page object

`apps/webapp/src/test/appium/pages/BridgePage.ts`. Specs take an amount and a source chain name; they do not grow selectors.

| Step                | Locator                                                                                         |
| ------------------- | ----------------------------------------------------------------------------------------------- |
| Route               | `/convert?tab=bridge`                                                                           |
| Panel               | `[data-testid="bridge-panel"]`                                                                  |
| Source network      | `[data-testid="bridge-from-network"]`                                                           |
| Destination network | `[data-testid="bridge-to-network"]`                                                             |
| Amount input        | `[data-testid="bridge-from-amount"]` (the input; text is transparent, `setValue` still sets it) |
| Source balance      | `[data-testid="bridge-from-balance"]`                                                           |
| Review              | `[data-testid="bridge-review-cta"]` text `Review`                                               |
| Review body         | `[data-testid="bridge-modal-review"]`                                                           |
| Bridge type row     | `[data-testid="bridge-modal-row-Bridge type"]` contains `CCTP`                                  |
| Confirm             | visible button whose text is exactly `Confirm`                                                  |
| Success toast       | `[data-sonner-toast]` that has `[data-testid="transaction-success-toast"]`                      |
| Pending card        | `[data-testid="pending-bridge-card"]` whose text contains `Ethereum`                            |
| Status              | `[data-testid="pending-bridge-status"]` inside that card                                        |
| Claim               | `[data-testid="pending-bridge-action"]` inside that card, text `Claim`                          |

On a phone, the 25/50/100 chips (`bridge-from-percent-*`) hide once the amount is non-empty. Type the amount. Do not click them.

## Fund the source

Wait until `bridge-from-balance` matches `/Balance: .*[1-9]/` (30s). The chip's address needs USDS on that L2 fork.

If it stays zero, fund **that address** from the test process (not from the device) with `setErc20Balance` in `apps/webapp/src/test/e2e/utils/setBalance.ts`: token `usdsL2Address` for the L2 chain id, 18 decimals, `NetworkName` of the source. Then reload. Do not add a new funding helper.

## Case 1 — review, burn, claim

1. Open `/convert?tab=bridge`. Connect Mock Wallet until the chip shows `0x`.
2. `__MOCK_SWITCH_CHAIN__('Tenderly Base')`. Wait until `__MOCK_APP_CHAIN__().name` is `Tenderly Base`.
3. Panel visible. Balance loaded. Destination text contains `Ethereum`. Source text contains `Base`.
4. `setValue('5')` on the amount, blur, wait until Review is enabled (30s), click it.
5. Review body visible and the dialog contains `Review USDS bridge`. Bridge type row contains `CCTP`.
6. Click Confirm. Toast contains `Bridge initiated!` (90s).
7. Ethereum card is up (30s). Status is `Pending` until `/__fork-iris` signs the burn. That can happen before the first read, so `Ready to claim` on that read is the same card. Do not fail the step for having missed `Pending`.
8. Same card: status `Ready to claim` (90s). Action text is `Claim`.
9. Click Claim. Do not switch chain first. Toast contains `Funds claimed successfully!` (90s).
10. That card count is 0 (60s). The bridge remains in Activity; do not assert Activity.

A toast left open covers the card. Close it with `Close notification` before the next click.

## Case 2 — past 6 USDC decimals

Same steps with amount `1.2345678`. USDS past 6 decimals is not swapped: `1.234567` bridges and the rest stays on the L2. The review still says CCTP.

Assert the split from the test process against the fork RPC (the pattern in `bridge-cctp.spec.ts`: L2 USDS down by `parseUnits('1.234567', 18)`, Ethereum USDS up by the same after claim). Do not read that delta out of the transparent amount field.

## Out of scope

- Native bridge, LayerZero, CCTP recovery, attestation outage, a custom recipient, Safe.
- Rewriting the Playwright spec, or sharing a page object with it (Playwright and WebdriverIO types differ).
- Clicking through a wallet app. Confirm stays on the mock-wallet button in the page.
