import { useId, useMemo } from 'react';
import { useChainId } from 'wagmi';
import { formatUnits } from 'viem';
import { Trans } from '@lingui/react/macro';
import { t } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import { StUsdsProviderType, TOKENS, calculateMinOutputWithSlippage, stUsdsAddress } from '@/hooks';
import { withdrawalWording } from '@/components/product/withdrawalAvailability';
import {
  WITHDRAWALS_UNAVAILABLE_WORDING,
  WithdrawalsUnavailableDepositNotice
} from '@/components/product/WithdrawalsUnavailable';
import { formatBigInt, formatDecimalPercentage, formatNumber, projectAnnualEarnings } from '@/utils';
import { Checkbox } from '@/components/ui/checkbox';
import { Text } from '@/modules/layout/components/Typography';
import { ExternalLink } from '@/modules/layout/components/ExternalLink';
import { ModalAmountField } from '@/components/product/ModalAmountField';
import { ModalSummaryGrid } from '@/components/product/ModalSummaryGrid';
import { toGridCells } from '@/components/product/ModalGridCells';
import { TokenSelectorPill } from '@/components/product/TokenSelectorPill';
import { useModalEntryBody } from '@/modules/ui/hooks/useModalEntryBody';
import { tightensOnly } from '@/modules/ui/lib/callIntent';
import type { TransactionAnalytics } from '@/modules/ui/context/transactionContract';
import { signedAmount } from '@/modules/analytics/constants';
import { useStUsdsLaunch, type StUsdsLaunchFlow } from '../hooks/useStUsdsLaunch';
import { useStUsdsTransactionForm, type StUsdsModalPreset } from '../hooks/useStUsdsTransactionForm';
import { stUsdsPrepareErrorMessage } from '../lib/prepareErrorMessage';
import { STUSDS_PREMIUM_HIGH_THRESHOLD, STUSDS_PREMIUM_WARNING_THRESHOLD } from '../lib/providerNotice';
import { StUsdsProviderNotice } from './StUsdsProviderNotice';
import { buildStUsdsEntryRows, buildStUsdsReviewRows } from './stUsdsModalRows';
import { NO_VALUE, USER_RISKS_STUSDS_URL } from '@/lib/constants';
import { useNetworkName } from '@/modules/ui/hooks/useNetworkName';
import { useModalFeeCell } from '@/modules/ui/hooks/useModalFeeCell';

export type { StUsdsModalPreset } from '../hooks/useStUsdsTransactionForm';

const DECIMALS = 18;

// The Curve swap follows the live quote: `min_dy` on a supply or Max withdraw,
// and on a specific-amount withdraw the stUSDS spent (`dx`, and the approve
// for it). Each may only move in the user's favour after the confirm, `min_dy`
// up and `dx` down; the pool moving against the user is refused. A supply's
// `dx` and approve are the entered amount, so they never move.
export const CURVE_SWAP_BOUND_ARGS = {
  exchange: [
    { index: 2, kind: 'max' },
    { index: 3, kind: 'min' }
  ],
  approve: { index: 1, kind: 'max' }
} as const;
const CURVE_SWAP_BOUNDS = tightensOnly(CURVE_SWAP_BOUND_ARGS);

// Decision-12 standard: amounts pin two decimals (hero + grid + balance line).
const formatUsds = (units: bigint) =>
  formatNumber(parseFloat(formatUnits(units, DECIMALS)), { minDecimals: 2, maxDecimals: 2 });

/**
 * Editable body for the stUSDS "Supply / Withdraw" modals, mounted as the
 * shared modal's entry screen — restyled onto the vault-family template
 * (no dedicated comps; grid shapes per `stUsdsModalRows.ts`): the DS amount
 * field (label + 24px icon + Heading-3 input, balance + 25/50/100% chips +
 * static USDS chip), the two-column entry grid, and a review stage whose
 * breakdown pairs the from→to hero with the review grid. The provider-routing
 * surfaces stay: the route notice (reason/warning states), the price
 * acknowledgement (a Curve route 0.5% or more off the protocol price), the
 * Curve route's slippage setting, and the expert-risk acknowledgement on supply
 * (once on the native route, every time through Curve) — both acknowledgements
 * live on the entry below the grid and gate the Review CTA.
 *
 * Amounts are USDS-denominated in both flows (the withdraw input is the USDS
 * you want back; the Curve quote derives the stUSDS input). Analytics-free by
 * design, following the savings-modal precedent.
 */
