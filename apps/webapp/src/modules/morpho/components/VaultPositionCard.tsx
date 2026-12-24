import { useCallback, useMemo } from 'react';
import { useChainId, useConnection } from 'wagmi';
import { formatUnits } from 'viem';
import { TrendingUp } from 'lucide-react';
import { Trans } from '@lingui/react/macro';
import {
  useVaultMarketData,
  useErc4626VaultData,
  withdrawalsUnavailableFor,
  getTokenDecimals,
  getVaultByAddress,
  type Token
} from '@/hooks';
import { WithdrawalsUnavailableNotice } from '@/components/product/WithdrawalsUnavailable';
import { formatNumber, projectAnnualEarnings } from '@/utils';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { PositionHero } from '@/components/product/PositionHero';
import { PositionCardError, PositionCardSkeleton } from '@/components/product/PositionCardSkeleton';
import {
  ProductActions,
  ProductPositionCard,
  ProductStat,
  ProductStatPair
} from '@/components/product/ProductCard';
import { TokenIcon } from '@/modules/ui/components/TokenIcon';
import { AccruedToDateStat } from '@/components/product/AccruedToDateStat';
import { earningsForPosition } from '@/modules/portfolio/earnings/earningsForPosition';
import { useWalletEarnings } from '@/modules/portfolio/hooks/useWalletEarnings';
import { merklAdapter, useClaimRewardsModal } from '@/modules/claim';
import { useVaultModal } from '../hooks/useVaultModal';
import { VaultSupplyCard } from './VaultSupplyCard';
import { NO_VALUE, USER_RISKS_VAULTS_URL } from '@/lib/constants';
import { WithdrawOnlyNote } from '@/modules/geo-config/components/ProductRestriction';
import { isSupplyCardViewOnly, type ProductAccess } from '@/modules/geo-config/hooks/useProductAccess';

/**
 * Position-aware action card for the vault product page (ProductDetailTemplate
 * `position` slot). The ERC-4626 position picks the card:
 *  - no position (incl. disconnected) → the no-position "Supply" entry card.
 *  - has position → the "My position" summary below, with Supply / Claim rewards
 *    (Merkl) / Withdraw buttons that each open their shared modal.
 *
 * All amount entry happens in the modals; neither card renders an inline input.
 */
