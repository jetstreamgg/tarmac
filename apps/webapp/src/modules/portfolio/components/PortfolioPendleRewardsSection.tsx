import { useMemo, useRef } from 'react';
import { Trans } from '@lingui/react/macro';
import { usePendleClaimableRewards, usePrices } from '@/hooks';
import { formatNumber } from '@/utils';
import {
  pendleAdapter,
  useClaimRewardsModal,
  useMarkPendleRewardsClaimed,
  usePendleClaimStatus,
  type ClaimableReward,
  type ClaimScope
} from '@/modules/claim';
import { rewardTokenName } from '@/modules/claim/tokenNames';
import { ClaimOnPendleButton } from '@/modules/pendle/components/ClaimOnPendleButton';
import { PortfolioRewardsSection } from './PortfolioRewardsSection';
import type { RewardsClaimTableRow } from './RewardsClaimTable';

// Module-level: the adapter memoizes its read on the scope's identity.
const PENDLE_SCOPE: ClaimScope = { kind: 'pendle' };

/**
 * The Portfolio's "Pendle Rewards" section (APP-717): the Fixed Yield boost
 * rewards the wallet can claim, one row per reward token.
 *
 * It reads the wallet, not a position, so a wallet that sold its PT still
 * finds what it has left to claim here, as the Merkl section does for a vault
 * it has left.
 *
 * The rewards are claimed in the app, through the shared claim modal, like the
 * Merkl ones: a row's Claim takes that token, "Claim all" every token in one
 * transaction. When the claim cannot be prepared (see `usePendleRewardClaims`)
 * the section falls back to what Pendle lists for the app's markets, with a
 * link to Pendle's dashboard as the row action.
 *
 * Hidden until the reads resolve and whenever there is nothing to claim: most
 * wallets have no Pendle rewards, so a loading skeleton would only flash.
 */
export function PortfolioPendleRewardsSection() {
  const status = usePendleClaimStatus();
  const { rewards } = pendleAdapter.useClaimable(PENDLE_SCOPE);
  // What the open claim covers (one row or all of them), for when it succeeds.
  const claiming = useRef<ClaimableReward[]>([]);
  const markClaimed = useMarkPendleRewardsClaimed();
  const { openClaim } = useClaimRewardsModal({ onSuccess: () => markClaimed(claiming.current) });
  const claim = (covered: ClaimableReward[], scope: ClaimScope) => {
    claiming.current = covered;
    openClaim(scope);
  };
  const listedRewards = useListedRewards();

  const title = <Trans>Pendle Rewards</Trans>;
  const testId = 'portfolio-pendle-rewards';

  if (status === 'ready') {
    return (
      <PortfolioRewardsSection
        title={title}
        rewards={rewards}
        isLoading={false}
        onClaim={(reward: ClaimableReward) =>
          claim([reward], { kind: 'pendle-token', tokenAddress: reward.tokenAddress! })
        }
        onClaimAll={() => claim(rewards, PENDLE_SCOPE)}
        testId={testId}
      />
    );
  }
  if (status === 'unavailable') {
    return (
      <PortfolioRewardsSection
        title={title}
        rewards={listedRewards}
        isLoading={false}
        renderCta={(_, variant) => (
          <ClaimOnPendleButton
            variant={variant}
            size="m"
            className="w-full"
            testId="portfolio-pendle-rewards-claim-link"
          />
        )}
        testId={testId}
      />
    );
  }
  return null;
}

/**
 * What Pendle's rewards list shows as claimable for the app's markets, added
 * up per token: the fallback rows when the claim cannot be prepared here.
 */
function useListedRewards(): RewardsClaimTableRow[] {
  const { data: rewardsByMarket } = usePendleClaimableRewards();
  // The app's price feed, as the other reward sections use. A token it does
  // not cover shows its amount without a dollar line.
  const { data: prices } = usePrices();

  return useMemo(() => {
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
}
