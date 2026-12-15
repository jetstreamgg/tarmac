import { useConnection } from 'wagmi';
import { Trans } from '@lingui/react/macro';
import { getTokenDecimals, useTokenBalance, type RewardContract } from '@/hooks';
import { formatDecimalPercentage } from '@/utils';
import { formatUnits } from 'viem';
import { Button } from '@/components/ui/button';
import { ProductBadge, ProductStat, ProductSupplyCard } from '@/components/product/ProductCard';
import { InlineTokenLabel } from '@/components/product/InlineTokenLabel';
import { formatIdleBalance, SupplyCardStats } from '@/components/product/SupplyCardStats';
import { TokenIcon } from '@/modules/ui/components/TokenIcon';
import { RateInfo } from '@/components/product/RateInfo';
import { useConnectThenAct } from '@/modules/ui/context/ConnectThenActContext';
import { NO_VALUE } from '@/lib/constants';
import {
  AvailabilityStat,
  RestrictionLearnMoreButton
} from '@/modules/geo-config/components/ProductRestriction';

const noop = () => {};

/**
 * No-position rewards entry card (the rewards analogue of `SavingsSupplyCard`).
 * Shown when the user has nothing staked in the farm: a "Supply USDS and earn
 * {token} rewards" headline, the corpus about blurb, a Current Rate / Idle
 * balance stat row, and a full-width Supply CTA that opens the shared editable
 * modal (wired by the parent and handed in as `onSupply`).
 *
 * Deprecated farms never offer supply (the parent passes `onSupply` undefined),
 * so the CTA is omitted — existing positions manage via the position card.
 *
 * A wallet that withdrew its whole stake keeps whatever the farm had accrued
 * for it (APP-689). The parent hands that in as `unclaimed`, and the card adds
 * a "Claimable rewards" figure and a Claim button under the stat row — on the
 * deprecated farm, where there is no Supply CTA, Claim is the only action and
 * `showDeprecatedNotice` explains why.
 *
 * `viewOnly`: the region can't supply, so the card says so in place of the rate,
 * the idle balance and the Supply CTA. Claim stays.
 */
