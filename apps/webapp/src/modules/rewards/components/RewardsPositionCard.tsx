import { useCallback } from 'react';
import { useConnection } from 'wagmi';
import { formatUnits } from 'viem';
import { TrendingUp } from 'lucide-react';
import { Trans } from '@lingui/react/macro';
import {
  ZERO_ADDRESS,
  getTokenDecimals,
  isDeprecatedRewardContract,
  useRewardsRewardsBalance,
  useRewardsSuppliedBalance,
  useUserRewardsBalance,
  type RewardContract
} from '@/hooks';
import { formatNumber, projectAnnualEarnings } from '@/utils';
import { Button } from '@/components/ui/button';
import { PositionHero } from '@/components/product/PositionHero';
import { PositionCardError, PositionCardSkeleton } from '@/components/product/PositionCardSkeleton';
import {
  ProductActions,
  ProductFigure,
  ProductPositionCard,
  ProductStat,
  ProductStatPair
} from '@/components/product/ProductCard';
import { TokenIcon } from '@/modules/ui/components/TokenIcon';
import { AccruedToDateStat } from '@/components/product/AccruedToDateStat';
import { earningsForPosition } from '@/modules/portfolio/earnings/earningsForPosition';
import { useWalletEarnings } from '@/modules/portfolio/hooks/useWalletEarnings';
import { useClaimRewardsModal } from '@/modules/claim';
import { useRewardsModal, type RewardsModalArgs } from '../hooks/useRewardsModal';
import { rewardContractDisplayName } from '../helpers/rewardContractDisplayName';
import { RewardsSupplyCard } from './RewardsSupplyCard';
import { NO_VALUE } from '@/lib/constants';
import { WithdrawOnlyNote } from '@/modules/geo-config/components/ProductRestriction';
import { useGeoConfig } from '@/modules/geo-config/hooks/useGeoConfig';
import { isSupplyCardViewOnly, type ProductAccess } from '@/modules/geo-config/hooks/useProductAccess';

/**
 * Position-aware action card for the rewards product page (ProductDetailTemplate
 * `position` slot). The staked balance picks the card:
 *  - no position (incl. disconnected) → the no-position "Supply" entry card.
 *    A full withdrawal calls `withdraw()`, not `exit()`, so it leaves the
 *    accrued rewards behind: with `earned > 0` that card also carries the
 *    unclaimed amount and a Claim button (APP-689).
 *  - has position → the "My position" summary below, with Supply / Claim rewards
 *    / Withdraw buttons that each open their shared modal. Claim goes through
 *    the D5 claim panel scoped to this contract (`{kind: 'reward-contract'}`).
 *
 * Farm flavours: Chronicle rewards off-chain points (BA Labs), so its accrual
 * row shows points and no Claim ever surfaces (on-chain `earned()` stays 0).
 * The deprecated SKY farm hides Supply — withdraw/claim only, with a notice.
 * All amount entry happens in the modals; neither card renders an inline input.
 */
