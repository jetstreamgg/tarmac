import { useCallback, useEffect, useMemo, useState } from 'react';
import { useChainId, useConnection } from 'wagmi';
import { useQueryClient } from '@tanstack/react-query';
import { Trans } from '@lingui/react/macro';
import { RateInfo } from '@/components/product/RateInfo';
import { t } from '@lingui/core/macro';
import {
  getIlkName,
  RISK_LEVEL_THRESHOLDS,
  RiskLevel,
  TOKENS,
  useCollateralData,
  useSimulatedVault,
  useTokenBalance,
  ZERO_ADDRESS
} from '@/hooks';
import { useSettledAmount } from '@/modules/ui/hooks/useSettledAmount';
import { formatBigInt, formatUsd } from '@/utils';
import { QueryParams, NO_VALUE } from '@/lib/constants';
import { useAppSearchParams } from '@/lib/navigation';
import { StakeSky } from '@/modules/icons';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { TakeoverShell } from '@/components/product/TakeoverShell';
import { useStakeConfirmHold } from '../hooks/useStakeConfirmHold';
import { enginePrepareErrorMessage } from '@/modules/ui/lib/enginePrepareErrorMessage';
import { stakeRevertCard } from '../lib/revertCard';
import { maxWithdrawWithinRisk, repayToWithdraw } from '../lib/liquidation';
import { TokenIcon } from '@/modules/ui/components/TokenIcon';
import { calculateMaxRepayable, repayGapOptions } from '../lib/manageRepay';
import { formatSimulationErrorMessage } from '../lib/simulationErrorMessage';
import { invalidateStakeQueries } from '../lib/invalidateStakeQueries';
import { StakeManageFlowInit, useStakeManageFlowState } from '../hooks/useStakeManageFlowState';
import { useStakePositionDetail } from '../hooks/useStakePositionDetail';
import { useStakeManageLaunch } from '../hooks/useStakeManageLaunch';
import type { StakeLaunchContentContext } from '../hooks/useStakeConfirmContent';
import { StakeManageStakeCard } from './StakeManageStakeCard';
import { StakeManageBorrowCard, RiskPill } from './StakeManageBorrowCard';
import { UpdatedHourlyBadge } from './StakeManageCard';
import { StakeManageConfirmSummary } from './StakeManageConfirmSummary';
import { StakeConfirmGrid } from './StakeConfirmGrid';
import { formatOraclePrice } from '../lib/formatStakeAmount';
import type { AmountChip } from './StakeTakeoverAmountField';
import { calculateAvailableBorrow, isMinCollateralNotMet, isMinCollateralReached } from '../lib/maxBorrow';
import { wadToFloat } from '../lib/stakeUsdNotional';

const CENT = 10n ** 16n;

const WIPE_ALL_DEBT_REFRESH_MS = 5 * 60_000;

/**
 * "Manage a position" full-page sheet (F5, UX 1050:21454+): a position-summary
 * strip and two independently-toggleable cards over one Confirm (reward and
 * delegate changes open their own modals from the details view). All data
 * wiring lives here; the cards render props. Simulation composes the legacy
 * Free/Repay math verbatim (M9): collateral = existing + lock − free, debt =
 * existing + borrow − wipe, both floored at zero, simulated against the
 * existing debt. One launch stages the combined actions through the F1 manage
 * calldata (legacy MANAGE multicall semantics).
 */