export function RewardsSupplyCard({
  contract,
  isPointsFarm,
  rate,
  onSupply,
  unclaimed,
  showDeprecatedNotice,
  viewOnly
}: {
  contract: RewardContract;
  /** Farms rewarding off-chain points (Chronicle) — headline drops the rate. */
  isPointsFarm: boolean;
  /** Reward rate as a decimal fraction; undefined renders "–". */
  rate?: number;
  onSupply?: () => void;
  /** On-chain rewards still owed to a wallet with nothing staked. */
  unclaimed?: { /** Formatted reward-token amount. */ amount: string; onClaim: () => void };
  /** Deprecated farm: say so, since the card offers no Supply. */
  showDeprecatedNotice?: boolean;
  viewOnly: boolean;
}) {
  // The farm's own chain, like the rest of the detail page — not wagmi's
  // pinned one. The page resolves its contract on the chain the app is headed
  // to (`useRouteRewardContract`), and while a switch is pending (or a wallet
  // parked off-config never answers it) the pinned chain can still be the one
  // being left: an L2 balance would show as this mainnet farm's idle supply.
  const chainId = contract.chainId;
  const { address, isConnected } = useConnection();

  // The CTA stays enabled while disconnected, like every other product's:
  // clicking routes through the connect flow and continues into the supply
  // modal once connected. Deprecated farms pass no `onSupply` and render no
  // CTA at all, so the no-op fallback never reaches a button.
  const onSupplyOrConnect = useConnectThenAct(onSupply ?? noop, 'rewards_supply');

  const supplySymbol = contract.supplyToken.symbol;
  const rewardSymbol = contract.rewardToken.symbol;
  const formattedRate = rate !== undefined && rate > 0 ? formatDecimalPercentage(rate) : NO_VALUE;

  // Idle balance = the wallet balance of the farm's supply token (USDS, $1-pegged
  // so the token amount doubles as the USD figure).
  const { data: walletBalance } = useTokenBalance({
    address,
    chainId,
    token: contract.supplyToken.address[chainId]
  });
  const idleBalance = formatIdleBalance(
    isConnected
      ? parseFloat(formatUnits(walletBalance?.value ?? 0n, getTokenDecimals(contract.supplyToken, chainId)))
      : undefined
  );

  // Per-farm blurb (APP-526): token farms name their reward token, the points
  // farm credits Chronicle with distribution.
  const description = isPointsFarm ? (
    <Trans>
      Supply to Sky Protocol to receive Chronicle Points. Point distribution and related opportunities are
      managed by Chronicle.
    </Trans>
  ) : (
    <Trans>
      Supply to Sky Protocol to receive {rewardSymbol} tokens. The reward rate is set by Sky Protocol
      governance and distributed proportionally to the supplied USDS.
    </Trans>
  );

  // Built outside <Trans> so the icon+symbol cluster is a single message
  // placeholder, middle-aligned to the title's cap-height (savings convention).
  const supplyToken = <InlineTokenLabel symbol={supplySymbol} />;
  const rewardToken = <InlineTokenLabel symbol={rewardSymbol} />;

  return (
    <ProductSupplyCard
      data-testid="rewards-supply-card"
      // No comp of its own (APP-432 item 16) — the badge follows the savings
      // card, tagged with the farm's reward token.
      badges={
        <ProductBadge
          icon={
            <TokenIcon
              token={{ symbol: rewardSymbol }}
              width={12}
              showChainIcon={false}
              className="h-3 w-3"
            />
          }
        >
          <Trans>Sky Ecosystem Rewards</Trans>
        </ProductBadge>
      }
      title={
        isPointsFarm ? (
          <Trans>
            Supply {supplyToken} to receive {rewardToken} points
          </Trans>
        ) : (
          <Trans>
            Supply {supplyToken} to receive {rewardToken} rewards
          </Trans>
        )
      }
      description={description}
      notice={
        showDeprecatedNotice && (
          <p className="text-fgSecondary text-xs leading-[18px]" data-testid="rewards-supply-deprecated">
            <Trans>SKY Rewards have been disabled and other reward options are available.</Trans>
          </p>
        )
      }
      stats={
        <>
          {viewOnly ? (
            <AvailabilityStat />
          ) : (
            <SupplyCardStats
              rate={formattedRate}
              rateFigure={
                <>
                  {formattedRate}
                  <TokenIcon
                    token={{ symbol: rewardSymbol }}
                    width={16}
                    showChainIcon={false}
                    className="h-4 w-4 shrink-0"
                  />
                  <RateInfo type="str" />
                </>
              }
              idle={idleBalance}
              idleIcon={
                <TokenIcon
                  token={{ symbol: supplySymbol }}
                  width={16}
                  showChainIcon={false}
                  className="h-4 w-4 shrink-0"
                />
              }
            />
          )}
          {unclaimed && (
            <ProductStat size="lg" label={<Trans>Claimable rewards</Trans>}>
              <span data-testid="rewards-supply-claimable">{unclaimed.amount}</span>
              <TokenIcon
                token={{ symbol: rewardSymbol }}
                width={16}
                showChainIcon={false}
                className="h-4 w-4 shrink-0"
              />
            </ProductStat>
          )}
        </>
      }
      cta={
        (viewOnly || onSupply || unclaimed) && (
          <div className="flex flex-col gap-3">
            {viewOnly && <RestrictionLearnMoreButton />}
            {onSupply && !viewOnly && (
              <Button
                variant="primary"
                size="l"
                className="w-full"
                onClick={onSupplyOrConnect}
                data-testid="rewards-supply-cta"
              >
                <Trans>Supply</Trans>
              </Button>
            )}
            {unclaimed && (
              <Button
                variant="secondary"
                size="l"
                className="w-full"
                onClick={unclaimed.onClaim}
                data-testid="rewards-supply-claim"
              >
                <Trans>Claim rewards</Trans>
              </Button>
            )}
          </div>
        )
      }
    />
  );
}