export function RewardsPositionCard({
  contract,
  isPointsFarm,
  rate,
  access
}: {
  contract: RewardContract;
  /** Farms rewarding off-chain points (Chronicle). */
  isPointsFarm: boolean;
  /** Reward rate as a decimal fraction; undefined/0 renders "–". */
  rate?: number;
  /**
   * What the user's region allows: a restricted one drops Supply from both
   * cards, and holds the slot until the state is known.
   */
  access: ProductAccess;
}) {
  const { address, isConnected } = useConnection();
  const { isLoading: isRegionLoading } = useGeoConfig();
  const contractAddress = contract.contractAddress as `0x${string}`;
  const chainId = contract.chainId;
  const decimals = getTokenDecimals(contract.supplyToken, chainId);
  const isDeprecated = isDeprecatedRewardContract(contractAddress, chainId);

  const {
    data: suppliedBalance,
    error: suppliedError,
    mutate: mutateSupplied
  } = useRewardsSuppliedBalance({
    contractAddress,
    address,
    chainId
  });
  // On-chain accrued rewards (earned) — drives the Claim gate. Zero forever on
  // points farms, so the Claim button never shows there.
  const {
    data: rewardsBalance,
    error: rewardsError,
    mutate: mutateRewards
  } = useRewardsRewardsBalance({
    contractAddress,
    address,
    chainId
  });
  // Off-chain points accrual (Chronicle) — display only, nothing to claim.
  const { data: pointsData } = useUserRewardsBalance({
    address: address || ZERO_ADDRESS,
    contractAddress
  });

  // Refresh the position + accrued rewards after a supply/withdraw/claim. A
  // no-position supply also flips this card to "My position" once the staked
  // balance refetches above zero.
  const refresh = useCallback(() => {
    mutateSupplied();
    mutateRewards();
  }, [mutateSupplied, mutateRewards]);

  const { openSupply, openWithdraw } = useRewardsModal({ onSuccess: refresh });
  const { openClaim } = useClaimRewardsModal({ onSuccess: refresh });

  // "Accrued to date" is the same per-row slice the Portfolio renders for this
  // farm's row (APP-589); points and deprecated farms have no source → dash.
  const walletEarnings = useWalletEarnings();
  const accrued = earningsForPosition(walletEarnings, `rewards-${contract.rewardToken.symbol.toLowerCase()}`);

  // Per-farm inputs for the supply/withdraw modal (passed at open time).
  const modalArgs: RewardsModalArgs = {
    contractAddress,
    supplyToken: contract.supplyToken,
    displayName: rewardContractDisplayName(contract),
    productName: contract.name,
    rewardTokenSymbol: isPointsFarm ? undefined : contract.rewardToken.symbol,
    rate
  };

  // A failed read is not an empty position, and must not pulse forever either.
  if (isConnected && suppliedBalance === undefined && suppliedError) {
    return <PositionCardError onRetry={refresh} testId="rewards-position-card-error" />;
  }
  // Nor is a failed rewards read "nothing to claim": in a restricted region the
  // page can't tell view only from withdraw only without it, and stays `loading`.
  if (
    isConnected &&
    !isRegionLoading &&
    access === 'loading' &&
    suppliedBalance !== undefined &&
    rewardsBalance === undefined &&
    rewardsError
  ) {
    return <PositionCardError onRetry={refresh} testId="rewards-position-card-error" />;
  }

  // Hold the card slot until the position read resolves — deciding on the 0n
  // fallback flashes the supply pitch at users who hold a position.
  if (access === 'loading' || (isConnected && suppliedBalance === undefined)) {
    return <PositionCardSkeleton testId="rewards-position-card-skeleton" />;
  }

  const rewardSymbol = contract.rewardToken.symbol;
  const accruedRewards =
    rewardsBalance !== undefined
      ? formatNumber(
          parseFloat(formatUnits(rewardsBalance, getTokenDecimals(contract.rewardToken, chainId))),
          {
            maxDecimals: 2
          }
        )
      : NO_VALUE;
  const hasClaimable = (rewardsBalance ?? 0n) > 0n;
  const onClaim = () => openClaim({ kind: 'reward-contract', address: contractAddress });

  const staked = suppliedBalance ?? 0n;
  const hasPosition = staked > 0n;
  const withdrawOnly = access === 'withdraw-only';
  // With nothing staked, "withdraw only" means rewards left to claim: the card
  // still has no Supply to offer.
  const viewOnly = isSupplyCardViewOnly(access) || (withdrawOnly && !hasPosition);
  if (!hasPosition) {
    return (
      <RewardsSupplyCard
        contract={contract}
        isPointsFarm={isPointsFarm}
        rate={rate}
        // Deprecated farms are withdraw/claim-only; no supply entry point.
        onSupply={isDeprecated ? undefined : () => openSupply(modalArgs)}
        // Rewards a full withdrawal left behind stay claimable from here.
        unclaimed={hasClaimable ? { amount: accruedRewards, onClaim } : undefined}
        // With no Supply the card would otherwise read as a pitch with no way to act on it.
        // It points at the other farms, which a restricted region can't supply to either.
        showDeprecatedNotice={isDeprecated && !viewOnly}
        viewOnly={viewOnly}
      />
    );
  }

  // Position value in supply-token units (USDS is $1-pegged, so it doubles as
  // the USD value used for the projection).
  const positionValue = parseFloat(formatUnits(staked, decimals));
  const projectedEarnings = projectAnnualEarnings(positionValue, rate);

  const accruedPoints = pointsData?.rewardBalance
    ? formatNumber(parseFloat(pointsData.rewardBalance), { maxDecimals: 2, compact: true })
    : NO_VALUE;

  const supplyIcon = (
    <TokenIcon
      token={{ symbol: contract.supplyToken.symbol }}
      width={12}
      showChainIcon={false}
      className="h-3 w-3 shrink-0"
    />
  );
  const rewardIcon = (
    <TokenIcon
      token={{ symbol: rewardSymbol }}
      width={12}
      showChainIcon={false}
      className="h-3 w-3 shrink-0"
    />
  );

  return (
    <ProductPositionCard
      data-testid="rewards-position-card"
      hero={
        <PositionHero
          pillSymbol={rewardSymbol}
          balanceSymbol={contract.supplyToken.symbol}
          amount={positionValue}
        />
      }
      // No comp of its own (APP-432 item 16) — the grid follows the Morpho
      // vault card, whose claimable-rewards row this farm shares.
      stats={
        <>
          <ProductStatPair grow>
            <ProductStat label={<Trans>Supply</Trans>}>
              {supplyIcon}
              {formatNumber(positionValue, { maxDecimals: 2 })}
            </ProductStat>
            <ProductStat label={<Trans>Est. 1Y yield (at current rate)</Trans>}>
              {rate !== undefined && rate > 0 ? (
                <>
                  <TrendingUp className="text-bullish h-3 w-3 shrink-0" />
                  {formatNumber(projectedEarnings, { maxDecimals: 2 })}
                  {supplyIcon}
                </>
              ) : (
                <span className="text-fgSecondary">{NO_VALUE}</span>
              )}
            </ProductStat>
          </ProductStatPair>
          <ProductStatPair grow>
            <AccruedToDateStat accrued={accrued} testId="rewards-accrued-to-date" />
            {isPointsFarm ? (
              <ProductStat label={<Trans>Points accrued</Trans>}>
                <ProductFigure value={accruedPoints}>
                  {accruedPoints}
                  {rewardIcon}
                </ProductFigure>
              </ProductStat>
            ) : (
              <ProductStat label={<Trans>Claimable rewards</Trans>}>
                <ProductFigure value={accruedRewards}>
                  {accruedRewards}
                  {rewardIcon}
                </ProductFigure>
              </ProductStat>
            )}
          </ProductStatPair>
        </>
      }
      actions={
        /* Supply / Claim rewards / Withdraw — each opens its shared modal. */
        <div className="flex flex-col gap-3">
          {isDeprecated && !withdrawOnly && (
            <p className="text-fgSecondary text-xs leading-[18px]" data-testid="rewards-position-deprecated">
              <Trans>SKY Rewards have been disabled and other reward options are available.</Trans>
            </p>
          )}
          {!isDeprecated && !withdrawOnly && (
            <ProductActions>
              <Button
                variant="primary"
                size="l"
                onClick={() => openSupply(modalArgs)}
                disabled={!isConnected}
                data-testid="rewards-position-supply"
              >
                <Trans>Supply</Trans>
              </Button>
            </ProductActions>
          )}
          <ProductActions>
            {hasClaimable && (
              <Button variant="secondary" size="l" onClick={onClaim} data-testid="rewards-position-claim">
                <Trans>Claim rewards</Trans>
              </Button>
            )}
            <Button
              variant={withdrawOnly ? 'primary' : 'secondary'}
              size="l"
              onClick={() => openWithdraw(modalArgs)}
              disabled={!isConnected}
              data-testid="rewards-position-withdraw"
            >
              <Trans>Withdraw</Trans>
            </Button>
          </ProductActions>
        </div>
      }
      note={withdrawOnly && <WithdrawOnlyNote />}
    />
  );
}
