import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { useChainId, useConnection } from 'wagmi';
import { mainnet } from 'viem/chains';
import { formatUnits } from 'viem';
import { Trans } from '@lingui/react/macro';
import { t } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import {
  getTokenDecimals,
  isMarketMatured,
  maxPendleSupplyInput,
  maxPendleSupplyPt,
  pendlePtPrice,
  PENDLE_ROUTER_V4_ADDRESS,
  PendleConvertSide,
  useBatchPendleConvert,
  getPendleRateBreakdown,
  useIsBatchSupported,
  useNow,
  usePendleMarketsApiData,
  usePendleSyLimits,
  usePendleUserPtBalances,
  useQuotePendleConvert,
  useTokenAllowance,
  useTokenBalance,
  type PendleMarketConfig,
  type Token
} from '@/hooks';
import { getTooltipById } from '@/modules/ui/data/tooltips';
import { InfoTooltip } from '@/components/InfoTooltip';
import { PendleFlow } from '@/modules/pendle/lib/constants';
import { pendleAnalyticsData, type PendleAnalyticsSide } from '@/modules/pendle/lib/pendleAnalyticsData';
import { pendleNonPtLeg } from '@/modules/pendle/lib/pendleUsdValue';
import { usePendleTokens } from '@/modules/pendle/hooks/usePendleTokens';
import { usePendleUsdValue } from '@/modules/pendle/hooks/usePendleUsdValue';
import { familyMainnetId, formatBigInt, formatDecimalPercentage, formatNumber } from '@/utils';
import { useSettledAmount } from '@/modules/ui/hooks/useSettledAmount';
import { useModalFeeCell } from '@/modules/ui/hooks/useModalFeeCell';
import { useNetworkName } from '@/modules/ui/hooks/useNetworkName';
import { WidgetAnalyticsEventType, type WidgetAnalyticsEvent } from '@/modules/analytics/analyticsEvents';
import { useWidgetAnalytics } from '@/modules/analytics/hooks/useWidgetAnalytics';
import { withdrawalWording } from '@/components/product/withdrawalAvailability';
import { Text } from '@/modules/layout/components/Typography';
import { ModalAmountField, type PercentPreset } from '@/components/product/ModalAmountField';
import { ModalSummaryGrid } from '@/components/product/ModalSummaryGrid';
import { toGridCells } from '@/components/product/ModalGridCells';
import { TokenSelectorPill } from '@/components/product/TokenSelectorPill';
import { TransactionAmountHero } from '@/modules/ui/components/TransactionAmountHero';
import { useTransaction } from '@/modules/ui/context/TransactionContext';
import { useBatchToggle } from '@/modules/ui/hooks/useBatchToggle';
import { usePendleSlippageCell } from '../hooks/usePendleSlippageCell';
import { useRefetchOnSyLimitRevert } from '../hooks/useRefetchOnSyLimitRevert';
import { useModalEntryBody } from '@/modules/ui/hooks/useModalEntryBody';
import type { TransactionStep } from '@/modules/ui/components/TransactionModal';
import { stepFailureDetail } from '@/modules/ui/components/transactionStepsModel';
import { parseAmountInput } from '@/lib/amountInput';
import { NO_VALUE } from '@/lib/constants';
import { remainingDaysToMaturity } from '@/modules/earn/helpers/daysToMaturity';
import { pendlePrepareErrorMessage, pendleQuoteErrorMessage } from '../utils/prepareErrorMessage';
import { formatPriceImpact } from '../utils/priceImpact';
import { pendleWithdrawRateLabel } from '../utils/limitCopy';
import { formatMaturity } from '@/modules/earn/helpers/formatMaturity';
import {
  buildPendleReviewRows,
  buildPendleSupplyEntryRows,
  buildPendleWithdrawEntryRows
} from './pendleModalRows';

export type PendleModalFlow = 'supply' | 'withdraw';

