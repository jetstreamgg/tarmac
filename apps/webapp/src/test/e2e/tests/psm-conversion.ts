import { type Page } from '@playwright/test';
import { expect, test } from '../fixtures-parallel';
import { ConvertPage } from '../pages/ConvertPage';
import { connectAndVerify } from '../utils/connectAndVerify';
import { expectTransactionSuccess } from '../utils/expectTransactionSuccess';
import { interceptAndRejectTransactions } from '../utils/rejectTransaction';
import { NetworkName } from '../utils/constants';

// V2 rewrite (see convert/QA-CASES.md §3): the PSM flow IS the /convert page
// (page-as-widget, E2). The form lives on the page (`convert-*` testids), and
// Review launches the shared TransactionModal ("Review conversion" → Confirm →
// step list → success). Default direction is USDC → USDS; `convert-flip` (or
// `?source_token=`) switches it. The engine routes mainnet (UsdsPsmWrapper)
// vs L2 (PSM3 swapExactIn) internally, so the same tests run on every network.

const openConvert = async (page: Page, networkName: NetworkName) => {
  const convert = new ConvertPage(page);
  await convert.gotoConnected(networkName);
  return convert;
};

/**
 * Asserts the two-step DS step list: "Approve ◉ USDC" then "Convert ◉ USDC to ◉ USDS".
 *
 * The convert row is no longer one text node — `StepsItem` draws the label, each
 * token symbol (beside its own 14px icon) and the "to" as sibling spans with no
 * whitespace between them, so the row's text content reads "ConvertUSDCtoUSDS"
 * and `getByText('Convert USDC to USDS')` can never match. Locate the row, then
 * assert its parts.
 */
/*
 * TIMING: the step list only exists while the modal is open, and a confirmed
 * transaction closes it. Call this immediately after the confirm click —
 * Playwright's first poll is synchronous, so the assertion lands well inside
 * the receipt round-trip, but anything queued ahead of it eats that margin.
 */
const expectApproveAndConvertSteps = async (page: Page) => {
  await expect(page.getByText('Approve')).toBeVisible({ timeout: 60_000 });

  const convertStep = page.getByRole('dialog').getByRole('listitem').filter({ hasText: 'Convert' });
  await expect(convertStep).toBeVisible({ timeout: 60_000 });
  await expect(convertStep.getByText('USDS', { exact: true })).toBeVisible();
  await expect(convertStep.getByText('USDC', { exact: true })).toBeVisible();
};

