import { useEarnMarketplace } from '@/hooks';
import { useSupplyAccess } from '../hooks/useSupplyAccess';
import { useEarnWithSkyProducts } from '../hooks/useEarnWithSkyProducts';
import { ConnectWalletCard } from './ConnectWalletCard';
import { EarnWithSkySection } from './EarnWithSkySection';
import { PortfolioStatistics } from './PortfolioStatistics';

/**
 * The Portfolio page for disconnected visitors: a connect prompt, the "Earn
 * with Sky" product groups as cards, and Sky-wide statistics. No user-specific
 * sections — those only render once a wallet is connected (see
 * ConnectedPortfolio). A region that takes no new supply sees the same products
 * with copy and CTAs that only offer to look (Figma 5068:95605).
 */
export function UnconnectedPortfolio() {
  const { rows, isLoading } = useEarnMarketplace();
  const { earnAccess } = useSupplyAccess();
  const products = useEarnWithSkyProducts(rows);
  const viewOnly = earnAccess === 'restricted';

  // The desktop px-calc insets the page to the middle 10 columns of the design
  // grid: (100% + gutter)/12 = one column + one gutter, exact at any width.
  return (
    <div
      className="desktop:px-[calc((100%+32px)/12)] flex w-full flex-col gap-10 py-4 md:py-10"
      data-testid="portfolio-page"
    >
      <ConnectWalletCard viewOnly={viewOnly} />
      <EarnWithSkySection products={products} isLoading={isLoading} viewOnly={viewOnly} />
      <PortfolioStatistics />
    </div>
  );
}