export function ManagePositionTakeover({
  urnIndex,
  init,
  onClose,
  scrimHandoff
}: {
  urnIndex: number;
  init: StakeManageFlowInit;
  onClose: () => void;
  /** Opened from the details modal, whose scrim is already up — see TakeoverShell. */
  scrimHandoff?: boolean;
}) {
  const chainId = useChainId();
  const { address } = useConnection();
  const [, setSearchParams] = useAppSearchParams();
  const queryClient = useQueryClient();
  const ilkName = getIlkName(2);

  const detail = useStakePositionDetail(urnIndex);
  const existingVault = detail.vault;
  const existingDebt = existingVault?.debtValue ?? 0n;
  const existingCollateral = existingVault?.collateralAmount ?? 0n;

  const [state, dispatch] = useStakeManageFlowState(init);
  // Close position stages the max on both cards as soon as the vault resolves:
  // all the SKY, and the full debt as wipeAll (the repay 100% chip). A debt-free
  // position only withdraws, so its borrow toggle goes back off.
  const [closePending, setClosePending] = useState(!!init.closePosition);
  if (closePending && !detail.vaultLoading && existingVault) {
    setClosePending(false);
    dispatch({ type: 'setSkyAmount', amount: existingCollateral });
    if (existingDebt > 0n) dispatch({ type: 'setUsdsAmount', amount: existingDebt, wipeAll: true });
    else dispatch({ type: 'setBorrowEnabled', enabled: false });
  }
  // Only a debt-free position gets a borrow toggle (Figma 3015:60677); with debt the
  // cards are interlinked, so both stay open (3015:58333). Stake is always on.
  const borrowOptional = !detail.vaultLoading && existingDebt === 0n;
  const borrowOn = !borrowOptional || state.borrowEnabled;
  const wipeAll = borrowOn && state.borrowMode === 'repay' && state.wipeAll;
  // wipeAll repays the debt as of execution, so the staged repay tracks it as it accrues.
  const usdsAmount = wipeAll ? existingDebt : state.usdsAmount;
  // Nothing else re-reads the vault while the sheet is open, and the wipeAll approve is sized off this debt.
  const { refetchVault } = detail;
  useEffect(() => {
    if (!wipeAll) return;
    const id = setInterval(refetchVault, WIPE_ALL_DEBT_REFRESH_MS);
    return () => clearInterval(id);
  }, [wipeAll, refetchVault]);

  // Amounts routed through each card's mode; the reducer clears amounts on
  // toggle-off and mode switches, so these stay consistent by construction.
  // A cleared amount (mode switch, toggle-off, emptied field) and a mode switch
  // settle at once; otherwise the stale debounced value would validate under the
  // new mode.
  const { debouncedAmount: debouncedSkyAmount } = useSettledAmount(state.skyAmount, state.stakeMode);
  const { debouncedAmount: debouncedUsdsInput } = useSettledAmount(state.usdsAmount, state.borrowMode);
  // Accrual isn't typing, so wipeAll skips the debounce.
  const debouncedUsdsAmount = wipeAll ? usdsAmount : debouncedUsdsInput;
  const skyToLock = state.stakeMode === 'stake' ? debouncedSkyAmount : 0n;
  const skyToFree = state.stakeMode === 'withdraw' ? debouncedSkyAmount : 0n;
  const usdsToBorrow = borrowOn && state.borrowMode === 'borrow' ? debouncedUsdsAmount : 0n;
  const usdsToWipe = borrowOn && state.borrowMode === 'repay' ? debouncedUsdsAmount : 0n;

  // Legacy Free.tsx/Repay.tsx simulation inputs, composed (M9).
  const newCollateralAmount = existingCollateral + skyToLock - skyToFree;
  const newDebtValue = existingDebt + usdsToBorrow - usdsToWipe;

  // Live-composed amounts for the slider and display surfaces:
  // useSimulatedVault's per-amount work is pure math over cached chain reads,
  // so it can track the raw amounts frame-for-frame while the RPC-bound seams
  // and validation stay debounced.
  const liveSkyToLock = state.stakeMode === 'stake' ? state.skyAmount : 0n;
  const liveSkyToFree = state.stakeMode === 'withdraw' ? state.skyAmount : 0n;
  const liveUsdsToBorrow = borrowOn && state.borrowMode === 'borrow' ? usdsAmount : 0n;
  const liveUsdsToWipe = borrowOn && state.borrowMode === 'repay' ? usdsAmount : 0n;
  const liveCollateralAmount = existingCollateral + liveSkyToLock - liveSkyToFree;
  const liveDebtValue = existingDebt + liveUsdsToBorrow - liveUsdsToWipe;
  const { data: simulatedVault, isLoading: liveSimLoading } = useSimulatedVault(
    liveCollateralAmount > 0n ? liveCollateralAmount : 0n,
    liveDebtValue > 0n ? liveDebtValue : 0n,
    existingDebt,
    ilkName
  );
  // Debounced simulation for validation, so errors wait for typing to settle.
  const {
    data: debouncedVault,
    isLoading: debouncedSimLoading,
    error: debouncedSimError
  } = useSimulatedVault(
    newCollateralAmount > 0n ? newCollateralAmount : 0n,
    newDebtValue > 0n ? newDebtValue : 0n,
    existingDebt,
    ilkName
  );
  // A pending debounce still validates the previous amounts, so its verdict
  // would flash stale errors; treat that window as loading instead.
  const simulationSettling = debouncedSkyAmount !== state.skyAmount || debouncedUsdsAmount !== usdsAmount;
  const simulationLoading = debouncedSimLoading || simulationSettling;
  const simulationError = simulationSettling ? null : debouncedSimError;
  const { data: collateralData, isLoading: collateralLoading } = useCollateralData(ilkName);

  const { data: skyBalance, isLoading: skyBalanceLoading } = useTokenBalance({
    address,
    token: TOKENS.sky.address[chainId as keyof typeof TOKENS.sky.address],
    chainId
  });
  const { data: usdsBalance } = useTokenBalance({
    address,
    token: TOKENS.usds.address[chainId as keyof typeof TOKENS.usds.address],
    chainId
  });

  // ---- Card 1 validation ----------------------------------------------------
  // The partial-repay ceiling is the stored-rate one `wipe` enforces, not
  // debt − dust on the projected (dripped) debt.
  const projectedPartialMax = existingDebt - (existingVault?.dust ?? 0n);
  const partialRepayMax =
    existingVault?.maxPartialRepay !== undefined && existingVault.maxPartialRepay < projectedPartialMax
      ? existingVault.maxPartialRepay
      : projectedPartialMax;
  const liquidationThreshold = RISK_LEVEL_THRESHOLDS.find(
    risk => risk.level === RiskLevel.LIQUIDATION
  )?.threshold;
  // Legacy Free.tsx:51-77 verbatim (M10).
  const isLiquidationError = !!(
    skyToFree &&
    skyToFree > 0n &&
    debouncedVault?.liquidationProximityPercentage &&
    liquidationThreshold &&
    debouncedVault.liquidationProximityPercentage > liquidationThreshold
  );
  const isCappedOsmError = !!(
    skyToFree &&
    skyToFree > 0n &&
    !!debouncedVault?.delayedPrice &&
    !!debouncedVault?.liquidationPrice &&
    debouncedVault.liquidationPrice > debouncedVault.delayedPrice
  );
  // Figma 3015:62253 / 3015:56730 withdraw bounds: the liquidation-safe max
  // and, while debt remains, the min-collateral bound (collateral −
  // minCollateralForDust). The safe max is the most that keeps the resulting
  // debt under the proximity threshold gating the field, not the bare
  // liquidation-ratio bound, which the field would reject as well.
  const maxWithdrawSafe =
    debouncedVault?.liquidationRatio && debouncedVault?.delayedPrice && liquidationThreshold
      ? maxWithdrawWithinRisk({
          collateral: existingCollateral,
          debtValue: newDebtValue,
          liquidationRatio: debouncedVault.liquidationRatio,
          delayedPrice: debouncedVault.delayedPrice,
          riskPrice: debouncedVault.riskPrice ?? debouncedVault.delayedPrice,
          threshold: liquidationThreshold
        })
      : undefined;
  const isMinCollateralWithdrawError =
    skyToFree > 0n &&
    newDebtValue > 0n &&
    debouncedVault?.minCollateralForDust !== undefined &&
    newCollateralAmount < debouncedVault.minCollateralForDust;
  const maxWithdrawForMinCollateral =
    debouncedVault?.minCollateralForDust !== undefined &&
    existingCollateral > debouncedVault.minCollateralForDust
      ? existingCollateral - debouncedVault.minCollateralForDust
      : 0n;
  // How a blocked withdraw gets unblocked (APP-609): the least repay that
  // clears the risk bound, or the full debt when that repay would cross the
  // dust floor or the min stake to borrow still binds. Not offered while
  // card 2 stages a borrow, which is what blocks the withdraw then.
  const withdrawBlocked = isCappedOsmError || isLiquidationError || isMinCollateralWithdrawError;
  const repayToUnblock =
    withdrawBlocked && existingDebt > 0n && usdsToBorrow === 0n && maxWithdrawSafe !== undefined
      ? repayToWithdraw({
          collateral: existingCollateral,
          withdraw: skyToFree,
          debtValue: existingDebt,
          liquidationRatio: debouncedVault!.liquidationRatio!,
          delayedPrice: debouncedVault!.delayedPrice!,
          riskPrice: debouncedVault!.riskPrice ?? debouncedVault!.delayedPrice!,
          threshold: liquidationThreshold!
        })
      : undefined;
  const partialUnblocks =
    repayToUnblock !== undefined &&
    repayToUnblock > 0n &&
    !isMinCollateralWithdrawError &&
    repayToUnblock <= partialRepayMax &&
    (debouncedVault?.minCollateralForDust === undefined ||
      newCollateralAmount >= debouncedVault.minCollateralForDust);
  // A zero repay outside the min-stake case means another bound blocks; no hint then.
  const unblockRepay =
    repayToUnblock === undefined || (repayToUnblock === 0n && !isMinCollateralWithdrawError)
      ? undefined
      : partialUnblocks
        ? repayToUnblock
        : existingDebt;
  const unblockAffordable =
    unblockRepay !== undefined && usdsBalance?.value !== undefined && usdsBalance.value >= unblockRepay;
  const balanceNote =
    unblockAffordable || usdsBalance?.value === undefined
      ? ''
      : ' ' + t`You have ${formatBigInt(usdsBalance.value)} USDS.`;
  const debtLabel = formatBigInt(existingDebt);
  const dustLabel = formatBigInt(existingVault?.dust ?? 0n);
  const fullRepayHint = t`Repay all ${debtLabel} USDS first (debt can't stay below ${dustLabel}).`;
  const liquidationMessage = (maxWithdraw: bigint) => {
    const base = t`Withdrawing this would liquidate your position.`;
    const max = maxWithdraw > 0n ? formatBigInt(maxWithdraw) : undefined;
    if (unblockRepay === undefined) return max ? `${base} ${t`Max ${max} SKY.`}` : base;
    const repay = formatBigInt(unblockRepay);
    const hint = partialUnblocks
      ? max
        ? t`Max ${max} SKY, or repay ${repay} USDS first.`
        : t`Repay ${repay} USDS first.`
      : max
        ? t`Max ${max} SKY, or repay all ${debtLabel} USDS first (debt can't stay below ${dustLabel}).`
        : fullRepayHint;
    return `${base} ${hint}${balanceNote}`;
  };
  const stageUnblockRepay = () => {
    if (unblockRepay === undefined) return;
    dispatch({ type: 'setBorrowMode', mode: 'repay' });
    dispatch({ type: 'setUsdsAmount', amount: unblockRepay, wipeAll: !partialUnblocks });
  };
  const stakeErrorAction: AmountChip | undefined =
    unblockRepay !== undefined && unblockAffordable
      ? {
          key: 'unblock-repay',
          label: partialUnblocks ? t`Repay ${formatBigInt(unblockRepay)} USDS` : t`Repay all`,
          onClick: stageUnblockRepay
        }
      : undefined;

  const stakeError =
    state.stakeMode === 'stake'
      ? skyBalance !== undefined && state.skyAmount > skyBalance.value && state.skyAmount !== 0n
        ? t`Insufficient funds`
        : undefined
      : // Never validate against the unresolved vault read's 0n fallback.
        existingVault !== undefined && state.skyAmount > existingCollateral && state.skyAmount !== 0n
        ? t`Insufficient funds`
        : // The capped-OSM state implies max liquidation risk (the F8 proximity
          // short-circuit reports 100 whenever liquidation price ≥ delayed
          // price), so the more specific message must win the tie — after it,
          // the generic risk error is unreachable-shadowed, not the reverse.
          isCappedOsmError || isLiquidationError
          ? maxWithdrawSafe !== undefined && newDebtValue > 0n
            ? liquidationMessage(maxWithdrawSafe)
            : isCappedOsmError
              ? t`Liquidation price is higher than the capped OSM SKY price`
              : t`Liquidation risk too high`
          : isMinCollateralWithdrawError
            ? unblockRepay !== undefined
              ? `${t`You cannot withdraw more than ${formatBigInt(maxWithdrawForMinCollateral)} SKY, as this may result in liquidation.`} ${fullRepayHint}${balanceNote}`
              : t`You cannot withdraw more than ${formatBigInt(maxWithdrawForMinCollateral)} SKY, as this may result in liquidation. You must first repay your position or close it entirely.`
            : undefined;
  const stakeCardValid = state.skyAmount === 0n || !stakeError;

  // ---- Card 2 validation ----------------------------------------------------
  const { fromDebtCeiling: availableBorrowFromDebtCeiling, balance: availableBorrowBalance } =
    calculateAvailableBorrow(collateralData, simulatedVault?.maxSafeBorrowableIntAmount);

  // Live, like the slider axis: a debounced gate lags the bar in both directions.
  const minCollateralNotMet = state.borrowMode === 'borrow' && isMinCollateralNotMet(simulatedVault);

  const maxRepayable = calculateMaxRepayable({
    debtValue: existingDebt,
    dust: existingVault?.dust,
    balance: usdsBalance?.value,
    partialMax: existingVault?.maxPartialRepay
  });

  // Legacy Repay.tsx error ladder (M11).
  const minDebtNotMet = usdsToWipe > 0n && newDebtValue > 0n && usdsToWipe > partialRepayMax;
  const hasEnoughUsds =
    !!usdsBalance?.value && usdsBalance.value > 0n && usdsBalance.value >= debouncedUsdsAmount;

  // Dust-gap copy names the exact ways out (Figma 3297:71046): repay up to
  // debt − dust (capped at the wallet) and keep the position, or repay all to
  // close it. A wallet short of the full debt drops the close option; a debt
  // already at or under dust has no partial option and only closing left.
  const gap = repayGapOptions({
    debtValue: existingDebt,
    dust: existingVault?.dust ?? 0n,
    balance: usdsBalance?.value,
    partialMax: existingVault?.maxPartialRepay
  });
  const gapFloor = formatBigInt(existingVault?.dust ?? 0n);
  // Floored to the cent so the quoted figure is itself repayable.
  const gapPartial = formatBigInt((gap.partialMax / CENT) * CENT);
  const gapFull = formatBigInt(existingDebt);
  const gapError =
    gap.partial && gap.full
      ? t`Your position needs at least ${gapFloor} USDS of debt to stay open. You can repay up to ${gapPartial} and keep it, or repay the full ${gapFull} to close it.`
      : gap.partial
        ? t`Your position needs at least ${gapFloor} USDS of debt to stay open. You can repay up to ${gapPartial} and keep it.`
        : t`Your position needs at least ${gapFloor} USDS of debt to stay open. Repay the full ${gapFull} to close it.`;

  // No amount gates on the simulation branches: a lock/free-only simulation
  // failure must still say why Confirm is dead. minCollateralNotMet keeps its
  // own warning card instead; at a staged amount of 0 the mapper swaps in
  // generic copy (the amount can't be the problem — see
  // formatSimulationErrorMessage).
  const borrowError =
    state.borrowMode === 'borrow'
      ? usdsToBorrow > availableBorrowFromDebtCeiling
        ? t`Requested borrow amount exceeds the debt ceiling`
        : minCollateralNotMet
          ? undefined
          : formatSimulationErrorMessage(simulationError?.message, existingVault?.dust, usdsToBorrow)
      : minDebtNotMet
        ? gapError
        : !hasEnoughUsds && usdsToWipe > 0n
          ? t`You'll need USDS in your wallet to repay. Swap or transfer some in first.`
          : newDebtValue < 0n
            ? t`Amount exceeds debt`
            : formatSimulationErrorMessage(simulationError?.message, undefined, usdsToWipe);

  const borrowCardValid =
    !borrowOn ||
    (state.borrowMode === 'borrow'
      ? !minCollateralNotMet &&
        // <= so the exact ceiling headroom (what the 100% chip stages when the
        // ceiling binds) stays valid — strict < left Confirm disabled with no error.
        ((usdsToBorrow > 0n && usdsToBorrow <= availableBorrowFromDebtCeiling) || !usdsToBorrow) &&
        !simulationError &&
        !simulationLoading
      : (state.usdsAmount === 0n && !state.wipeAll) ||
        (!borrowError && !simulationError && !simulationLoading));

  // Reward/delegate pass through unchanged so the calldata gating sees no change.
  const currentDelegate =
    detail.voteDelegate && detail.voteDelegate !== ZERO_ADDRESS ? detail.voteDelegate : undefined;

  // ---- Confirm gating (M20) -------------------------------------------------
  const debounceSettled = debouncedSkyAmount === state.skyAmount && debouncedUsdsAmount === usdsAmount;
  const hasChange = skyToLock > 0n || skyToFree > 0n || usdsToBorrow > 0n || usdsToWipe > 0n || wipeAll;
  // Every staged change is relative to the existing position, so nothing may
  // confirm against an unresolved vault read.
  const formValid = hasChange && debounceSettled && stakeCardValid && borrowCardValid && !detail.vaultLoading;

  const close = useCallback(() => {
    onClose();
  }, [onClose]);

  const onSuccess = useCallback(() => {
    // Fresh on-chain reads (vault, balances, allowances) on return — manage
    // txs change what every read hook reports; the indexer-backed positions
    // rows and activity refetch once the indexer has the tx (refreshHistoryAfterTx).
    invalidateStakeQueries(queryClient);
    setSearchParams(
      params => {
        params.delete(QueryParams.Flow);
        params.delete(QueryParams.UrnIndex);
        params.delete(QueryParams.StakeTab);
        params.set(QueryParams.Tab, 'positions');
        return params;
      },
      { replace: true }
    );
  }, [queryClient, setSearchParams]);

  // Amount heroes: the wallet/status screen's compact summary, and the top of
  // the review body.
  const heroes = useMemo(
    () => (
      <StakeManageConfirmSummary
        skyToLock={skyToLock}
        skyToFree={skyToFree}
        usdsToBorrow={usdsToBorrow}
        usdsToWipe={usdsToWipe}
        skyPriceUsd={detail.skyPriceUsd}
      />
    ),
    [skyToLock, skyToFree, usdsToBorrow, usdsToWipe, detail.skyPriceUsd]
  );
  const hasAmounts = skyToLock > 0n || skyToFree > 0n || usdsToBorrow > 0n || usdsToWipe > 0n;

  // The review body is built from the engine's own routing, so the grid can
  // price the live network fee (see `transactionContent` on the launch hook).
  // The launch hook re-pushes it as that routing and these figures change, so
  // what the modal shows keeps up until the transaction leaves IDLE. The
  // debounced simulation is the "after" vault — the same one the borrow card's
  // risk row reads, so the two can't disagree.
  // Every dep below must be a SCALAR or a memoized value: the launch hook
  // re-pushes this body whenever its identity changes, and each push
  // re-renders the provider — which re-renders this host. An unmemoized object
  // in here (`useSimulatedVault` rebuilds its `data` every render) would make
  // that a loop, which is why the grid takes the risk tier and liquidation
  // price as scalars rather than the two vaults.
  const renderConfirmSummary = useCallback(
    ({ calls, legCount }: StakeLaunchContentContext) => (
      <div className="flex flex-col gap-8">
        {hasAmounts && heroes}
        <StakeConfirmGrid
          calls={calls}
          legCount={legCount}
          hasPosition
          stakedBefore={existingCollateral}
          stakedAfter={newCollateralAmount > 0n ? newCollateralAmount : 0n}
          debtBefore={existingDebt}
          debtAfter={newDebtValue > 0n ? newDebtValue : 0n}
          riskBefore={existingVault?.riskLevel}
          riskAfter={debouncedVault?.riskLevel}
          liquidationBefore={existingVault?.liquidationPrice}
          liquidationAfter={debouncedVault?.liquidationPrice}
          stabilityFee={detail.stabilityFee}
          delegateFrom={currentDelegate}
        />
      </div>
    ),
    [
      hasAmounts,
      heroes,
      existingCollateral,
      newCollateralAmount,
      detail.stabilityFee,
      existingDebt,
      newDebtValue,
      existingVault?.riskLevel,
      existingVault?.liquidationPrice,
      debouncedVault?.riskLevel,
      debouncedVault?.liquidationPrice,
      currentDelegate
    ]
  );

  const {
    launch,
    locked,
    restore,
    usdValue,
    prepared,
    isLoading: launchLoading,
    prepareError: launchPrepareError
  } = useStakeManageLaunch({
    urnIndex: BigInt(urnIndex),
    urnAddress: detail.urnAddress,
    skyToLock,
    skyToFree,
    usdsToBorrow,
    usdsToWipe,
    wipeAll,
    selectedRewardContract: detail.rewardContract,
    selectedDelegate: detail.voteDelegate,
    enabled: formValid,
    transactionContent: renderConfirmSummary,
    // No staged amount (a reward- or delegate-only change) leaves no hero to
    // show, so the wallet screen falls back to the full review body.
    transactionScreenContent: hasAmounts ? heroes : undefined,
    onSuccess
  });

  // This host outlives the transaction (page-mounted), so pass null while the
  // form is invalid — a stale execution error must not masquerade as a prepare
  // failure once the engine is disabled. Same while the engine is re-simulating
  // (`prepared` dips false with the previous run's write/mining error still
  // set): a genuine prepare failure survives the load and shows on settle.
  //
  // One message at a time: while a card shows its own error or notice (the
  // debt ceiling, the borrow minimum), the prepare failure isn't shown.
  const cardMessageShown =
    !!stakeError ||
    (borrowOn &&
      (!!borrowError ||
        minCollateralNotMet ||
        (state.borrowMode === 'borrow' && collateralData?.debtCeilingUtilization === 1)));
  const launchErrorMessage = cardMessageShown
    ? undefined
    : enginePrepareErrorMessage(prepared, formValid && !launchLoading ? launchPrepareError : null);
  const confirmHold = useStakeConfirmHold({
    usdValue,
    actionable: formValid && prepared && !launchLoading,
    launchErrorMessage
  });

  // Est. annual rewards for card 1 (M22): rate × collateral, in USD. The BA
  // Labs rate is a VALUE APR, so the projection is a SKY-equivalent value
  // rather than a count of any one token — the treatment the position details
  // modal and the confirm grid already use.
  const estRewardsUsd = (staked: bigint) =>
    detail.rewardsRate !== null && detail.skyPriceUsd !== null
      ? wadToFloat(staked) * detail.rewardsRate * detail.skyPriceUsd
      : null;
  const estCurrentUsd = estRewardsUsd(existingCollateral);
  const estNextUsd =
    state.skyAmount > 0n ? estRewardsUsd(newCollateralAmount > 0n ? newCollateralAmount : 0n) : null;

  const enableBorrow = (enabled: boolean) => {
    dispatch({ type: 'setBorrowEnabled', enabled });
    // Same as the open flow: a debt-free urn pre-selects the dust minimum on switch-on.
    const dust = existingVault?.dust ?? simulatedVault?.dust;
    if (
      enabled &&
      state.borrowMode === 'borrow' &&
      dust !== undefined &&
      !simulationError &&
      !minCollateralNotMet &&
      state.usdsAmount === 0n
    ) {
      dispatch({ type: 'setUsdsAmount', amount: dust });
    }
  };

  // Why Confirm is dead, at the bottom of the card it's about (a revert about
  // the reward, say, under the stake card) rather than loose on the overlay;
  // anything about the whole form (the wrong chain, screening, an unmapped
  // revert) under the last card. Its own element per failure, so the alert
  // mounts fresh for screen readers.
  const noteCard = confirmHold.alert?.kind === 'prepare' ? stakeRevertCard(launchPrepareError) : undefined;
  const blockedNote = confirmHold.alert && (
    <p
      className="text-statusError text-sm"
      data-testid={
        confirmHold.alert.kind === 'prepare'
          ? 'stake-manage-error'
          : `stake-manage-${confirmHold.alert.kind}-blocked`
      }
      role="alert"
    >
      {confirmHold.alert.message}
    </p>
  );

  return (
    <TakeoverShell
      scrimHandoff={scrimHandoff}
      title={<Trans>Manage a position</Trans>}
      badge={
        <>
          <StakeSky className="h-4 w-4" />
          <Trans>SKY Staking</Trans>
        </>
      }
      // Design QA 2800:91832: "There's no back arrow, only 'X' icon to close"
      // — the sheet no longer returns to the details modal.
      onClose={close}
      locked={locked}
      onOpenTransaction={restore}
      dataTestId="stake-manage-takeover"
      footer={
        <>
          {/* Why Confirm is dead shows at the bottom of a card instead
              (blockedNote) — the helper copy would be a lie next to it. */}
          {!confirmHold.alert && (
            <p className="text-textSecondary max-w-xs text-sm">
              <Trans>Review the changes to your position, and continue to confirm it in your wallet.</Trans>
            </p>
          )}
          <Button
            variant="primary"
            size="xl"
            onClick={launch}
            disabled={confirmHold.disabled}
            loading={confirmHold.loading}
            data-testid="stake-manage-confirm"
            className="ml-auto px-10"
          >
            <Trans>Confirm</Trans>
          </Button>
        </>
      }
    >
      {/* Position summary strip (comp 1036:213826; flows UX 1050:21454):
          32px above and below, 12px inset (Design QA 2800:91832 padding
          annotation) — the shell's card column adds nothing of its own. */}
      <section
        data-testid="stake-manage-position-summary"
        className="flex flex-col gap-8 px-3 py-8"
        aria-label="Position summary"
      >
        <h3 className="text-text font-circle text-base leading-[18px] font-medium tracking-[-0.32px]">
          <Trans>Position summary</Trans>
        </h3>
        <div className="flex flex-wrap items-center gap-9">
          <div className="flex flex-col gap-3.5">
            <span className="text-textSecondary text-xs leading-[18px]">
              <Trans>Staked amount</Trans>
            </span>
            <span className="text-text font-circle flex items-center gap-3 text-[32px] leading-[35px] font-medium tracking-[-0.64px]">
              <TokenIcon token={{ symbol: 'SKY' }} width={40} className="h-10 w-10" showChainIcon={false} />
              {detail.vaultLoading ? (
                <Skeleton className="h-[35px] w-24" />
              ) : (
                formatBigInt(existingCollateral)
              )}
            </span>
          </div>
          <span className="bg-borderPrimary h-12 w-px shrink-0 self-center" aria-hidden />
          <div className="flex flex-col gap-3.5">
            <span className="text-textSecondary text-xs leading-[18px]">
              <Trans>Borrowed amount</Trans>
            </span>
            <span className="text-text font-circle flex items-center gap-3 text-[32px] leading-[35px] font-medium tracking-[-0.64px]">
              <TokenIcon token={{ symbol: 'USDS' }} width={40} className="h-10 w-10" showChainIcon={false} />
              {detail.vaultLoading ? <Skeleton className="h-[35px] w-24" /> : formatBigInt(existingDebt)}
            </span>
          </div>
        </div>
        <div className="flex flex-wrap items-start gap-4">
          <div className="flex flex-col gap-1">
            <span className="text-textSecondary text-xs leading-[18px]">
              <Trans>Rewards received</Trans>
            </span>
            <span className="text-text font-circle flex items-center gap-1 text-sm leading-4 font-medium tracking-[-0.28px]">
              {detail.rewardsEarnedLoading ? (
                <Skeleton className="h-4 w-14" />
              ) : (
                `+${formatUsd(detail.rewardsEarnedUsd)}`
              )}
              {detail.rewardSymbol && (
                <TokenIcon
                  token={{ symbol: detail.rewardSymbol }}
                  width={12}
                  className="h-3 w-3"
                  showChainIcon={false}
                />
              )}
            </span>
          </div>
          <span className="bg-borderPrimary h-8 w-px shrink-0 self-center" aria-hidden />
          <div className="flex flex-col gap-1">
            <span className="text-textSecondary text-xs leading-[18px]">
              <Trans>Liquidation risk</Trans>
            </span>
            <span className="text-text font-circle flex h-4 items-center text-sm leading-4 font-medium tracking-[-0.28px]">
              {detail.vaultLoading ? (
                <Skeleton className="h-4 w-14" />
              ) : existingDebt > 0n && existingVault?.riskLevel ? (
                <RiskPill riskLevel={existingVault.riskLevel} dataTestId="stake-manage-summary-risk" />
              ) : (
                NO_VALUE
              )}
            </span>
          </div>
          <span className="bg-borderPrimary h-8 w-px shrink-0 self-center" aria-hidden />
          <div className="flex flex-col gap-1">
            <span className="text-textSecondary text-xs leading-[18px]">
              <Trans>Liquidation price</Trans>
            </span>
            <span className="text-text font-circle text-sm leading-4 font-medium tracking-[-0.28px]">
              {detail.vaultLoading ? (
                <Skeleton className="h-4 w-14" />
              ) : existingDebt > 0n && existingVault?.liquidationPrice !== undefined ? (
                formatOraclePrice(existingVault.liquidationPrice)
              ) : (
                NO_VALUE
              )}
            </span>
          </div>
          <span className="bg-borderPrimary h-8 w-px shrink-0 self-center" aria-hidden />
          <div className="flex flex-col gap-1">
            <span className="text-textSecondary flex items-center gap-1 text-xs leading-[18px]">
              <Trans>Capped OSM SKY price</Trans>
              <RateInfo type="cappedOsmSkyPrice" />
            </span>
            <span className="text-text font-circle flex items-center gap-2 text-sm leading-4 font-medium tracking-[-0.28px]">
              {detail.vaultLoading ? (
                <Skeleton className="h-4 w-14" />
              ) : existingVault?.delayedPrice !== undefined ? (
                formatOraclePrice(existingVault.delayedPrice)
              ) : (
                NO_VALUE
              )}
              <UpdatedHourlyBadge />
            </span>
          </div>
        </div>
      </section>

      <StakeManageStakeCard
        mode={state.stakeMode}
        onModeChange={mode => dispatch({ type: 'setStakeMode', mode })}
        amount={state.skyAmount}
        onAmountChange={amount => dispatch({ type: 'setSkyAmount', amount })}
        walletBalance={skyBalance?.value}
        walletBalanceLoading={skyBalanceLoading}
        stakedAmount={existingCollateral}
        stakedAmountLoading={detail.vaultLoading}
        rewardsRate={detail.rewardsRate}
        rateLoading={detail.rateLoading}
        estCurrentUsd={estCurrentUsd}
        estNextUsd={estNextUsd}
        minStakeToBorrow={simulatedVault?.minCollateralForDust}
        minStakeToBorrowLoading={liveSimLoading}
        minStakeReached={isMinCollateralReached(liveCollateralAmount, simulatedVault?.minCollateralForDust)}
        error={stakeError}
        errorAction={stakeError ? stakeErrorAction : undefined}
        notice={noteCard === 'stake' ? blockedNote : undefined}
      />

      <StakeManageBorrowCard
        mode={state.borrowMode}
        onModeChange={mode => dispatch({ type: 'setBorrowMode', mode })}
        enabled={borrowOn}
        onEnabledChange={borrowOptional ? enableBorrow : undefined}
        amount={usdsAmount}
        onAmountChange={(amount, stagedWipeAll) =>
          dispatch({ type: 'setUsdsAmount', amount, wipeAll: stagedWipeAll })
        }
        existingVault={existingVault}
        positionLoading={detail.vaultLoading}
        simulatedVault={simulatedVault}
        simulationLoading={liveSimLoading}
        collateralData={collateralData}
        collateralLoading={collateralLoading}
        maxBorrowable={availableBorrowBalance}
        maxRepayable={maxRepayable}
        wipeAll={state.wipeAll}
        minCollateralNotMet={minCollateralNotMet}
        minCollateralForDust={simulatedVault?.minCollateralForDust}
        currentCollateral={liveCollateralAmount > 0n ? liveCollateralAmount : 0n}
        hasStagedChange={state.skyAmount > 0n || (borrowOn && (state.usdsAmount > 0n || state.wipeAll))}
        error={borrowError}
        notice={noteCard !== 'stake' ? blockedNote : undefined}
      />
    </TakeoverShell>
  );
}