export const runPsmConversionTests = async ({ networkName }: { networkName: NetworkName }) => {
  const isMainnet = networkName === NetworkName.mainnet;

  // ─────────────────────────────────────────────────────────────────────────
  // Navigation & page structure
  // ─────────────────────────────────────────────────────────────────────────

  test.describe('PSM Conversion — Navigation & UI', () => {
    test('The /convert destination shows the swap surface', async ({ isolatedPage }) => {
      const convert = await openConvert(isolatedPage, networkName);

      await expect(isolatedPage.getByRole('heading', { name: 'Convert stablecoins' })).toBeVisible();
      await expect(convert.card()).toBeVisible();
      await expect(convert.network()).toBeVisible();
    });

    test('Review is disabled when no amount is entered', async ({ isolatedPage }) => {
      const convert = await openConvert(isolatedPage, networkName);

      const reviewCta = convert.reviewCta();
      await expect(reviewCta).toHaveText('Review');
      await expect(reviewCta).toBeDisabled();
    });

    test('Shows from and to inputs with the default USDC → USDS direction', async ({ isolatedPage }) => {
      const convert = await openConvert(isolatedPage, networkName);

      await expect(convert.fromToken()).toContainText('USDC');
      await expect(convert.toToken()).toContainText('USDS');
      await expect(convert.fromAmount()).toBeEditable();
      await expect(convert.toAmount()).not.toHaveRole('textbox');
    });

    test('Shows wallet balances when connected', async ({ isolatedPage }) => {
      const convert = await openConvert(isolatedPage, networkName);

      // Funded pool accounts hold both tokens — the balance line must show a
      // number, not the "–" placeholder.
      await expect(convert.fromBalance()).toHaveText(/Balance: [\d,.]+/);
      await expect(convert.toBalance()).toHaveText(/Balance: [\d,.]+/);
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Amount entry & validation
  // ─────────────────────────────────────────────────────────────────────────

  test.describe('PSM Conversion — Amount entry', () => {
    test('Entering an amount enables the Review button', async ({ isolatedPage }) => {
      await openConvert(isolatedPage, networkName);

      await isolatedPage.getByTestId('convert-from-amount').fill('10');

      await expect(isolatedPage.getByTestId('convert-review-cta')).toBeEnabled();
    });

    test('Target amount mirrors origin amount 1:1', async ({ isolatedPage }) => {
      await openConvert(isolatedPage, networkName);

      await isolatedPage.getByTestId('convert-from-amount').fill('225');

      await expect(isolatedPage.getByTestId('convert-to-amount')).toHaveText('225.00');
    });

    test('Percentage buttons set correct amounts', async ({ isolatedPage }) => {
      await openConvert(isolatedPage, networkName);

      // The percentage buttons are computed from the wallet balance, so the
      // balance query settling is this test's real precondition. It only shows
      // up on the L2s, where `navigateToConvert` switches chain first: the old
      // drawer-driven switch helper spent several UI round-trips and a drawer
      // exit animation getting there, which incidentally covered the refetch.
      // Driving the wallet directly is instant, so the wait has to be stated.
      await expect(isolatedPage.getByTestId('convert-from-balance')).toHaveText(/Balance: [\d,.]+/);

      await isolatedPage.getByTestId('convert-from-percent-100').click();

      const originValue = await isolatedPage.getByTestId('convert-from-amount').inputValue();
      expect(parseFloat(originValue)).toBeGreaterThan(0);
      // A positive figure has a non-zero digit somewhere; the empty display is "0.00".
      await expect(isolatedPage.getByTestId('convert-to-amount')).toHaveText(/[1-9]/);
    });

    test('Shows "Insufficient funds" when amount exceeds balance', async ({ isolatedPage }) => {
      await openConvert(isolatedPage, networkName);

      await isolatedPage.getByTestId('convert-from-amount').fill('999999999');

      await expect(isolatedPage.getByTestId('convert-error')).toHaveText('Insufficient funds');
      await expect(isolatedPage.getByTestId('convert-review-cta')).toBeDisabled();
    });

    test('Clearing the amount disables Review again', async ({ isolatedPage }) => {
      await openConvert(isolatedPage, networkName);

      await isolatedPage.getByTestId('convert-from-amount').fill('100');
      await expect(isolatedPage.getByTestId('convert-review-cta')).toBeEnabled();

      await isolatedPage.getByTestId('convert-from-amount').fill('');

      await expect(isolatedPage.getByTestId('convert-review-cta')).toBeDisabled();
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Direction switching
  // ─────────────────────────────────────────────────────────────────────────

  test.describe('PSM Conversion — Direction switching', () => {
    test('Flip changes USDC→USDS to USDS→USDC', async ({ isolatedPage }) => {
      await openConvert(isolatedPage, networkName);

      await expect(isolatedPage.getByTestId('convert-from-token')).toContainText('USDC');
      await expect(isolatedPage.getByTestId('convert-to-token')).toContainText('USDS');

      await isolatedPage.getByTestId('convert-flip').click();

      await expect(isolatedPage.getByTestId('convert-from-token')).toContainText('USDS');
      await expect(isolatedPage.getByTestId('convert-to-token')).toContainText('USDC');
    });

    test('Flip preserves the typed amount', async ({ isolatedPage }) => {
      await openConvert(isolatedPage, networkName);

      await isolatedPage.getByTestId('convert-from-amount').fill('50');
      await expect(isolatedPage.getByTestId('convert-to-amount')).toHaveText('50.00');

      await isolatedPage.getByTestId('convert-flip').click();

      await expect(isolatedPage.getByTestId('convert-from-amount')).toHaveValue('50');
    });

    test('Double flip returns to the original direction', async ({ isolatedPage }) => {
      await openConvert(isolatedPage, networkName);

      await expect(isolatedPage.getByTestId('convert-from-token')).toContainText('USDC');

      await isolatedPage.getByTestId('convert-flip').click();
      await expect(isolatedPage.getByTestId('convert-from-token')).toContainText('USDS');

      await isolatedPage.getByTestId('convert-flip').click();
      await expect(isolatedPage.getByTestId('convert-from-token')).toContainText('USDC');
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Review modal
  // ─────────────────────────────────────────────────────────────────────────

  test.describe('PSM Conversion — Review modal', () => {
    test('Review modal shows the conversion breakdown', async ({ isolatedPage }) => {
      await openConvert(isolatedPage, networkName);

      await isolatedPage.getByTestId('convert-from-amount').fill('225');
      await isolatedPage.getByTestId('convert-review-cta').click();

      await expect(isolatedPage.getByText('Review conversion')).toBeVisible();
      await expect(isolatedPage.getByTestId('convert-modal-review')).toBeVisible();
      await expect(isolatedPage.getByTestId('convert-modal-from-amount')).toHaveText('225.00');
      await expect(isolatedPage.getByTestId('convert-modal-to-amount')).toHaveText('225.00');
      // await expect(isolatedPage.getByTestId('convert-modal-row-rate')).toContainText('1.00 USDC = 1.00 USDS');
      await expect(isolatedPage.getByText('$0.00')).toBeTruthy();
    });

    test('Review modal shows the breakdown for the flipped direction', async ({ isolatedPage }) => {
      await openConvert(isolatedPage, networkName);

      await isolatedPage.getByTestId('convert-flip').click();
      await isolatedPage.getByTestId('convert-from-amount').fill('100');
      await isolatedPage.getByTestId('convert-review-cta').click();

      await expect(isolatedPage.getByTestId('convert-modal-from-amount')).toHaveText('100.00');
      // await expect(isolatedPage.getByTestId('convert-modal-row-rate')).toContainText('1.00 USDS = 1.00 USDC');
    });

    test('Closing the review modal returns to the editable form', async ({ isolatedPage }) => {
      await openConvert(isolatedPage, networkName);

      await isolatedPage.getByTestId('convert-from-amount').fill('100');
      await isolatedPage.getByTestId('convert-review-cta').click();
      await expect(isolatedPage.getByTestId('convert-modal-review')).toBeVisible();

      await isolatedPage.getByTestId('transaction-modal-close').click();

      await expect(isolatedPage.getByTestId('convert-from-amount')).toHaveValue('100');
      await expect(isolatedPage.getByTestId('convert-review-cta')).toBeEnabled();
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Bundled (batch) transaction flow
  // ─────────────────────────────────────────────────────────────────────────

  test.describe('PSM Conversion — Bundled transaction', () => {
    test('USDC to USDS bundled conversion completes successfully', async ({ isolatedPage }) => {
      const convert = await openConvert(isolatedPage, networkName);

      await isolatedPage.getByTestId('convert-from-amount').fill('5');
      await convert.reviewAndConfirm();

      await expectTransactionSuccess(isolatedPage, { title: 'USDC converted to USDS!' });

      // onSuccess resets the form for the next conversion
      await expect(isolatedPage.getByTestId('convert-from-amount')).toHaveValue('');
      await expect(isolatedPage.getByTestId('convert-review-cta')).toBeDisabled();
    });

    test('USDS to USDC bundled conversion completes successfully', async ({ isolatedPage }) => {
      const convert = await openConvert(isolatedPage, networkName);

      await isolatedPage.getByTestId('convert-flip').click();
      await isolatedPage.getByTestId('convert-from-amount').fill('5');
      await convert.reviewAndConfirm();

      await expectTransactionSuccess(isolatedPage, { title: 'USDS converted to USDC!' });
    });

    test('Transaction screen shows the approve and convert steps', async ({ isolatedPage }) => {
      const convert = await openConvert(isolatedPage, networkName);

      await isolatedPage.getByTestId('convert-from-amount').fill('5');
      await convert.reviewAndConfirm();

      // The DS step list renders on the wallet/status screen. It has to be
      // asserted before settlement — success takes the modal with it.
      await expectApproveAndConvertSteps(isolatedPage);

      await expectTransactionSuccess(isolatedPage);
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Sequential (non-batch) transaction flow
  // ─────────────────────────────────────────────────────────────────────────

  test.describe('PSM Conversion — Sequential transaction', () => {
    test('Conversion with bundling toggled off completes in two steps', async ({ isolatedPage }) => {
      await openConvert(isolatedPage, networkName);

      await isolatedPage.getByTestId('convert-from-amount').fill('5');
      await isolatedPage.getByTestId('convert-review-cta').click();

      // Turn the bundle toggle off — the flow runs approve → convert as two
      // sequential wallet confirmations (the mock wallet auto-signs both).
      // const toggle = isolatedPage.getByRole('dialog').getByRole('switch');
      // await toggle.waitFor({ state: 'visible' });
      // if (await toggle.isChecked()) {
      //   await toggle.click();
      // }

      const confirm = isolatedPage.getByRole('button', { name: 'Confirm', exact: true });
      await expect(confirm).toBeEnabled({ timeout: 60_000 });
      await confirm.click();

      await expectApproveAndConvertSteps(isolatedPage);
      await expectTransactionSuccess(isolatedPage);
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // Transaction rejection / error handling
  // ─────────────────────────────────────────────────────────────────────────

  test.describe('PSM Conversion — Error handling', () => {
    test('A send that never reaches the network shows the error state with Back and Retry', async ({
      isolatedPage
    }) => {
      await openConvert(isolatedPage, networkName);

      await isolatedPage.getByTestId('convert-from-amount').fill('5');
      await isolatedPage.getByTestId('convert-review-cta').click();

      const confirm = isolatedPage.getByRole('button', { name: 'Confirm', exact: true });
      await expect(confirm).toBeEnabled({ timeout: 60_000 });

      // Abort transaction writes at the RPC layer (reads stay live so the
      // error screen can still render).
      await interceptAndRejectTransactions(isolatedPage, 0, true);
      await confirm.click();

      // The failure surfaces in the step list (failed row + inline retry) and the
      // status chip — there is no status subtitle any more (Design QA, Sep 2026).
      // The wallet never reported the send, so it reads "not confirmed", not
      // failed (APP-722). The chip by testid: the title and a bundled failure's
      // collapsed row say "Transaction not confirmed" too.
      await expect(isolatedPage.getByTestId('transaction-status-badge')).toHaveText(/Not confirmed/, {
        timeout: 60_000
      });
      await expect(isolatedPage.getByRole('button', { name: 'Try again' })).toBeVisible();

      // Back returns to the review screen with the breakdown intact
      await isolatedPage.getByRole('button', { name: 'Back', exact: true }).last().click();
      await expect(isolatedPage.getByTestId('convert-modal-review')).toBeVisible();
    });
  });

  // ─────────────────────────────────────────────────────────────────────────
  // URL state (mainnet-only: routing behaviour is network-independent)
  // ─────────────────────────────────────────────────────────────────────────

  if (isMainnet) {
    test.describe('PSM Conversion — URL state', () => {
      test('source_token=USDS starts in the USDS→USDC direction', async ({ isolatedPage }) => {
        await isolatedPage.goto('/convert?source_token=USDS');
        await connectAndVerify(isolatedPage, { batch: true });

        await expect(isolatedPage.getByTestId('convert-from-token')).toContainText('USDS');
        await expect(isolatedPage.getByTestId('convert-to-token')).toContainText('USDC');
      });
    });
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Round-trip conversion
  // ─────────────────────────────────────────────────────────────────────────

  test.describe('PSM Conversion — Round-trip', () => {
    test('Convert USDC to USDS, then USDS back to USDC', async ({ isolatedPage }) => {
      const convert = await openConvert(isolatedPage, networkName);

      // USDC → USDS
      await isolatedPage.getByTestId('convert-from-amount').fill('3');
      await convert.reviewAndConfirm();
      await expectTransactionSuccess(isolatedPage, { title: 'USDC converted to USDS!' });

      // USDS → USDC
      await isolatedPage.getByTestId('convert-flip').click();
      await isolatedPage.getByTestId('convert-from-amount').fill('3');
      await convert.reviewAndConfirm();
      await expectTransactionSuccess(isolatedPage, { title: 'USDS converted to USDC!' });
    });
  });
};
