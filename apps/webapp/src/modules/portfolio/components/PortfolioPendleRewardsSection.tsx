import { useMemo } from 'react';
import { Trans } from '@lingui/react/macro';
import { usePendleClaimableRewards, usePrices } from '@/hooks';
import { formatNumber } from '@/utils';
import { rewardTokenName } from '@/modules/claim/tokenNames';
import { ClaimOnPendleButton } from '@/modules/pendle/components/ClaimOnPendleButton';
import { PortfolioRewardsSection } from './PortfolioRewardsSection';
import type { RewardsClaimTableRow } from './RewardsClaimTable';

/**
 * The Portfolio's "Pendle Rewards" section (APP-717): the boost rewards Pendle
 * has paid out to the wallet for the Fixed Yield markets the app lists, one
 * row per reward token, added up across markets.
 *
 * It reads the wallet, not a position, so a wallet that sold its PT still
 * finds what it has left to claim here, as the Merkl section does for a vault
 * it has left. The rewards are claimed on Pendle's dashboard, so the row
 * action is a link out and there is no "Claim all".
 *
 * Hidden until the read resolves and whenever there is nothing to claim: most
 * wallets have no Pendle rewards, so a loading skeleton would only flash.
 */
export function PortfolioPendleRewardsSection() {
  const { data: rewardsByMarket } = usePendleClaimableRewards();
  // The app's price feed, as the other reward sections use. A token it does
  // not cover shows its amount without a dollar line.
  const { data: prices } = usePrices();

  const rewards = useMemo(() => {
    const totals = new Map<string, number>();
    for (const marketRewards of Object.values(rewardsByMarket ?? {})) {
      for (const reward of marketRewards) {
        totals.set(reward.tokenSymbol, (totals.get(reward.tokenSymbol) ?? 0) + reward.amount);
      }
    }
    return (
      Array.from(totals)
        // Largest first, whatever order the markets are listed in.
        .sort(([symbolA, a], [symbolB, b]) => b - a || symbolA.localeCompare(symbolB))
        .map(([tokenSymbol, amount]): RewardsClaimTableRow => {
          const price = parseFloat(prices?.[tokenSymbol]?.price ?? '');
          return {
            id: tokenSymbol,
            tokenSymbol,
            tokenName: rewardTokenName(tokenSymbol),
            formattedAmount: formatNumber(amount, { maxDecimals: 2 }),
            amountUsd: Number.isFinite(price) ? amount * price : undefined
          };
        })
    );
  }, [rewardsByMarket, prices]);

  return (
    <PortfolioRewardsSection
      title={<Trans>Pendle Rewards</Trans>}
      rewards={rewards}
      isLoading={false}
      renderCta={(_, variant) => (
        <ClaimOnPendleButton
          variant={variant}
          size="m"
          className="w-full"
          testId="portfolio-pendle-rewards-claim"
        />
      )}
      testId="portfolio-pendle-rewards"
    />
  );
}