export function VaultPositionCard({
  vaultAddress,
  assetToken,
  vaultName,
  access
}: {
  vaultAddress: `0x${string}`;
  assetToken: Token;
  vaultName: string;
  /**
   * What the user's region allows: a restricted one drops Supply from both
   * cards, and holds the slot until the state is known.
   */
  access: ProductAccess;
}) {
  const chainId = useChainId();
  const { isConnected } = useConnection();
  const decimals = getTokenDecimals(assetToken, chainId);

  const { data: marketData, isLoading: rateLoading } = useVaultMarketData({ vaultAddress });
  const netRate = marketData?.rate?.netRate;
  // The registry lookup only misses on an unsupported chain - no warning there.
  const riskProfile = getVaultByAddress(vaultAddress, chainId)?.riskProfile;
  const withdrawalsUnavailable =
    riskProfile !== undefined &&
    withdrawalsUnavailableFor(riskProfile, marketData?.liquidity, marketData?.totalAssets);

  const {
    data: vaultData,
    hasPosition: holdsVault,
    positionReadFailed,
    mutate: mutateVault
  } = useErc4626VaultData({ vaultAddress });

  // Rewards read through the same claim adapter the "Claim rewards" modal uses,
  // so the amount on this card is by construction the amount the modal quotes
  // and the distributor pays out (APP-442). Reading Merkl directly here instead
  // showed the gross cumulative campaign total — everything ever earned,
  // including what was already claimed — which is not what a claim sends you.
  // The scope object is memoized: the adapter memoizes its read on scope
  // identity, so a fresh literal per render would churn every consumer.
  const claimScope = useMemo(() => ({ kind: 'vault' as const, vaultAddress }), [vaultAddress]);
  const { rewards, refresh: refreshRewards } = merklAdapter.useClaimable(claimScope);

  // Refresh the position + rewards after a supply/withdraw/claim. A no-position
  // supply also flips this card to "My position" once userAssets refetches > 0.
  const refresh = useCallback(() => {
    mutateVault();
    refreshRewards();
  }, [mutateVault, refreshRewards]);

  const { openSupply, openWithdraw } = useVaultModal({ onSuccess: refresh });
  const { openClaim } = useClaimRewardsModal({ onSuccess: refresh });

  // "Accrued to date" is the same per-row slice the Portfolio renders for this
  // vault's row (APP-450); react-query shares the underlying fetches.
  const walletEarnings = useWalletEarnings();
  const accrued = earningsForPosition(walletEarnings, `vault-morpho-${vaultAddress.toLowerCase()}`);

  // Per-vault inputs for the supply/withdraw modal (passed at open time).
  const modalArgs = { vaultAddress, assetToken, vaultName, netRate };

  // A failed read is not an empty position, and must not pulse forever either.
  if (isConnected && positionReadFailed) {
    return <PositionCardError onRetry={mutateVault} testId="vault-position-card-error" />;
  }

  // Hold the card slot until the position read resolves — deciding on the 0n
  // fallback flashes the supply pitch at users who hold a position. `vaultData`
  // is defined from the vault's own reads, with the wallet's shares at 0n, while
  // the wallet's read is pending (as it is on every retry of one that rejected).
  if (access === 'loading' || (isConnected && (vaultData === undefined || holdsVault === undefined))) {
    return <PositionCardSkeleton testId="vault-position-card-skeleton" />;
  }

  const userAssets = vaultData?.userAssets ?? 0n;
  const hasPosition = userAssets > 0n;
  if (!hasPosition) {
    return (
      <VaultSupplyCard
        assetToken={assetToken}
        vaultName={vaultName}
        netRate={netRate}
        rateData={marketData?.rate}
        withdrawalsUnavailable={withdrawalsUnavailable}
        viewOnly={isSupplyCardViewOnly(access)}
        onSupply={() => openSupply(modalArgs)}
      />
    );
  }
  const withdrawOnly = access === 'withdraw-only';

  // Position value in asset units (USDC is $1-pegged, so it doubles as the USD
  // value used for the projection).
  const positionValue = parseFloat(formatUnits(userAssets, decimals));
  const projectedEarnings = projectAnnualEarnings(positionValue, netRate);
  // A vault campaign pays one token today; the stat cell is a single line, so a
  // second token would only ever surface in the modal (which lists them all).
  const reward = rewards[0];

  const assetIcon = (
    <TokenIcon
      token={{ symbol: assetToken.symbol }}
      width={12}
      showChainIcon={false}
      className="h-3 w-3 shrink-0"
    />
  );

  return (
    <ProductPositionCard
      data-testid="vault-position-card"
      hero={
        <PositionHero
          pillSymbol={assetToken.symbol}
          balanceSymbol={assetToken.symbol}
          amount={positionValue}
        />
      }
      stats={
        <>
          {withdrawalsUnavailable && (
            <WithdrawalsUnavailableNotice assetSymbol={assetToken.symbol} risksHref={USER_RISKS_VAULTS_URL} />
          )}
          <ProductStatPair grow>
            {/* The comp's "Supply" is the deposited principal; with no
                cost-basis source it restates the position balance the hero
                shows — same gap as "Already earned" below. */}
            <ProductStat label={<Trans>Supply</Trans>}>
              {assetIcon}
              {formatNumber(positionValue, { maxDecimals: 2 })}
            </ProductStat>
            <ProductStat label={<Trans>Est. 1Y yield (at current rate)</Trans>}>
              {netRate === undefined && rateLoading ? (
                <Skeleton className="h-4 w-14" />
              ) : netRate === undefined ? (
                NO_VALUE
              ) : (
                <>
                  <TrendingUp className="text-bullish h-3 w-3 shrink-0" />
                  {formatNumber(projectedEarnings, { maxDecimals: 2 })}
                  {assetIcon}
                </>
              )}
            </ProductStat>
          </ProductStatPair>
          <ProductStatPair grow>
            <AccruedToDateStat accrued={accrued} testId="vault-accrued-to-date" />
            <ProductStat label={<Trans>Claimable rewards</Trans>}>
              {reward ? (
                <>
                  {reward.formattedAmount}
                  <TokenIcon
                    token={{ symbol: reward.tokenSymbol }}
                    width={12}
                    showChainIcon={false}
                    className="h-3 w-3 shrink-0"
                  />
                </>
              ) : (
                <span className="text-fgSecondary">{NO_VALUE}</span>
              )}
            </ProductStat>
          </ProductStatPair>
        </>
      }
      actions={
        /* Supply / Claim rewards / Withdraw — each opens its shared modal. The
           comp (859:38037) gives Supply the full width over a secondary pair. */
        <div className="flex flex-col gap-3">
          {!withdrawOnly && (
            <ProductActions>
              <Button
                variant="primary"
                size="l"
                onClick={() => openSupply(modalArgs)}
                disabled={!isConnected}
                data-testid="vault-position-supply"
              >
                <Trans>Supply</Trans>
              </Button>
            </ProductActions>
          )}
          <ProductActions>
            {/* Nothing left to claim → no button. The adapter has already
                dropped tokens whose campaign total is fully claimed. */}
            {reward && (
              <Button
                variant="secondary"
                size="l"
                onClick={() => openClaim({ kind: 'vault', vaultAddress })}
                data-testid="vault-position-claim"
              >
                <Trans>Claim rewards</Trans>
              </Button>
            )}
            <Button
              variant={withdrawOnly ? 'primary' : 'secondary'}
              size="l"
              onClick={() => openWithdraw(modalArgs)}
              disabled={!isConnected}
              data-testid="vault-position-withdraw"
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
