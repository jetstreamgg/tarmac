import { useCallback, useMemo } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useChainId, useSwitchChain } from 'wagmi';
import {
  TOKENS,
  VAULTS,
  useAvailableTokenRewardContractsForChains,
  getPendleMarketByAddress,
  isMarketMatured
} from '@/hooks';
// Straight from the leaf modules, not the barrel: that re-exports the provider,
// which pulls the router into anything importing this hook.
import { geoModuleForIntent } from '@/modules/geo-config/moduleForIntent';
import { useGeoConfig } from '@/modules/geo-config/hooks/useGeoConfig';
import { useNetworkSwitch } from '@/modules/ui/context/NetworkSwitchContext';
import { useSavingsModal } from '@/modules/savings/hooks/useSavingsModal';
import { useStUsdsModal } from '@/modules/stusds/hooks/useStUsdsModal';
import { useVaultModal } from '@/modules/morpho/hooks/useVaultModal';
import { useRewardsModal } from '@/modules/rewards/hooks/useRewardsModal';
import { usePendleModal } from '@/modules/pendle/hooks/usePendleModal';
import { rewardContractDisplayName } from '@/modules/rewards/helpers/rewardContractDisplayName';
import { isMorphoVault } from '@/components/product/productVisuals';
import { useAppAnalytics } from '@/modules/analytics/hooks/useAppAnalytics';
import { isUserRejectedRequestError } from '@/modules/utils/isUserRejectedRequestError';
import { refreshPortfolioReads } from '../helpers/refreshPortfolioReads';
import type { SuppliedPosition } from '../helpers/suppliedView';

type PositionFlow = 'supply' | 'withdraw';
type ResolvePositionAction = (position: SuppliedPosition) => (() => void) | undefined;
/** The position is on another network, and the dapp may not switch this wallet (a Safe). */
export const SWITCH_BLOCKED = 'switch-blocked';
type PositionAction = (() => void) | typeof SWITCH_BLOCKED | undefined;

/**
 * Resolves a supplied position to its in-place "Supply" or "Withdraw" handler —
 * the modal a product opens without leaving the Portfolio page — or `undefined`
 * when the product has none, or when the region doesn't allow the supply (the
 * caller then navigates to the product page). Withdrawing is never restricted.
 *
 * Product families are wired once here, so the position card stays declarative:
 * integrating a new in-place modal is a single case in this resolver, never a
 * branch in the carousel JSX. Hooks can't be dispatched dynamically, so each
 * family's trigger hook is called unconditionally above and matched by `kind`.
 *
 * The modal always runs on the position's own chain: Portfolio shows one card
 * per chain a product holds a balance on (APP-547), and opening anywhere else
 * would show state that doesn't match the card (APP-563 #1).
 *
 * A position living on a chain other than the connected one still gets a
 * handler: it switches the wallet to the position's chain first (announced by
 * the shell's network toast via the auto-switch flags), then opens the modal.
 * A rejected or failed switch opens nothing — the user stays on Portfolio and
 * the button remains clickable. Safe wallets are the exception: the dapp must
 * not switch them (`canSwitchChain` on NetworkSwitchContext); the user changes
 * Safe in the Safe app and this app follows (APP-486). A cross-chain Supply
 * resolves to `undefined` there, so the caller navigates to the product page. A
 * cross-chain Withdraw resolves to `SWITCH_BLOCKED`: that page reads the
 * connected network alone, so it would show no position to withdraw.
 */
export type PortfolioPositionActions = {
  resolveSupply: ResolvePositionAction;
  resolveWithdraw: (position: SuppliedPosition) => PositionAction;
};

