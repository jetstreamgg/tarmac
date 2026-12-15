import type { ReactNode } from 'react';
import { useChainId } from 'wagmi';
import { Trans } from '@lingui/react/macro';
import { RateInfo } from '@/components/product/RateInfo';
import { AudioLines, Vault, Droplet, Percent } from 'lucide-react';
import { ROUTES } from '@/lib/routes';
import { ProductAccessBadge } from '@/modules/geo-config/components/ProductRestriction';
import { usePositionAccess } from '@/modules/geo-config/hooks/usePositionAccess';
import { Intent } from '@/lib/enums';
import {
  getTokenDecimals,
  type VaultConfig,
  useErc4626VaultData,
  useMorphoVaultChartInfo,
  useMorphoVaultMarketApiData,
  useProductNetworks,
  withdrawalsUnavailableFor
} from '@/hooks';
import { formatDecimalPercentage, formatWholeUsd } from '@/utils';
import { Morpho } from '@/modules/icons';
import { TokenIcon } from '@/modules/ui/components/TokenIcon';
import { HeaderBadge } from '@/components/ui/page-header';
import { ProductDetailTemplate, ProductDetailRow } from '@/components/product/ProductDetailTemplate';
import { HighRateInfo, NoLiquidityInfo } from '@/components/product/WithdrawalsUnavailable';
import { VaultDetailChart } from './VaultDetailChart';
import { VaultStrategy } from './VaultStrategy';
import { VaultPositionCard } from './VaultPositionCard';
import { VaultTransactionsTable } from './VaultTransactionsTable';
import { VaultRateBreakdown } from './VaultRateBreakdown';
import { trailing30DayRate } from '../helpers/vaultRates';
import { NO_VALUE, USER_RISKS_VAULTS_URL } from '@/lib/constants';

/**
 * About copy per vault (APP-526), keyed by the config name - the one stable,
 * chain-independent identifier a VaultConfig carries. Ticket copy verbatim.
 */
const VAULT_ABOUT: Record<string, ReactNode> = {
  'USDT Savings': (
    <Trans>
      USDT Savings vault accepts USDT deposits and deploys them exclusively into an sUSDS-USDT Morpho market.
      Vault performance is driven by the underlying market borrowing demand and is not controlled by
      Sky.money. The rate is adjusted dynamically by the Morpho smart contracts.
    </Trans>
  ),
  'USDS Flagship': (
    <Trans>
      USDS Flagship vault accepts USDS deposits. It keeps 80% in the vault and allocates 20% to 3 markets
      exposed to cbBTC, wstETH and PT-sUSDS. Vault performance is driven by the underlying markets&apos;
      borrowing demand and is not controlled by Sky.money. The rate is adjusted dynamically by the Morpho
      smart contracts.
    </Trans>
  ),
  'USDT Risk Capital': (
    <Trans>
      USDT Risk Capital vault accepts USDT deposits and deploys them exclusively into an stUSDS-USDT Morpho
      market. Vault performance is driven by the underlying market borrowing demand and is not controlled by
      Sky.money. The rate is adjusted dynamically by the Morpho smart contracts. Note stUSDS risks, including
      SKY price volatility and potential bad debt.
    </Trans>
  ),
  'USDS Risk Capital': (
    <Trans>
      USDS Risk Capital vault accepts USDS deposits and deploys them exclusively into an stUSDS-USDS Morpho
      market. Vault performance is driven by the underlying market borrowing demand and is not controlled by
      Sky.money. The rate is adjusted dynamically by the Morpho smart contracts. Note stUSDS risks, including
      SKY price volatility and potential bad debt.
    </Trans>
  ),
  'USDC Risk Capital': (
    <Trans>
      USDC Risk Capital vault accepts USDC deposits and deploys them exclusively into an stUSDS-USDC Morpho
      market. Vault performance is driven by the underlying market borrowing demand and is not controlled by
      Sky.money. The rate is adjusted dynamically by the Morpho smart contracts. Note stUSDS risks, including
      SKY price volatility and potential bad debt.
    </Trans>
  )
};

/**
 * Morpho-vault product-detail page (D4) — composes the reusable
 * ProductDetailTemplate, mirroring SavingsProductDetail. Serves every Morpho
 * vault at /earn/vaults/morpho/:address (USDC Risk Capital is the design proof).
 * `vaultAddress` is resolved for the active chain by the caller (VaultDetailPage).
 */