/**
 * Editable body for the Pendle "Supply to {market}" / "Early withdrawal"
 * modals (Figma 2193:73513 / 2193:73598 entries, 2193:73734 / 2193:73807
 * reviews), mounted as the shared modal's background content — the Pendle
 * analogue of VaultModalForm. One body, two flows: supply (buy PT with a
 * chosen input token) and withdraw (sell PT into a chosen output token; the
 * output choice lives in the grid's Withdrawal-token cell, the amount field's
 * pill is the fixed PT input). Quote + calldata run through the untouched
 * engine (`useQuotePendleConvert` / `useBatchPendleConvert` →
 * `buildVerifiedArgs`); this is presentation + the legacy analytics event set,
 * fired here with live amounts for exact parity with the retired PendleWidget
 * orchestration.
 *
 * Grid economics are per-order, from the PT-at-maturity model (1 PT redeems 1
 * underlying — 1 USDS on pegged markets — at expiry): the supply grids pin
 * this order's maturity claim (the quoted PT out) and its earnings over cost;
 * the withdraw grids state the early sell's forfeit directly ("Lost on early
 * withdrawal" = maturity value − receive now). Cross-token legs are compared
 * through the shared USD source (usePendleUsdValue) so sUSDS/USDC in- or
 * outputs don't mis-subtract.
 */