export function usePortfolioPositionActions(): PortfolioPositionActions {
  const connectedChainId = useChainId();
  const { isModuleEnabled } = useGeoConfig();
  const { switchChainAsync } = useSwitchChain();
  const { setIsAutoSwitching, setAutoSwitchIntent, canSwitchChain } = useNetworkSwitch();
  const { trackNetworkSwitchRequested, trackNetworkSwitchCompleted } = useAppAnalytics();
  // One stable object: the openers are memoized on `onSuccess`.
  const queryClient = useQueryClient();
  const modalOptions = useMemo(
    () => ({ onSuccess: () => refreshPortfolioReads(queryClient) }),
    [queryClient]
  );
  const { openSupply: openSavingsSupply, openWithdraw: openSavingsWithdraw } = useSavingsModal(modalOptions);
  const { openSupply: openStUsdsSupply, openWithdraw: openStUsdsWithdraw } = useStUsdsModal(modalOptions);
  const { openSupply: openVaultSupply, openWithdraw: openVaultWithdraw } = useVaultModal(modalOptions);
  const { openSupply: openPendleSupply, openWithdraw: openPendleWithdraw } = usePendleModal(modalOptions);
  const { openSupply: openRewardsSupply, openWithdraw: openRewardsWithdraw } = useRewardsModal(modalOptions);
  // Deprecated farms are already filtered out of the registry, so a rewards
  // position here always resolves to a known contract. Chain-keyed: a
  // position's farm is looked up on the position's chain, not the wallet's.
  const rewardContractsFor = useAvailableTokenRewardContractsForChains();

  const resolve = useCallback(
    (position: SuppliedPosition, flow: PositionFlow): PositionAction => {
      const isSupply = flow === 'supply';
      const geoModuleId = geoModuleForIntent(position.intent);
      // While the geo config loads, isModuleEnabled answers false for every
      // module — deliberately fail-closed here (the fallback just navigates).
      if (isSupply && geoModuleId && !isModuleEnabled(geoModuleId)) return undefined;

      const requiredChainId = position.chainId;
      const switchSource = isSupply ? 'portfolio_supply' : 'portfolio_withdraw';
      const onConnectedChain = requiredChainId === connectedChainId;

      const resolveOpen = (): (() => void) | undefined => {
        switch (position.kind) {
          case 'savings':
            return () => (isSupply ? openSavingsSupply() : openSavingsWithdraw());
          case 'vault': {
            // Resolve the registry vault from the position's structured address,
            // then open against its address on the position's chain.
            if (!isMorphoVault(position) || !position.address) return undefined;
            const positionAddress = position.address.toLowerCase();
            const vault = VAULTS.find(v =>
              Object.values(v.vaultAddress).some(address => address?.toLowerCase() === positionAddress)
            );
            const vaultAddress = vault?.vaultAddress[requiredChainId];
            if (!vault || !vaultAddress) return undefined;
            const openVault = isSupply ? openVaultSupply : openVaultWithdraw;
            return () =>
              openVault({
                vaultAddress,
                assetToken: vault.assetToken,
                vaultName: vault.name,
                netRate: position.rate
              });
          }
          case 'rewards': {
            // Resolve the registry farm from the position's structured address,
            // then open the shared rewards modal against it (D6).
            if (!position.address) return undefined;
            const positionAddress = position.address.toLowerCase();
            const contract = rewardContractsFor(requiredChainId).find(
              c => c.contractAddress?.toLowerCase() === positionAddress
            );
            if (!contract) return undefined;
            const openRewards = isSupply ? openRewardsSupply : openRewardsWithdraw;
            return () =>
              openRewards({
                contractAddress: contract.contractAddress as `0x${string}`,
                supplyToken: contract.supplyToken,
                displayName: rewardContractDisplayName(contract),
                productName: contract.name,
                rewardTokenSymbol:
                  contract.rewardToken.symbol === TOKENS.cle.symbol ? undefined : contract.rewardToken.symbol,
                rate: position.rate
              });
          }
          case 'stusds':
            // Singleton product, mainnet-family only — no call-time args needed.
            return () => (isSupply ? openStUsdsSupply() : openStUsdsWithdraw());
          case 'fixed': {
            // Resolve the registry market from the position's address. Matured
            // markets take neither a supply nor an early withdrawal: they are
            // claimed, from their own card or the product page.
            if (!position.address) return undefined;
            const market = getPendleMarketByAddress(position.address);
            if (!market || isMarketMatured(market.expiry)) return undefined;
            return () => (isSupply ? openPendleSupply(market) : openPendleWithdraw(market));
          }
          default:
            return undefined;
        }
      };

      const open = resolveOpen();
      if (!open) return undefined;
      if (onConnectedChain) return open;

      // The dapp must not switch a Safe (`canSwitchChain`), so the auto-switch
      // below would be a permanently dead button (APP-486).
      if (!canSwitchChain) return SWITCH_BLOCKED;

      // Wrong chain: move the wallet to the position's chain first. The auto
      // flags make the shell toast explain the change with the owning module's
      // copy instead of the generic "network changed" line.
      return async () => {
        setAutoSwitchIntent(position.intent);
        setIsAutoSwitching(true);
        trackNetworkSwitchRequested({
          source: switchSource,
          fromChainId: connectedChainId,
          toChainId: requiredChainId
        });
        try {
          await switchChainAsync({ chainId: requiredChainId });
        } catch (error) {
          // Rejected or failed — open nothing; the click stays retryable.
          // Recorded: this silent dead-end was invisible (APP-444 D-2).
          trackNetworkSwitchCompleted({
            source: switchSource,
            fromChainId: connectedChainId,
            toChainId: requiredChainId,
            status: isUserRejectedRequestError(error) ? 'rejected' : 'error'
          });
          setIsAutoSwitching(false);
          setAutoSwitchIntent(null);
          return;
        }
        trackNetworkSwitchCompleted({
          source: switchSource,
          fromChainId: connectedChainId,
          toChainId: requiredChainId,
          status: 'success'
        });
        open();
      };
    },
    [
      connectedChainId,
      isModuleEnabled,
      switchChainAsync,
      canSwitchChain,
      setIsAutoSwitching,
      setAutoSwitchIntent,
      openSavingsSupply,
      openSavingsWithdraw,
      openVaultSupply,
      openVaultWithdraw,
      openRewardsSupply,
      openRewardsWithdraw,
      rewardContractsFor,
      openStUsdsSupply,
      openStUsdsWithdraw,
      openPendleSupply,
      openPendleWithdraw,
      trackNetworkSwitchRequested,
      trackNetworkSwitchCompleted
    ]
  );

  const resolveSupply = useCallback(
    (position: SuppliedPosition) => {
      const action = resolve(position, 'supply');
      return action === SWITCH_BLOCKED ? undefined : action;
    },
    [resolve]
  );
  const resolveWithdraw = useCallback(
    (position: SuppliedPosition) => resolve(position, 'withdraw'),
    [resolve]
  );

  return { resolveSupply, resolveWithdraw };
}