export function VaultProductDetail({
  vault,
  vaultAddress
}: {
  vault: VaultConfig;
  vaultAddress: `0x${string}`;
}) {
  const chainId = useChainId();
  const networks = useProductNetworks(Intent.VAULTS_INTENT, vault.vaultAddress);

  // `maxWithdraw` comes with the user's own reads; without them `userAssets` is
  // a 0n fallback, not a position.
  const { data: vaultData } = useErc4626VaultData({ vaultAddress });
  const access = usePositionAccess(
    'vaults',
    vaultData?.maxWithdraw === undefined ? undefined : vaultData.userAssets > 0n
  );

  const { data: marketData } = useMorphoVaultMarketApiData({ vaultAddress });
  // Daily series → trailing 30-day average for the "30D Rate" row (no dedicated
  // endpoint; same approach as the Savings 6M rate). `useHourlyInterval: false`
  // (not the default `undefined`) so the query key matches the chart's daily fetch
  // and TanStack serves both from one request.
  const { data: dailyChart } = useMorphoVaultChartInfo({ vaultAddress, useHourlyInterval: false });
  const withdrawalsUnavailable = withdrawalsUnavailableFor(
    vault.riskProfile,
    marketData?.liquidity,
    marketData?.totalAssets
  );
  const assetSymbol = vault.assetToken.symbol;

  const decimals = getTokenDecimals(vault.assetToken, chainId);
  const rate = marketData?.rate;
  const thirtyDay = trailing30DayRate(dailyChart ?? []);

  const details: ProductDetailRow[] = [
    {
      id: 'current-rate',
      icon: <AudioLines className="h-3 w-3" />,
      label: <Trans>Current Rate</Trans>,
      info: withdrawalsUnavailable ? <HighRateInfo assetSymbol={assetSymbol} /> : <RateInfo type="morpho" />,
      // Incentive-boosted vaults tag the figure with the DS stars mark and
      // explain it through the breakdown tooltip (APP-443 item 14).
      value: <VaultRateBreakdown rate={rate} value={rate?.formattedNetRate ?? NO_VALUE} />
    },
    {
      id: 'rate-30d',
      icon: <AudioLines className="h-3 w-3" />,
      label: <Trans>30D Rate</Trans>,
      value: thirtyDay !== undefined ? formatDecimalPercentage(thirtyDay) : NO_VALUE
    },
    {
      id: 'tvl',
      icon: <Vault className="h-3 w-3" />,
      label: <Trans>TVL</Trans>,
      value: marketData?.totalAssetsUsd !== undefined ? formatWholeUsd(marketData.totalAssetsUsd) : NO_VALUE
    },
    {
      id: 'liquidity',
      icon: <Droplet className="h-3 w-3" />,
      label: <Trans>Liquidity</Trans>,
      info: withdrawalsUnavailable ? (
        <NoLiquidityInfo assetSymbol={assetSymbol} risksHref={USER_RISKS_VAULTS_URL} />
      ) : undefined,
      value: marketData?.liquidity !== undefined ? formatWholeUsd(marketData.liquidity, decimals) : NO_VALUE
    },
    {
      id: 'management-fee',
      icon: <Percent className="h-3 w-3" />,
      label: <Trans>Management fee</Trans>,
      value: rate?.formattedManagementFee ?? NO_VALUE
    },
    {
      id: 'performance-fee',
      icon: <Percent className="h-3 w-3" />,
      label: <Trans>Performance fee</Trans>,
      value: rate?.formattedPerformanceFee ?? NO_VALUE
    }
  ];

  return (
    <ProductDetailTemplate
      backHref={ROUTES.EARN}
      token={{
        icon: (
          <TokenIcon
            token={{ symbol: vault.assetToken.symbol }}
            width={48}
            className="h-12 w-12"
            showChainIcon={false}
          />
        ),
        status: 'info'
      }}
      title={vault.name}
      titleBadges={
        <>
          <ProductAccessBadge access={access} />
          <HeaderBadge size="s" icon={<Morpho className="size-4 rounded-sm" />}>
            <Trans>Powered by Morpho</Trans>
          </HeaderBadge>
        </>
      }
      networkChainIds={networks}
      networkTestId="vault-detail-network"
      chart={<VaultDetailChart vaultAddress={vaultAddress} assetToken={vault.assetToken} />}
      position={
        <VaultPositionCard
          vaultAddress={vaultAddress}
          assetToken={vault.assetToken}
          vaultName={vault.name}
          access={access}
        />
      }
      details={details}
      afterDetails={{ title: <Trans>Strategy</Trans>, body: <VaultStrategy vaultAddress={vaultAddress} /> }}
      about={{ body: VAULT_ABOUT[vault.name] ?? NO_VALUE, learnMoreHref: USER_RISKS_VAULTS_URL }}
      transactions={<VaultTransactionsTable vaultAddress={vaultAddress} />}
    />
  );
}
