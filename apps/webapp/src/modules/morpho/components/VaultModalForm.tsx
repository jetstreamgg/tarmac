import { useMemo } from 'react';
import { useChainId } from 'wagmi';
import { formatUnits } from 'viem';
import { Trans } from '@lingui/react/macro';
import { t } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import { getVaultByAddress, type Token, useVaultMarketData, withdrawalsUnavailableFor } from '@/hooks';
import { withdrawalWording } from '@/components/product/withdrawalAvailability';
import {
  WITHDRAWALS_UNAVAILABLE_WORDING,
  WithdrawalsUnavailableDepositNotice
} from '@/components/product/WithdrawalsUnavailable';
import { formatBigInt, formatDecimalPercentage, formatNumber, projectAnnualEarnings } from '@/utils';
import { Text } from '@/modules/layout/components/Typography';
import { ModalAmountField } from '@/components/product/ModalAmountField';
import { ModalSummaryGrid } from '@/components/product/ModalSummaryGrid';
import { toGridCells } from '@/components/product/ModalGridCells';
import { TokenSelectorPill } from '@/components/product/TokenSelectorPill';
import { useModalEntryBody } from '@/modules/ui/hooks/useModalEntryBody';
import { enginePrepareErrorMessage } from '@/modules/ui/lib/enginePrepareErrorMessage';
import type { TransactionAnalytics } from '@/modules/ui/context/transactionContract';
import { signedAmount } from '@/modules/analytics/constants';
import { PopoverRateInfo } from '@/modules/ui/components/PopoverRateInfo';
import { useVaultLaunch, type VaultLaunchFlow } from '../hooks/useVaultLaunch';
import { useVaultTransactionForm, type VaultModalPreset } from '../hooks/useVaultTransactionForm';
import { buildVaultEntryRows, buildVaultReviewRows } from './vaultModalRows';
import { NO_VALUE } from '@/lib/constants';
import { useNetworkName } from '@/modules/ui/hooks/useNetworkName';
import { useModalFeeCell } from '@/modules/ui/hooks/useModalFeeCell';

export type { VaultModalPreset } from '../hooks/useVaultTransactionForm';

/**
 * Editable body for the vault "Supply to / Withdraw from {vault}" modals (Figma
 * 859:38105 / 859:38297 entries, 859:38553 / 859:38234 reviews), mounted as the
 * shared modal's entry screen — the vault analogue of `SavingsModalForm`. One
 * body, two flows.
 *
 * The form model (`useVaultTransactionForm`) owns the amount/Max state and the
 * ERC-4626 reads; this is the presentation: the DS amount field (label + 24px
 * asset icon + Heading-3 input, balance + 25/50/100% chips + asset chip) and
 * the two-column detail grid. The shared modal owns the confirm button and the
 * three-screen sequence (entry → review → wallet): this body keeps the gating +
 * review breakdown + step labels + wallet hero + toast titles live via
 * `updateModalContent` so it never remounts (input stays focused). Confirm on
 * the review fires the engine `execute` from `useVaultLaunch` — calldata is
 * unchanged.
 */