export function PendleModalForm({
  sessionId,
  flow,
  market
}: {
  sessionId: string;
  flow: PendleModalFlow;
  market: PendleMarketConfig;
}) {
  const chainId = useChainId();
  const { i18n } = useLingui();
  const { isConnected, address } = useConnection();
  const isSupply = flow === 'supply';
  const side = isSupply ? PendleConvertSide.BUY : PendleConvertSide.WITHDRAW;
  // The minute tick re-renders a modal left open across expiry; keyed on the
  // registry expiry like PendlePositionCard, which swaps to Claim on the same tick.
  const nowMs = useNow();
  const matured = isMarketMatured(market.expiry);

  const { ptToken, supplyTokenList, withdrawTokenList } = usePendleTokens(market);
  const tokenOptions = isSupply ? supplyTokenList : withdrawTokenList;
  const [selectedToken, setSelectedToken] = useState<Token>(tokenOptions[0]);

  // Pendle markets are mainnet-only; balances follow the fork in dev mode.
  const balanceChainId = familyMainnetId(chainId);
  const selectedAddress = selectedToken.address[mainnet.id] as `0x${string}`;
  const selectedDecimals = getTokenDecimals(selectedToken, balanceChainId);
  // PT decimals match the underlying's (Pendle convention).
  const ptDecimals = market.underlyingDecimals;
  const inputDecimals = isSupply ? selectedDecimals : ptDecimals;
  const inputSymbol = isSupply ? selectedToken.symbol : ptToken.symbol;

  const [value, setValue] = useState('');
  const amount = parseAmountInput(value, inputDecimals);
  // Every keystroke that yields a valid amount would otherwise refire the
  // Pendle quote (external API), the engine's simulation, the fee estimate and
  // the pre-send batch simulation; network reads and the engine take the
  // settled value, validation (`insufficient`) stays on the raw one. Picking
  // another token keeps the typed text but can change its decimals (USDC vs
  // USDS), so the settle is keyed on the input token.
  const { debouncedAmount, debouncePending } = useSettledAmount(amount, `${inputSymbol}:${inputDecimals}`);

  const { data: walletBalance, refetch: refetchWalletBalance } = useTokenBalance({
    address,
    chainId: balanceChainId,
    token: selectedToken.address[balanceChainId]
  });
  const { data: ptBalances, mutate: mutatePtBalances } = usePendleUserPtBalances();
  const ptBalance = ptBalances?.[market.marketAddress] ?? 0n;
  const balance = isSupply ? (walletBalance?.value ?? 0n) : ptBalance;

  // What the market's SY lets through right now: a supply mints SY (supply
  // cap), an early withdrawal burns it (rate limit). Undefined on a market
  // without either, or while Pendle has them switched off.
  const { data: syLimits, mutate: mutateSyLimits } = usePendleSyLimits(market);

  const { slippage, slippageDisplay, slippageMode, slippageAction } = usePendleSlippageCell(
    isSupply ? PendleFlow.BUY : PendleFlow.WITHDRAW
  );
  const valueUsd = usePendleUsdValue();

  // Honour the user's batch toggle: bundle approve+convert into one EIP-5792
  // call only when opted in AND supported (mirrors useSavingsLaunch /
  // useVaultLaunch). useTransactionFlow additionally gates on calls.length > 1.
  const [batchEnabled] = useBatchToggle();
  const { data: batchSupported } = useIsBatchSupported();
  const shouldUseBatch = !!batchEnabled && !!batchSupported;

  // READ ONLY — labels the approve step only; the approve/convert calls live in
  // useBatchPendleConvert. Same inputs as the engine's own allowance read (input
  // token → Pendle router on the engine's chain) so TanStack dedupes the two.
  const engineChainId = familyMainnetId(chainId);
  const inputTokenAddress = isSupply ? selectedAddress : market.ptToken;
  const { data: allowance, error: allowanceError } = useTokenAllowance({
    chainId: engineChainId,
    contractAddress: inputTokenAddress,
    owner: address,
    spender: PENDLE_ROUTER_V4_ADDRESS[engineChainId]
  });
  const needsAllowance =
    debouncedAmount > 0n && (allowance !== undefined ? allowance < debouncedAmount : !!allowanceError);

  // Steps mirror the engine's call count ([approve?, convert]) so the
  // indicator advances in lockstep with the sequential flow's onMutate bumps.
  const steps = useMemo<TransactionStep[]>(() => {
    const convertStep = {
      label: isSupply ? t`Supply` : t`Withdraw`,
      tokenSymbol: inputSymbol,
      failureDetail: isSupply
        ? stepFailureDetail.supply(inputSymbol)
        : stepFailureDetail.withdraw(inputSymbol)
    };
    return needsAllowance
      ? [
          {
            label: t`Approve`,
            tokenSymbol: inputSymbol,
            failureDetail: stepFailureDetail.approve(inputSymbol)
          },
          convertStep
        ]
      : [convertStep];
  }, [isSupply, needsAllowance, inputSymbol]);

  const {
    data: liveQuote,
    isLoading: isFetchingQuote,
    error: quoteError
  } = useQuotePendleConvert({
    side,
    marketAddress: market.marketAddress,
    inputToken: isSupply ? selectedAddress : market.ptToken,
    outputToken: isSupply ? market.ptToken : selectedAddress,
    underlyingToken: market.underlyingToken,
    syAcceptedTokens: market.syAcceptedTokens,
    amountIn: debouncedAmount > 0n ? debouncedAmount : undefined,
    slippage,
    enabled: debouncedAmount > 0n && !matured
  });
  // A disabled query keeps its last data, so a modal left open across expiry
  // would otherwise keep showing that quote as a live order.
  const quote = matured ? undefined : liveQuote;

  const { data: marketsApi } = usePendleMarketsApiData();
  const stats = marketsApi?.[market.marketAddress];
  const impliedApy = stats?.impliedApy;
  const expirySec = stats?.expirySec ?? market.expiry;
  const daysToMaturity = remainingDaysToMaturity(expirySec, nowMs);

  // The supply cap bounds the PT a supply returns, not the deposit (see
  // maxPendleSupplyPt). The input figure comes from the market's PT price, so
  // Max lands under the cap before any quote; a quote that still returns more
  // PT than the room left pulls the figure down to what that quote allows.
  const supplyRoomPt = isSupply
    ? maxPendleSupplyPt(syLimits, { decimals: ptDecimals, assetDecimals: market.underlyingDecimals })
    : undefined;
  const supplyInputCap = isSupply
    ? maxPendleSupplyInput(syLimits, {
        isVaultToken: selectedAddress.toLowerCase() === market.underlyingToken.toLowerCase(),
        decimals: selectedDecimals,
        assetDecimals: market.underlyingDecimals,
        ptPrice: pendlePtPrice(impliedApy, daysToMaturity)
      })
    : undefined;
  const quotedSupplyCap =
    supplyRoomPt !== undefined && quote && quote.amountOut > supplyRoomPt
      ? // A smaller order gets a slightly better price; leave it 0.1% of room.
        (debouncedAmount * supplyRoomPt * 999n) / (quote.amountOut * 1000n)
      : undefined;
  const syLimit = isSupply
    ? quotedSupplyCap !== undefined && supplyInputCap !== undefined && quotedSupplyCap < supplyInputCap
      ? quotedSupplyCap
      : supplyInputCap
    : syLimits?.withdraw?.maxPt;

  // Never validate against the unresolved balance's 0n fallback.
  const balanceKnown = isSupply ? walletBalance !== undefined : ptBalances !== undefined;
  // The SY's limit only shows once it bites: when it sits below the balance.
  const limited = balanceKnown && syLimit !== undefined && syLimit < balance;
  const available = limited ? syLimit : balance;
  const insufficient = balanceKnown && amount > balance;
  const overLimit = limited && !insufficient && amount > available;
  const amountReady =
    isConnected && amount > 0n && balanceKnown && !insufficient && !overLimit && !debouncePending;

  // --- Analytics: the legacy PendleWidget event set, with live amounts. ---
  const onAnalyticsEvent = useWidgetAnalytics('fixed', chainId);
  const mainAction: 'supply' | 'withdraw' = isSupply ? 'supply' : 'withdraw';
  const analyticsSide: PendleAnalyticsSide = isSupply ? 'buy' : 'sell';
  const originToken = isSupply ? selectedToken : ptToken;
  const targetToken = isSupply ? ptToken : selectedToken;
  const fromDecimals = isSupply ? selectedDecimals : ptDecimals;
  const toDecimals = isSupply ? ptDecimals : selectedDecimals;

  // `amount` = USD value of the non-PT leg (input on buy, output on sell), so
  // sUSDS supplies don't mis-sum the inflow/outflow tiles. useWidgetAnalytics
  // applies the withdraw sign — pass positive magnitude.
  const leg = pendleNonPtLeg(analyticsSide, {
    originSymbol: originToken.symbol,
    targetSymbol: targetToken.symbol,
    amountInBigint: debouncedAmount,
    amountOutBigint: quote?.amountOut ?? 0n,
    fromDecimals,
    toDecimals
  });
  const formattedAmount = valueUsd(leg.symbol, leg.amount);

  const buildData = () =>
    pendleAnalyticsData({
      market,
      side: analyticsSide,
      originToken,
      targetToken,
      amountFromBigint: debouncedAmount,
      amountToBigint: quote?.amountOut ?? 0n,
      fromDecimals,
      toDecimals,
      slippage,
      quote,
      isBatchTx: shouldUseBatch
    });

  // Analytics must never break functionality.
  const fireAnalytics = (event: WidgetAnalyticsEvent) => {
    try {
      onAnalyticsEvent(event);
    } catch {
      // swallow
    }
  };

  // Review-viewed parity: fired once when the modal body mounts, matching the
  // shipped two-screen behavior (the legacy widget fired it entering review).
  // An effect event, so the mount effect reads the latest callback and action
  // without depending on them.
  const fireReviewViewed = useEffectEvent(() => {
    fireAnalytics({
      event: WidgetAnalyticsEventType.REVIEW_VIEWED,
      action: mainAction,
      flow: mainAction
    });
  });
  const reviewFiredRef = useRef(false);
  useEffect(() => {
    if (reviewFiredRef.current) return;
    reviewFiredRef.current = true;
    fireReviewViewed();
  }, []);

  const { txCallbacks } = useTransaction();

  const writeHook = useBatchPendleConvert({
    side,
    marketAddress: market.marketAddress,
    inputToken: isSupply ? selectedAddress : market.ptToken,
    outputToken: isSupply ? market.ptToken : selectedAddress,
    underlyingToken: market.underlyingToken,
    syAcceptedTokens: market.syAcceptedTokens,
    amountIn: debouncedAmount > 0n ? debouncedAmount : undefined,
    quote,
    slippage,
    enabled: amountReady && !!quote,
    shouldUseBatch,
    // This modal self-reports (it registers no `analytics` block with the
    // transaction context), so the approve leg is discriminated here.
    onMutate: variables => {
      txCallbacks.onMutate(variables);
      fireAnalytics({
        event: WidgetAnalyticsEventType.TRANSACTION_STARTED,
        action: variables?.functionName === 'approve' ? 'approve' : mainAction,
        flow: mainAction,
        amount: formattedAmount,
        data: buildData()
      });
    },
    onStart: hash => txCallbacks.onStart(hash),
    onSuccess: (hash, blockNumber) => {
      mutatePtBalances();
      refetchWalletBalance();
      mutateSyLimits();
      txCallbacks.onSuccess(hash, blockNumber);
      fireAnalytics({
        event: WidgetAnalyticsEventType.TRANSACTION_COMPLETED,
        action: mainAction,
        flow: mainAction,
        txHash: hash,
        amount: formattedAmount,
        data: buildData()
      });
    },
    onError: (err, hash) => {
      txCallbacks.onError(err, hash);
      fireAnalytics({
        event: WidgetAnalyticsEventType.TRANSACTION_ERROR,
        action: mainAction,
        flow: mainAction,
        txHash: hash,
        error: err,
        amount: formattedAmount,
        data: buildData()
      });
    }
  });

  // Quote failures win over write-layer prepare failures — an outage or
  // no-route means there's nothing to prepare — but only once no usable quote
  // remains: a failed background poll while the previous quote is still within
  // TTL must not paint an outage banner over an enabled Confirm. The buy/sell
  // slippage control lives on the review screen (no header gear), hence the
  // location-specific hint.
  const quoteErrorMessage = useMemo(
    () => (quote ? undefined : pendleQuoteErrorMessage(quoteError?.message)),
    [quote, quoteError]
  );
  useRefetchOnSyLimitRevert(writeHook.error, mutateSyLimits);

  const prepareErrorMessage = useMemo(
    () =>
      !writeHook.prepared
        ? pendlePrepareErrorMessage(
            writeHook.error,
            t`Current market price exceeds your slippage tolerance. Adjust slippage on the review screen, or wait for the quote to refresh.`
          )
        : undefined,
    [writeHook.prepared, writeHook.error]
  );
  const errorMessage = matured
    ? isSupply
      ? t`This market has matured and no longer accepts deposits. If you hold a position, close this window to claim it.`
      : t`This market has matured, so early withdrawal is closed. Close this window and claim your position instead.`
    : // Over the SY's limit the field says why; a quote Pendle refuses for the
      // same reason would only add an outage banner on top.
      overLimit
      ? undefined
      : (quoteErrorMessage ?? prepareErrorMessage);

  // Simulate on the engine chain — the calls are built for it (mainnet, or the
  // fork in dev), not necessarily the connected chain.
  const feeCell = useModalFeeCell({
    calls: writeHook.calls ?? [],
    chainId: engineChainId,
    shouldUseBatch: !!writeHook.isBatch,
    enabled: amountReady
  });

  const confirmDisabled = matured || !amountReady || !writeHook.prepared || isFetchingQuote;

  // --- Grid economics (see the component doc for the per-order model). ---
  const claimDate = formatMaturity(expirySec);

  // Pegged markets (1 PT → 1 USDS at expiry) display position values as USDS.
  const displaySymbol = market.usdsEquivalence === 'pegged' ? 'USDS' : market.underlyingSymbol;
  const ptSymbol = ptToken.symbol;

  const fmt = (n: number) => formatNumber(n, { maxDecimals: 2 });
  const inFloat = parseFloat(formatUnits(debouncedAmount, inputDecimals));
  const outDecimals = isSupply ? ptDecimals : selectedDecimals;
  const outFloat = quote ? parseFloat(formatUnits(quote.amountOut, outDecimals)) : undefined;

  // Rate this order locks: the quote's effective APY once sized, the market
  // implied rate before an amount is entered.
  const rate = quote
    ? formatDecimalPercentage(quote.effectiveApy)
    : impliedApy !== undefined
      ? formatDecimalPercentage(impliedApy)
      : NO_VALUE;

  // While a boost campaign runs, the supply grids show the net rate in place
  // of the fixed one (APP-717), built on the same rate this order locks.
  const orderApy = quote ? quote.effectiveApy : impliedApy;
  // Memoized: the review grid below is memoized on this value.
  const rateBreakdown = useMemo(
    () => (isSupply ? getPendleRateBreakdown(market, stats?.boost, orderApy, nowMs) : undefined),
    [isSupply, market, stats?.boost, orderApy, nowMs]
  );

  // Supply: this order's value at maturity is the quoted PT out; earnings are
  // that maturity value less today's cost, both legs through the USD source.
  const claimAtMaturity = isSupply && outFloat !== undefined ? fmt(outFloat) : NO_VALUE;
  const supplyMaturityUsd =
    isSupply && outFloat !== undefined ? valueUsd(displaySymbol, outFloat) : undefined;
  const supplyCostUsd = isSupply && quote ? valueUsd(selectedToken.symbol, inFloat) : undefined;
  const estEarnings =
    supplyMaturityUsd !== undefined && supplyCostUsd !== undefined
      ? fmt(supplyMaturityUsd - supplyCostUsd)
      : NO_VALUE;

  // Withdraw: what the early sell returns now, and what it forfeits vs holding
  // to maturity (the sold PT's maturity value less the receive-now leg).
  const receiveAmount = !isSupply && outFloat !== undefined ? fmt(outFloat) : NO_VALUE;
  const withdrawMaturityUsd = !isSupply && quote ? valueUsd(displaySymbol, inFloat) : undefined;
  const withdrawReceiveUsd =
    !isSupply && outFloat !== undefined ? valueUsd(selectedToken.symbol, outFloat) : undefined;
  // The cell states a forfeit: a favorable quote clamps to 0 and drops the
  // red trend — fmt's small-number branch would render a tiny gain as "<0.01".
  const lostValue =
    withdrawMaturityUsd !== undefined && withdrawReceiveUsd !== undefined
      ? withdrawMaturityUsd - withdrawReceiveUsd
      : undefined;
  const lost = lostValue !== undefined ? fmt(Math.max(0, lostValue)) : NO_VALUE;
  const lostTrend = lostValue !== undefined && lostValue >= 0.005;

  // The minimum the quote guarantees (PT on supply, output token on
  // withdraw) — floored, so the display never overstates it.
  const minReceived = quote
    ? formatNumber(parseFloat(formatUnits(quote.apiMinOut, outDecimals)), {
        maxDecimals: 2,
        roundingMode: 'floor'
      })
    : NO_VALUE;

  // The Network cells describe where the trade executes — the engine chain,
  // which the connected chain only matches while Pendle stays mainnet-gated.
  const networkName = useNetworkName(engineChainId);

  const lostTooltip = getTooltipById('early-withdrawal-loss');
  // Both estimate cells caveat the quote (the comps draw an info mark on the
  // withdraw cell, 2413:66997).
  const receiveInfo = (
    <InfoTooltip title={t`You'll receive`} content={t`Estimated at the current Pendle market price.`} />
  );
  const claimInfo = (
    <InfoTooltip
      title={t`Claim at maturity`}
      content={t`Based on the ${ptSymbol} you're expected to receive at the current market price; at maturity you can claim 1 ${displaySymbol} for each ${ptSymbol}.`}
    />
  );
  const entryRows = isSupply
    ? buildPendleSupplyEntryRows({
        rate,
        rateBreakdown,
        claimDate,
        displaySymbol,
        claimAtMaturity,
        claimInfo,
        estEarnings,
        daysToMaturity,
        network: networkName,
        networkChainId: engineChainId,
        networkFee: feeCell.fee?.formatted ?? NO_VALUE
      })
    : buildPendleWithdrawEntryRows({
        tokenSelector: (
          <TokenSelectorPill
            tokens={tokenOptions}
            selected={selectedToken}
            onSelect={setSelectedToken}
            testId="pendle-modal-token-select"
          />
        ),
        receiveAmount,
        receiveSymbol: selectedToken.symbol,
        receiveInfo,
        lost,
        lostTrend,
        displaySymbol,
        lostInfo: lostTooltip ? (
          <InfoTooltip title={lostTooltip.title} content={lostTooltip.tooltip} />
        ) : undefined,
        network: networkName,
        networkChainId: engineChainId,
        networkFee: feeCell.fee?.formatted ?? NO_VALUE
      });

  const setMaxAmount = () => setValue(formatUnits(available, inputDecimals));
  const setPercentAmount = (pct: PercentPreset) => {
    if (pct >= 100) {
      setMaxAmount();
      return;
    }
    setValue(formatUnits((available * BigInt(pct)) / 100n, inputDecimals));
  };

  const amountDisplay = fmt(parseFloat(formatUnits(debouncedAmount, inputDecimals)));

  // Amount hero shared by the review + wallet/status screens (Figma 859:41271 /
  // 859:41686), mirroring the savings/vault treatment.
  const heroLabel = isSupply ? t`Supply amount` : t`Withdrawal amount`;
  const transactionScreenContent = useMemo(
    () => (
      <TransactionAmountHero
        label={heroLabel}
        amount={amountDisplay}
        symbol={inputSymbol}
        dataTestId="pendle-amount-summary"
      />
    ),
    [heroLabel, amountDisplay, inputSymbol]
  );

  // Review breakdown (Figma 2193:73734 supply / 2193:73807 withdrawal): the
  // amount hero over the review grid. The withdraw review leads with what the
  // sell returns ("You'll receive now", the comp's hero) rather than the PT
  // input, which moves into the grid's Withdrawal-amount cell. Scalar deps
  // keep the memo stable across unrelated renders (matches the savings/vault
  // forms).
  // Sign-flipped like the legacy modal and the redeem sheet, so positive reads
  // as a cost to the user (PR #1781 review) — see formatPriceImpact.
  const priceImpactDisplay = formatPriceImpact(quote?.priceImpact) ?? NO_VALUE;
  const selectedSymbol = selectedToken.symbol;

  // Amount-aware titles for the success/minimized toast (the savings pattern —
  // without them the toast falls back to the launch's success SUBTITLE, a
  // sentence with no amount). Names the INPUT leg, which is exact; the quoted
  // output is an estimate the fill can drift from, so the toast doesn't assert it.
  const toast = useMemo(() => {
    const label = `${formatNumber(inFloat, { maxDecimals: 2 })} ${inputSymbol}`;
    return isSupply
      ? { loading: t`Supplying ${label}`, success: t`${label} supplied!`, error: t`Supply failed` }
      : { loading: t`Withdrawing ${label}`, success: t`${label} withdrawn!`, error: t`Withdrawal failed` };
  }, [inFloat, inputSymbol, isSupply]);
  // Resolved outside the memo so it keys on the string, not the i18n object.
  const withdrawalLabel = i18n._(withdrawalWording('fixed', flow));
  const transactionContent = useMemo(
    () => (
      <div className="flex flex-col gap-8 sm:gap-12" data-testid={`pendle-modal-${flow}-review`}>
        {isSupply ? (
          transactionScreenContent
        ) : (
          <TransactionAmountHero
            label={t`You'll receive now`}
            amount={receiveAmount}
            symbol={selectedSymbol}
            dataTestId="pendle-receive-summary"
          />
        )}
        <ModalSummaryGrid
          rows={toGridCells(
            buildPendleReviewRows(flow, {
              displaySymbol,
              claimAtMaturity,
              claimDate,
              estEarnings,
              daysToMaturity,
              rate,
              rateBreakdown,
              withdrawalAmount: amountDisplay,
              ptSymbol,
              receiveSymbol: selectedSymbol,
              minReceived,
              // Figma 859:41308: "Pendle sUSDS (PT-sUSDS)" — the PT naming
              // convention, not the market's marketing name ("Fixed Yield").
              product: `Pendle ${market.underlyingSymbol} (PT-${market.underlyingSymbol})`,
              productSymbol: market.underlyingSymbol,
              withdrawal: withdrawalLabel,
              slippage: slippageDisplay,
              slippageMode,
              priceImpact: priceImpactDisplay,
              slippageAction,
              network: networkName,
              networkChainId: engineChainId,
              networkFee: feeCell.fee?.formatted ?? NO_VALUE
            }),
            'pendle-modal-row',
            feeCell
          )}
          dividerClassName="h-6"
        />
      </div>
    ),
    [
      flow,
      isSupply,
      rateBreakdown,
      transactionScreenContent,
      displaySymbol,
      claimAtMaturity,
      claimDate,
      estEarnings,
      daysToMaturity,
      rate,
      amountDisplay,
      ptSymbol,
      receiveAmount,
      selectedSymbol,
      minReceived,
      market.underlyingSymbol,
      slippageDisplay,
      slippageMode,
      slippageAction,
      priceImpactDisplay,
      networkName,
      engineChainId,
      feeCell,
      withdrawalLabel
    ]
  );

  const renderInSlot = useModalEntryBody({
    sessionId,
    execute: writeHook.execute,
    nextCalls: writeHook.nextCalls ?? writeHook.calls ?? [],
    confirmDisabled,
    errorMessage,
    transactionContent,
    transactionScreenContent,
    steps,
    toast,
    // USD value of the non-PT leg (same number the analytics use). Zero
    // amount is $0 even when prices haven't loaded — an empty input owes no
    // check; `undefined` (unpriceable non-zero amount) is treated as
    // above-threshold (enhanced screening, APP-517).
    usdValue: leg.amount === 0 ? 0 : formattedAmount
  });

  // Floored: a rounded-up limit would name a maximum that itself fails the gate.
  const limitDisplay = formatBigInt(available, {
    unit: inputDecimals,
    maxDecimals: 2,
    roundingMode: 'floor'
  });
  // A supply keeps showing the wallet balance (the cap only stops Max short);
  // a limited withdrawal shows what can leave now, as the vault form does.
  const balanceDisplay =
    !isSupply && limited ? limitDisplay : formatBigInt(balance, { unit: inputDecimals, maxDecimals: 2 });
  const limitReached = limited && available === 0n;

  // The limit itself, for the line under the field: the configured withdrawal
  // rate, or the supply cap, in the asset the position is displayed in.
  const withdrawRate = syLimits?.withdraw
    ? pendleWithdrawRateLabel(syLimits.withdraw, market.underlyingDecimals, displaySymbol)
    : undefined;
  const supplyCap = syLimits?.maxSupply
    ? formatBigInt(syLimits.maxSupply.capAssets, { unit: market.underlyingDecimals, maxDecimals: 2 })
    : undefined;

  // One line under the field while the SY's limit holds the amount below the
  // balance. Error red only when nothing can go through at all.
  const limitNotice = !limited
    ? undefined
    : isSupply
      ? limitReached
        ? {
            tone: 'text-error',
            text: (
              <Trans>
                This market has reached Pendle&apos;s cap of {supplyCap} {displaySymbol}.
              </Trans>
            )
          }
        : {
            tone: 'text-text',
            text: (
              <Trans>
                Pendle caps this market at {supplyCap} {displaySymbol}.
              </Trans>
            )
          }
      : limitReached
        ? {
            tone: 'text-error',
            text: (
              <Trans>Pendle&apos;s withdrawal limit of {withdrawRate} is used up. Try again shortly.</Trans>
            )
          }
        : {
            tone: 'text-text',
            text: <Trans>Pendle limits withdrawals from this market to {withdrawRate}.</Trans>
          };

  const body = (
    <div className="flex flex-col gap-8 sm:gap-12" data-testid={`pendle-modal-${flow}-form`}>
      <div className="flex flex-col gap-2">
        <ModalAmountField
          label={isSupply ? <Trans>Amount</Trans> : <Trans>{ptSymbol} amount</Trans>}
          tokenSymbol={inputSymbol}
          value={value}
          decimals={inputDecimals}
          onInput={setValue}
          disabled={!isConnected}
          balance={
            <>
              {!isSupply && limited ? <Trans>Available</Trans> : <Trans>Balance</Trans>}:{' '}
              {isConnected && balanceKnown ? balanceDisplay : NO_VALUE}
            </>
          }
          onPercent={setPercentAmount}
          selector={
            isSupply ? (
              <TokenSelectorPill
                tokens={tokenOptions}
                selected={selectedToken}
                onSelect={setSelectedToken}
                testId="pendle-modal-token-select"
              />
            ) : (
              // The withdraw input is the PT itself (Figma 2193:73598 draws a
              // static PT-sUSDS chip); the output choice lives in the grid's
              // Withdrawal-token cell.
              <TokenSelectorPill tokens={[ptToken]} selected={ptToken} testId="pendle-modal-pt-token" />
            )
          }
          error={
            insufficient ? (
              <Text className="text-statusError text-sm" data-testid="pendle-modal-insufficient">
                <Trans>Insufficient funds</Trans>
              </Text>
            ) : overLimit && !limitReached ? (
              // At zero the notice alone carries the message.
              <Text className="text-statusError text-sm" data-testid="pendle-modal-over-limit">
                {isSupply ? (
                  <Trans>
                    Maximum available is {limitDisplay} {inputSymbol}.
                  </Trans>
                ) : (
                  <Trans>
                    Maximum available now is {limitDisplay} {inputSymbol}.
                  </Trans>
                )}
              </Text>
            ) : undefined
          }
          inputAriaLabel={isSupply ? t`Supply amount` : t`Withdraw amount`}
          inputTestId="pendle-modal-amount-input"
          maxTestId="pendle-modal-max"
        />
        {limitNotice && (
          <Text variant="small" className={limitNotice.tone} data-testid="pendle-modal-limit-notice">
            {limitNotice.text}
          </Text>
        )}
      </div>

      <ModalSummaryGrid rows={toGridCells(entryRows, 'pendle-modal-row', feeCell)} dividerClassName="h-8" />
    </div>
  );

  return renderInSlot(body);
}