export function StUsdsModalForm({
  sessionId,
  flow,
  preset
}: {
  sessionId: string;
  flow: StUsdsLaunchFlow;
  preset?: StUsdsModalPreset;
}) {
  const chainId = useChainId();
  const { i18n } = useLingui();

  const form = useStUsdsTransactionForm({ flow, preset });
  const {
    isConnected,
    isSupply,
    decimals,
    value,
    amount,
    available,
    availableKnown,
    isZero,
    insufficient,
    blocked,
    amountReady,
    debouncePending,
    rate,
    position,
    withdrawalsUnavailable,
    engineParams,
    providerSelection,
    acknowledgedPremiumBps,
    protocolPriceUnknown,
    priceAccepted,
    setPriceAccepted,
    needsRiskAcknowledgement,
    riskAccepted,
    acceptRisk,
    slippageCell,
    slippageBps,
    toast,
    transactionScreenContent,
    onInput,
    setPercentAmount
  } = form;

  const { execute, nextCalls, steps, prepared, error, calls, isBatch } = useStUsdsLaunch(engineParams);
  // 100% utilization: the supply flow warns on entry and again on the review,
  // and the Withdrawal cell states it.
  const showDepositWarning = isSupply && withdrawalsUnavailable;
  // Read-only: the row shows a dash until this resolves, and the confirm button never
  // waits on it.
  // Kept on while a new amount settles, showing the settled one's fee: turning it off
  // blanks the row (and the bundle toggle) on every keystroke.
  const feeCell = useModalFeeCell({
    calls,
    shouldUseBatch: isBatch,
    enabled: amountReady || debouncePending
  });

  const disabled =
    !amountReady ||
    !prepared ||
    providerSelection.isLoading ||
    protocolPriceUnknown ||
    (acknowledgedPremiumBps !== undefined && !priceAccepted) ||
    (needsRiskAcknowledgement && !riskAccepted);

  const priceCheckboxId = useId();
  const riskCheckboxId = useId();

  const networkName = useNetworkName(chainId);
  const rateDisplay = rate !== undefined ? formatDecimalPercentage(rate) : NO_VALUE;
  const projectEarnings = (units: bigint) =>
    rate !== undefined
      ? formatNumber(projectAnnualEarnings(parseFloat(formatUnits(units, DECIMALS)), rate), {
          minDecimals: 2,
          maxDecimals: 2
        })
      : NO_VALUE;

  // Position after the action, clamped at zero for over-withdrawals (the
  // insufficient gate blocks submission anyway).
  const positionAfter = isSupply ? position + amount : position > amount ? position - amount : 0n;

  const rows = buildStUsdsEntryRows({
    rate: rateDisplay,
    network: networkName,
    supplyBefore: formatUsds(position),
    supplyAfter: formatUsds(positionAfter),
    earningsBefore: projectEarnings(position),
    earningsAfter: projectEarnings(positionAfter),
    hasAmount: !isZero,
    networkFee: feeCell.fee?.formatted ?? NO_VALUE,
    slippage: slippageCell
  });

  // Review breakdown: the from→to hero the wallet screen also draws, over the
  // review grid. Supply's receive cell is the quoted stUSDS out; withdraw
  // receives the entered USDS back. Scalar deps keep the memo stable.
  const quote = providerSelection.selectedQuote;
  const amountDisplay = formatUsds(amount);
  const receiveDisplay = isSupply
    ? quote
      ? formatBigInt(quote.outputAmount, { unit: DECIMALS, minDecimals: 2, maxDecimals: 2 })
      : NO_VALUE
    : amountDisplay;
  const earningsAfterDisplay = projectEarnings(positionAfter);
  const isCurveRoute = providerSelection.selectedProvider === StUsdsProviderType.CURVE;
  // The figure the acknowledgement checkbox names: how far the route is from the protocol price.
  const acknowledgedPercent = formatNumber((acknowledgedPremiumBps ?? 0) / 100, { maxDecimals: 2 });
  // A checked acknowledgement lapses if the price moves past what was accepted
  // while the user sits on review (the checkbox lives on the entry screen) —
  // this line explains the disabled confirm in place.
  const protocolPriceUnknownCopy = t`Couldn't load the protocol price to compare this route against. Try again in a moment.`;
  const priceLapsed = acknowledgedPremiumBps !== undefined && !priceAccepted;
  // The same for the expert-risk acknowledgement, which a supply starts owing
  // when a quote refresh moves it from the native route onto Curve.
  const riskOwed = needsRiskAcknowledgement && !riskAccepted;
  // Curve route: the tolerance set on the entry and the floor it puts under the
  // swap (stUSDS on a supply, USDS on a withdraw) — the same figure the engine
  // sends as the exchange's min-output.
  const slippageValue = slippageCell?.value;
  const slippageMode = slippageCell?.mode;
  const minReceivedDisplay = quote
    ? formatBigInt(calculateMinOutputWithSlippage(quote.outputAmount, slippageBps), {
        unit: DECIMALS,
        minDecimals: 2,
        maxDecimals: 2
      })
    : NO_VALUE;
  // Resolved outside the memo so it keys on the string, not the i18n object.
  const withdrawalLabel = i18n._(
    withdrawalsUnavailable ? WITHDRAWALS_UNAVAILABLE_WORDING : withdrawalWording('stusds', flow)
  );
  const transactionContent = useMemo(
    () => (
      <div className="flex flex-col gap-8 sm:gap-12" data-testid={`stusds-modal-${flow}-review`}>
        {transactionScreenContent}
        <div className="flex flex-col gap-4">
          {showDepositWarning && (
            <WithdrawalsUnavailableDepositNotice
              assetSymbol="USDS"
              testId="stusds-modal-review-withdrawals-unavailable"
            />
          )}
          <ModalSummaryGrid
            rows={toGridCells(
              buildStUsdsReviewRows(flow, {
                amount: amountDisplay,
                receive: receiveDisplay,
                estEarnings: earningsAfterDisplay,
                rate: rateDisplay,
                route: isCurveRoute ? t`Curve` : t`Native`,
                routeDetail: isCurveRoute ? t`Curve pool` : t`stUSDS module`,
                withdrawal: withdrawalLabel,
                network: networkName,
                networkFee: feeCell.fee?.formatted ?? NO_VALUE,
                ...(slippageValue !== undefined &&
                  slippageMode !== undefined && {
                    slippage: { value: slippageValue, mode: slippageMode, minReceived: minReceivedDisplay }
                  })
              }),
              'stusds-modal-row',
              feeCell
            )}
            dividerClassName="h-6"
          />
          {protocolPriceUnknown && (
            <Text
              className="text-error text-xs leading-[18px]"
              data-testid="stusds-modal-review-price-unknown"
            >
              {protocolPriceUnknownCopy}
            </Text>
          )}
          {riskOwed && (
            <Text
              className="text-fgSecondary text-xs leading-[18px]"
              data-testid="stusds-modal-review-risk-owed"
            >
              <Trans>
                This supply now routes through Curve. Go back to accept the stUSDS risks before confirming.
              </Trans>
            </Text>
          )}
          {priceLapsed && (
            <Text
              className="text-fgSecondary text-xs leading-[18px]"
              data-testid="stusds-modal-review-price-lapsed"
            >
              <Trans>
                The price has moved since you accepted it. Go back to accept the new price before confirming.
              </Trans>
            </Text>
          )}
        </div>
      </div>
    ),
    [
      flow,
      transactionScreenContent,
      amountDisplay,
      receiveDisplay,
      earningsAfterDisplay,
      rateDisplay,
      isCurveRoute,
      networkName,
      feeCell,
      priceLapsed,
      riskOwed,
      protocolPriceUnknown,
      protocolPriceUnknownCopy,
      slippageValue,
      slippageMode,
      minReceivedDisplay,
      withdrawalLabel,
      showDepositWarning
    ]
  );

  // Legacy StUSDSWidget payload shape (APP-444 B5): widget_name 'expert',
  // assetSymbol hardcoded USDS (both directions move USDS), no assetAddress.
  const analytics = useMemo<TransactionAnalytics>(
    () => ({
      widgetName: 'expert',
      flow,
      action: flow,
      data: {
        module: 'expert',
        product: 'stUSDS',
        productAddress: stUsdsAddress[chainId as keyof typeof stUsdsAddress],
        assetSymbol: 'USDS',
        isBatchTx: isBatch,
        provider: isCurveRoute ? 'curve' : 'native',
        amount: signedAmount(parseFloat(formatUnits(amount, DECIMALS)), flow)
      }
    }),
    [flow, chainId, isBatch, isCurveRoute, amount]
  );

  // Stable confirm over a live `execute` ref + the `updateModalContent` push that
  // keeps the shared modal's confirm gating / review breakdown / step labels /
  // wallet summary / toast titles in sync, and the entry-slot portal.
  const renderInSlot = useModalEntryBody({
    sessionId,
    execute,
    nextCalls,
    callMatches: CURVE_SWAP_BOUNDS,
    confirmDisabled: disabled,
    transactionContent,
    transactionScreenContent,
    steps,
    toast,
    // Amounts are USDS-denominated in both flows ($1-pegged) — enhanced
    // screening, APP-517.
    usdValue: parseFloat(formatUnits(amount, DECIMALS)),
    analytics
  });

  const prepareErrorMessage = useMemo(() => stUsdsPrepareErrorMessage(error), [error]);

  // Same scale as the route notice colours the premium on.
  const acknowledgedPremiumPercent = (acknowledgedPremiumBps ?? 0) / 100;
  const priceColor =
    acknowledgedPremiumPercent > STUSDS_PREMIUM_HIGH_THRESHOLD
      ? 'text-error'
      : acknowledgedPremiumPercent > STUSDS_PREMIUM_WARNING_THRESHOLD
        ? 'text-statusWarning'
        : 'text-fgSecondary';

  const amountError = insufficient ? (
    <Text className="text-statusError text-sm" data-testid="stusds-modal-amount-error">
      {isSupply ? <Trans>Insufficient balance</Trans> : <Trans>Amount exceeds your position</Trans>}
    </Text>
  ) : blocked && !providerSelection.allProvidersBlocked ? (
    <Text className="text-statusError text-sm" data-testid="stusds-modal-capacity-error">
      <Trans>Amount exceeds the module&apos;s remaining supply capacity</Trans>
    </Text>
  ) : undefined;

  const body = (
    <div className="flex flex-col gap-8 sm:gap-12" data-testid={`stusds-modal-${flow}-form`}>
      <ModalAmountField
        label={<Trans>Amount</Trans>}
        tokenSymbol="USDS"
        value={value}
        decimals={decimals}
        onInput={onInput}
        disabled={!isConnected}
        balance={
          <>
            {isSupply ? <Trans>Balance</Trans> : <Trans>Withdrawable</Trans>}:{' '}
            {isConnected && availableKnown ? formatUsds(available) : NO_VALUE}
          </>
        }
        onPercent={setPercentAmount}
        selector={
          // stUSDS moves exactly one asset — the pill collapses to its static chip.
          <TokenSelectorPill tokens={[TOKENS.usds]} selected={TOKENS.usds} testId="stusds-modal-asset" />
        }
        error={amountError}
        inputAriaLabel={isSupply ? t`Supply amount` : t`Withdraw amount`}
        inputTestId="stusds-modal-amount-input"
        maxTestId="stusds-modal-amount-max"
      />

      <div className="flex flex-col gap-4">
        {showDepositWarning && (
          <WithdrawalsUnavailableDepositNotice
            assetSymbol="USDS"
            testId="stusds-modal-withdrawals-unavailable"
          />
        )}
        <StUsdsProviderNotice providerSelection={providerSelection} flow={flow} />

        <ModalSummaryGrid rows={toGridCells(rows, 'stusds-modal-row', feeCell)} dividerClassName="h-8" />

        {acknowledgedPremiumBps !== undefined && (
          <div className="flex items-start gap-2 pt-1" data-testid="stusds-modal-price-acknowledgement">
            <Checkbox
              id={priceCheckboxId}
              checked={priceAccepted}
              onCheckedChange={checked => setPriceAccepted(checked === true)}
              className="mt-0.5"
            />
            <label htmlFor={priceCheckboxId} className="cursor-pointer">
              <Text className={`font-graphik text-xs leading-[18px] ${priceColor}`}>
                {isSupply ? (
                  <Trans>
                    I understand that I’m buying stUSDS on the market {acknowledgedPercent}% above the
                    protocol price and choose to proceed anyway.
                  </Trans>
                ) : (
                  <Trans>
                    I understand that I’m selling stUSDS on the market {acknowledgedPercent}% below the
                    protocol price and choose to proceed anyway.
                  </Trans>
                )}
              </Text>
            </label>
          </div>
        )}

        {needsRiskAcknowledgement && (
          <div className="flex items-start gap-2 pt-1" data-testid="stusds-modal-risk-acknowledgement">
            <Checkbox
              id={riskCheckboxId}
              checked={riskAccepted}
              onCheckedChange={checked => acceptRisk(checked === true)}
              className="mt-0.5"
            />
            <label htmlFor={riskCheckboxId} className="cursor-pointer">
              <Text className="font-graphik text-fgSecondary text-xs leading-[18px]">
                <Trans>
                  I understand stUSDS is an expert module that may function differently than other modules,
                  and I have reviewed the associated{' '}
                  <ExternalLink href={USER_RISKS_STUSDS_URL} showIcon={false} className="text-fgBrand">
                    User Risks
                  </ExternalLink>
                  .
                </Trans>
              </Text>
            </label>
          </div>
        )}

        {protocolPriceUnknown && (
          <Text className="text-error text-sm" data-testid="stusds-modal-price-unknown">
            {protocolPriceUnknownCopy}
          </Text>
        )}

        {prepareErrorMessage && amountReady && (
          <Text className="text-error text-sm" data-testid="stusds-modal-error">
            {prepareErrorMessage}
          </Text>
        )}
      </div>
    </div>
  );

  return renderInSlot(body);
}