export function VaultModalForm({
  sessionId,
  flow,
  vaultAddress,
  assetToken,
  vaultName,
  netRate,
  preset
}: {
  sessionId: string;
  flow: VaultLaunchFlow;
  vaultAddress: `0x${string}`;
  assetToken: Token;
  vaultName: string;
  /** Net APY as a decimal fraction (e.g. 0.0445) for the rate + projected-earnings cells. */
  netRate?: number;
  preset?: VaultModalPreset;
}) {
  const chainId = useChainId();
  const { i18n } = useLingui();
  // Openable vaults come from the registry, so the lookup only misses on an
  // unsupported chain; the fallback keeps the flagship wording in that case.
  const riskProfile = getVaultByAddress(vaultAddress, chainId)?.riskProfile ?? 'vault-flagship';

  const form = useVaultTransactionForm({ flow, vaultAddress, assetToken, preset });
  const {
    isConnected,
    isSupply,
    decimals,
    value,
    debouncedAmount,
    available,
    availableKnown,
    isZero,
    insufficient,
    amountReady,
    debouncePending,
    position,
    isLiquidityConstrained,
    isLiquidityDataUnavailable,
    engineParams,
    toast,
    transactionScreenContent,
    onInput,
    setPercentAmount
  } = form;

  const { execute, nextCalls, steps, prepared, prepareError, calls, isBatch } = useVaultLaunch(engineParams);
  // Read-only: the row shows a dash until this resolves, and the confirm button never
  // waits on it.
  // Kept on while a new amount settles, showing the settled one's fee: turning it off
  // blanks the row (and the bundle toggle) on every keystroke.
  const feeCell = useModalFeeCell({
    calls,
    shouldUseBatch: isBatch,
    enabled: amountReady || debouncePending
  });
  const disabled = !amountReady || !prepared;
  const errorMessage = enginePrepareErrorMessage(prepared, prepareError);

  // The stars accent marks an incentive-boosted rate, mirroring the vault rate
  // popover (`MorphoRateBreakdownPopover`) — read from the same market data.
  const { data: marketData } = useVaultMarketData({ vaultAddress });
  const boostedRate = (marketData?.rate?.rewards?.length ?? 0) > 0;
  // 100% utilization on a Risk Capital vault: the supply flow warns on entry
  // and again on the review, and the Withdrawal cell states it.
  const withdrawalsUnavailable = withdrawalsUnavailableFor(
    riskProfile,
    marketData?.liquidity,
    marketData?.totalAssets
  );
  const showDepositWarning = isSupply && withdrawalsUnavailable;

  const networkName = useNetworkName(chainId);
  const rate = netRate !== undefined ? formatDecimalPercentage(netRate) : NO_VALUE;

  const formatAsset = (units: bigint) =>
    formatNumber(parseFloat(formatUnits(units, decimals)), { maxDecimals: 2 });
  const projectEarnings = (units: bigint) =>
    netRate !== undefined
      ? formatNumber(projectAnnualEarnings(parseFloat(formatUnits(units, decimals)), netRate), {
          maxDecimals: 2
        })
      : NO_VALUE;

  // Position after the action, clamped at zero for over-withdrawals (the
  // insufficient gate blocks submission anyway).
  const positionAfter = isSupply
    ? position + debouncedAmount
    : position > debouncedAmount
      ? position - debouncedAmount
      : 0n;

  // With zero liquidity the notice alone carries the message — the inline error
  // would repeat it word for word.
  const zeroLiquidity = !isSupply && isLiquidityConstrained && available === 0n;

  // Withdraw-only notice, one of three states; wording mirrors the widget's
  // SupplyWithdraw. Error red only for the blocking state.
  const liquidityNotice = !isSupply
    ? zeroLiquidity
      ? {
          tone: 'text-error',
          testId: 'vault-modal-liquidity-zero-notice',
          text: <Trans>Withdrawals are temporarily unavailable due to liquidity constraints.</Trans>
        }
      : isLiquidityDataUnavailable
        ? {
            tone: 'text-text',
            testId: 'vault-modal-liquidity-unknown-notice',
            text: (
              <Trans>
                Liquidity data is temporarily unavailable. Withdrawals may be limited by available liquidity.
              </Trans>
            )
          }
        : isLiquidityConstrained
          ? {
              tone: 'text-text',
              testId: 'vault-modal-liquidity-partial-notice',
              text: <Trans>You cannot withdraw your full balance due to current liquidity limits.</Trans>
            }
          : undefined
    : undefined;

  const rows = buildVaultEntryRows({
    rate,
    boostedRate,
    network: networkName,
    assetSymbol: assetToken.symbol,
    supplyBefore: formatAsset(position),
    supplyAfter: formatAsset(positionAfter),
    earningsBefore: projectEarnings(position),
    earningsAfter: projectEarnings(positionAfter),
    hasAmount: !isZero,
    networkFee: feeCell.fee?.formatted ?? NO_VALUE
  });

  // Review breakdown (Figma 859:38553 / 859:38234): the amount hero the wallet
  // screen also draws, over the review grid. Scalar deps keep the memo stable
  // across unrelated renders (matches the savings form).
  const amountDisplay = formatAsset(debouncedAmount);
  const earningsAfterDisplay = projectEarnings(positionAfter);
  // Resolved outside the memo so it keys on the string, not the i18n object.
  const withdrawalLabel = i18n._(
    withdrawalsUnavailable ? WITHDRAWALS_UNAVAILABLE_WORDING : withdrawalWording(riskProfile, flow)
  );
  const transactionContent = useMemo(
    () => (
      <div className="flex flex-col gap-8 sm:gap-12" data-testid={`vault-modal-${flow}-review`}>
        {transactionScreenContent}
        {showDepositWarning && (
          <WithdrawalsUnavailableDepositNotice
            assetSymbol={assetToken.symbol}
            testId="vault-modal-review-withdrawals-unavailable"
          />
        )}
        <ModalSummaryGrid
          rows={toGridCells(
            buildVaultReviewRows(flow, {
              amount: amountDisplay,
              assetSymbol: assetToken.symbol,
              estEarnings: earningsAfterDisplay,
              product: vaultName,
              rate,
              boostedRate,
              withdrawal: withdrawalLabel,
              network: networkName,
              networkFee: feeCell.fee?.formatted ?? NO_VALUE
            }),
            'vault-modal-row',
            feeCell
          )}
          dividerClassName="h-6"
        />
      </div>
    ),
    [
      flow,
      transactionScreenContent,
      amountDisplay,
      assetToken.symbol,
      earningsAfterDisplay,
      vaultName,
      rate,
      boostedRate,
      networkName,
      feeCell,
      withdrawalLabel,
      showDepositWarning
    ]
  );

  // Legacy VaultWidget payload shape (APP-444 B7): withdraw amounts negative.
  const analytics = useMemo<TransactionAnalytics>(
    () => ({
      widgetName: 'vaults',
      flow,
      action: flow,
      data: {
        module: 'morpho',
        product: vaultName,
        productAddress: vaultAddress,
        assetAddress: assetToken.address[chainId],
        assetSymbol: assetToken.symbol,
        isBatchTx: isBatch,
        amount: signedAmount(parseFloat(formatUnits(debouncedAmount, decimals)), flow)
      }
    }),
    [flow, vaultName, vaultAddress, assetToken, chainId, isBatch, debouncedAmount, decimals]
  );

  // Stable confirm over a live `execute` ref + the `updateModalContent` push that
  // keeps the shared modal's confirm gating / review breakdown / step labels /
  // wallet summary / toast titles in sync, and the entry-slot portal.
  const renderInSlot = useModalEntryBody({
    sessionId,
    execute,
    nextCalls,
    confirmDisabled: disabled,
    errorMessage,
    transactionContent,
    transactionScreenContent,
    steps,
    toast,
    // Every current vault asset is a $1-pegged stablecoin (USDC/USDS/USDT),
    // so the entered amount doubles as the USD notional (enhanced screening,
    // APP-517).
    usdValue: parseFloat(formatUnits(debouncedAmount, decimals)),
    analytics
  });

  const body = (
    <div className="flex flex-col gap-8 sm:gap-12" data-testid={`vault-modal-${flow}-form`}>
      <div className="flex flex-col gap-2">
        <ModalAmountField
          label={<Trans>Amount</Trans>}
          tokenSymbol={assetToken.symbol}
          value={value}
          decimals={decimals}
          onInput={onInput}
          disabled={!isConnected}
          balance={
            // "Available", not "Balance", when liquidity caps the figure below the position.
            <>
              {!isSupply && isLiquidityConstrained ? <Trans>Available</Trans> : <Trans>Balance</Trans>}:{' '}
              {isConnected && availableKnown ? formatAsset(available) : NO_VALUE}
            </>
          }
          onPercent={setPercentAmount}
          selector={
            // Figma 859:38126 draws the DS dropdown pill, but a vault has exactly
            // one underlying asset — the pill collapses to its static chip.
            <TokenSelectorPill tokens={[assetToken]} selected={assetToken} testId="vault-modal-asset" />
          }
          error={
            insufficient && !zeroLiquidity ? (
              <Text className="text-statusError text-sm" data-testid="vault-modal-amount-error">
                {isSupply ? (
                  <Trans>Insufficient balance</Trans>
                ) : isLiquidityConstrained ? (
                  // Floored: a rounded-up cap would name a maximum that itself fails
                  // the gate.
                  <Trans>
                    Insufficient liquidity. Maximum available is{' '}
                    {formatBigInt(available, { unit: decimals, roundingMode: 'floor' })} {assetToken.symbol}.
                  </Trans>
                ) : (
                  <Trans>Amount exceeds your position</Trans>
                )}
              </Text>
            ) : undefined
          }
          inputAriaLabel={isSupply ? t`Supply amount` : t`Withdraw amount`}
          inputTestId="vault-modal-amount-input"
          maxTestId="vault-modal-amount-max"
        />
        {liquidityNotice && (
          <div
            className={`ml-3 flex items-start ${liquidityNotice.tone}`}
            data-testid={liquidityNotice.testId}
          >
            <PopoverRateInfo type="morphoLiquidity" iconClassName={`mt-1 ${liquidityNotice.tone}`} />
            <Text variant="small" className="ml-2">
              {liquidityNotice.text}
            </Text>
          </div>
        )}
      </div>

      {showDepositWarning && (
        <WithdrawalsUnavailableDepositNotice
          assetSymbol={assetToken.symbol}
          testId="vault-modal-withdrawals-unavailable"
        />
      )}

      <ModalSummaryGrid rows={toGridCells(rows, 'vault-modal-row', feeCell)} dividerClassName="h-8" />
    </div>
  );

  return renderInSlot(body);
}
