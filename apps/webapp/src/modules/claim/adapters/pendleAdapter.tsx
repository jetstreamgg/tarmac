import { useCallback, useMemo } from 'react';
import { useChainId, useConnection } from 'wagmi';
import { formatUnits, type Call } from 'viem';
import { mainnet } from 'viem/chains';
import {
  getWriteContractCall,
  usePendleRewardClaims,
  usePrices,
  type PendleRewardClaim,
  type PendleRewardClaimsStatus
} from '@/hooks';
import { pendleMerkleDistributorAddress, pendleMerkleDistributorImplementationAbi } from '@/hooks/generated';
import { familyMainnetId } from '@/utils';
import { TokenIcon } from '@/modules/ui/components/TokenIcon';
import { rewardTokenName } from '../tokenNames';
import type { ClaimAdapter, ClaimableResult, ClaimCallsResult, ClaimableReward, ClaimScope } from '../types';

/** A Pendle reward's id: prefixed, since a Merkl reward is keyed by the bare token address. */
const rewardId = (tokenAddress: string) => `pendle:${tokenAddress.toLowerCase()}`;

/** Which of the wallet's Pendle reward tokens fall inside `scope`. */
function claimsInScope(claims: PendleRewardClaim[], scope: ClaimScope): PendleRewardClaim[] {
  switch (scope.kind) {
    case 'all':
    case 'pendle':
      return claims;
    case 'pendle-token': {
      const target = scope.tokenAddress.toLowerCase();
      return claims.filter(claim => claim.tokenAddress.toLowerCase() === target);
    }
    case 'pendle-market': {
      const target = scope.marketAddress.toLowerCase();
      return claims.filter(claim => claim.marketAddresses.some(market => market.toLowerCase() === target));
    }
    // Pendle contributes nothing to a Merkl, sky-reward or staking scope.
    case 'merkl':
    case 'merkl-token':
    case 'vault':
    case 'sky-rewards':
    case 'reward-contract':
    case 'stake':
      return [];
  }
}

/**
 * Is the connected chain the one the distributor lives on? The claim executes
 * on the connected chain, so the calldata is only built there.
 */
function useClaimableHere(): boolean {
  const chainId = useChainId();
  return chainId === familyMainnetId(chainId);
}

/** Scopes that can hold a Pendle reward; the other sources' scopes never do. */
const isPendleScope = (scope: ClaimScope) =>
  scope.kind === 'all' ||
  scope.kind === 'pendle' ||
  scope.kind === 'pendle-token' ||
  scope.kind === 'pendle-market';

function usePendleClaimable(scope: ClaimScope): ClaimableResult {
  // Outside its own scopes the adapter reads nothing and never reports loading,
  // so a Merkl or farm claim does not wait on Pendle.
  //
  // Pendle's own scopes read on any chain: the distributor's reads run on the
  // family's Ethereum chain whatever the wallet is on, and the claim modal
  // switches the wallet there when it opens (its chain guard), so the surfaces
  // offer the claim from an L2 too. The shared "all" scope keeps Merkl's rule
  // and offers nothing off Ethereum.
  const claimableHere = useClaimableHere();
  const relevant = isPendleScope(scope) && (claimableHere || scope.kind !== 'all');
  const { data, status, mutate } = usePendleRewardClaims({ enabled: relevant });
  const { data: prices, isLoading: pricesLoading } = usePrices();
  // Wrapped: callers hand `refresh` to callbacks that pass their own arguments.
  const refresh = useCallback(() => mutate(), [mutate]);
  return useMemo(
    () => ({
      rewards: claimsInScope(relevant ? data : [], scope).map((claim): ClaimableReward => {
        // The whole unclaimed balance of the token: the distributor has no partial claim.
        const amount = parseFloat(formatUnits(claim.claimable, claim.tokenDecimals));
        const price = parseFloat(prices?.[claim.tokenSymbol]?.price ?? '');
        return {
          id: rewardId(claim.tokenAddress),
          source: 'pendle',
          tokenSymbol: claim.tokenSymbol,
          tokenName: rewardTokenName(claim.tokenSymbol),
          icon: (
            <TokenIcon
              token={{ symbol: claim.tokenSymbol }}
              width={32}
              showChainIcon={false}
              className="h-8 w-8"
            />
          ),
          formattedAmount: claim.formattedClaimable,
          amount,
          tokenAddress: claim.tokenAddress,
          amountUsd: Number.isFinite(price) ? amount * price : 0,
          chainId: mainnet.id
        };
      }),
      // Prices too: the claim's dollar value feeds the screening threshold.
      isLoading: relevant && (status === 'loading' || pricesLoading),
      refresh
    }),
    [relevant, data, scope, prices, pricesLoading, status, refresh]
  );
}

