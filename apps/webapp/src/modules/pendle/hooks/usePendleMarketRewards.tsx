import { useMemo, type ReactNode } from 'react';
import { Trans } from '@lingui/react/macro';
import { usePendleClaimableRewards, type PendleMarketConfig } from '@/hooks';
import { Button } from '@/components/ui/button';
import {
  pendleAdapter,
  useClaimRewardsModal,
  useMarkPendleRewardsClaimed,
  usePendleClaimStatus,
  type ClaimScope
} from '@/modules/claim';
import { ClaimOnPendleButton } from '../components/ClaimOnPendleButton';

export type PendleMarketRewards = {
  /** The reward to show on the position card (one token, like the Morpho card), if any. */
  reward?: { formattedAmount: string; tokenSymbol: string };
  /** False until it is known whether there is anything to claim: show no rewards row at all. */
  resolved: boolean;
  /** The claim button for the card's actions, when there is a reward. */
  claimButton: ReactNode;
};

/**
 * The boost rewards a Fixed Yield position card shows and how they are claimed
 * (APP-717).
 *
 * When the claim can be prepared, the amount is what the distributor would pay
 * for the token and the button opens the shared claim modal. That amount is the
 * token's whole unclaimed balance, which the distributor pays in one go, as on
 * the Morpho card. When the claim cannot be prepared (see
 * `usePendleRewardClaims`), the card falls back to the amount Pendle lists for
 * this market and a link to Pendle's dashboard.
 */
export function usePendleMarketRewards(market: PendleMarketConfig): PendleMarketRewards {
  // Memoized: the adapter memoizes its read on scope identity.
  const scope = useMemo<ClaimScope>(
    () => ({ kind: 'pendle-market', marketAddress: market.marketAddress }),
    [market.marketAddress]
  );
  const status = usePendleClaimStatus();
  const { rewards } = pendleAdapter.useClaimable(scope);
  const { data: listedRewards } = usePendleClaimableRewards();
  // The claim covers every reward in the market's scope.
  const markClaimed = useMarkPendleRewardsClaimed();
  const { openClaim } = useClaimRewardsModal({ onSuccess: () => markClaimed(rewards) });

  if (status === 'ready') {
    const reward = rewards[0];
    return {
      reward,
      resolved: true,
      claimButton: reward && (
        <Button
          variant="secondary"
          size="l"
          className="flex-1"
          onClick={() => openClaim(scope)}
          data-testid="pendle-position-claim"
        >
          <Trans>Claim rewards</Trans>
        </Button>
      )
    };
  }
  if (status === 'unavailable') {
    const reward = listedRewards?.[market.marketAddress]?.[0];
    return {
      reward,
      resolved: listedRewards !== undefined,
      claimButton: reward && <ClaimOnPendleButton className="flex-1" testId="pendle-position-claim" />
    };
  }
  return { resolved: false, claimButton: null };
}