function usePendleClaimCalls(selected: ClaimableReward[]): ClaimCallsResult {
  const chainId = useChainId();
  const claimableHere = useClaimableHere();
  const { address } = useConnection();
  const { data, status } = usePendleRewardClaims({ enabled: claimableHere });

  const selectedIds = useMemo(
    () => new Set(selected.filter(reward => reward.source === 'pendle').map(reward => reward.id)),
    [selected]
  );
  const distributor =
    pendleMerkleDistributorAddress[familyMainnetId(chainId) as keyof typeof pendleMerkleDistributorAddress];

  return useMemo(() => {
    const claims =
      claimableHere && status === 'ready'
        ? data.filter(claim => selectedIds.has(rewardId(claim.tokenAddress)))
        : [];
    if (!address || !distributor || claims.length === 0) {
      return { calls: [], prepared: false };
    }
    // One `claim` covers every selected token and pays the connected wallet.
    const calls: Call[] = [
      getWriteContractCall({
        to: distributor,
        abi: pendleMerkleDistributorImplementationAbi,
        functionName: 'claim',
        args: [
          address,
          claims.map(claim => claim.tokenAddress),
          claims.map(claim => claim.totalAccrued),
          claims.map(claim => claim.proof)
        ]
      })
    ];
    return { calls, prepared: true };
  }, [claimableHere, status, data, selectedIds, address, distributor]);
}

/**
 * For a surface's claim `onSuccess`: records the rewards that claim covered and
 * refreshes the reads. The rewards stay hidden for a few minutes whatever the
 * next read says, so one that lags the claim cannot offer them again.
 */
export function useMarkPendleRewardsClaimed(): (claimed: Pick<ClaimableReward, 'tokenAddress'>[]) => void {
  const { mutate } = usePendleRewardClaims({ enabled: useClaimableHere() });
  return useCallback(
    claimed => mutate(claimed.flatMap(reward => (reward.tokenAddress ? [reward.tokenAddress] : []))),
    [mutate]
  );
}

/**
 * Whether Pendle rewards can be claimed in the app right now. Surfaces offering
 * the claim read it to choose between the in-app claim (`ready`) and the link
 * to Pendle's dashboard (`unavailable`); the adapter alone cannot tell "nothing
 * to claim" from "cannot prepare a claim".
 *
 * Not gated on the connected chain: a wallet on an L2 is offered the in-app
 * claim, and the claim modal switches it to Ethereum on open.
 */
export function usePendleClaimStatus(): PendleRewardClaimsStatus {
  return usePendleRewardClaims().status;
}

/**
 * Pendle claim adapter (APP-717): the Fixed Yield boost rewards, paid through
 * Pendle's merkle distributor. Normalizes them into the shared
 * `ClaimableReward` shape and builds the distributor's `claim(receiver, tokens,
 * totalAccrueds, proofs)` calldata for a selected subset, as the Merkl adapter
 * does for Morpho's.
 */
export const pendleAdapter: ClaimAdapter = {
  source: 'pendle',
  useClaimable: usePendleClaimable,
  useClaimCalls: usePendleClaimCalls
};
