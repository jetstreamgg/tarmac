import { useCallback, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { mainnet } from 'viem/chains';
import { useChainId, useChains, useConnection, useReadContracts } from 'wagmi';
import { familyMainnetId } from '@/utils';
import { pendleMerkleDistributorAddress, pendleMerkleDistributorImplementationAbi } from '../generated';
import { buildPendleRewardClaims } from './helpers';
import type { PendleRewardClaim } from './pendle';
import { fetchPendleMerkleProof } from './pendleApiClient';
import { usePendleClaimableRewards } from './usePendleClaimableRewards';

/**
 * Whether the wallet's boost rewards can be claimed from the app right now:
 *  - `loading`: still reading.
 *  - `ready`: `data` is what a claim would pay (empty when there is nothing).
 *  - `unavailable`: the claim cannot be prepared here (no proof, a proof built
 *    against a root the distributor no longer holds, a failed read, or a chain
 *    without the distributor). Callers fall back to the link to Pendle.
 */
export type PendleRewardClaimsStatus = 'loading' | 'ready' | 'unavailable';

export type PendleRewardClaimsHook = {
  data: PendleRewardClaim[];
  status: PendleRewardClaimsStatus;
  /** Refetches the proof and the distributor reads; call it after a claim. */
  mutate: () => void;
};

const NO_CLAIMS: PendleRewardClaim[] = [];

/**
 * The boost rewards the connected wallet can claim from Pendle's merkle
 * distributor (APP-717), for the reward tokens its PT earned in the app's
 * markets.
 *
 * Three reads: which tokens those are (Pendle's merkle rewards list, shared
 * with `usePendleClaimableRewards`), the proof for each (Pendle's proof
 * endpoint), and the distributor's own `merkleRoot` and `claimed` amounts. The
 * claimable amount is the proof's accrued total less `claimed`, so it is what
 * the transaction pays and it drops to zero the moment a claim lands, with no
 * wait on Pendle's API.
 *
 * A proof is only usable against the root it was built for. If the
 * distributor's root has moved on, or has not caught up yet, the claim would
 * revert, so the status is `unavailable` until the two agree.
 *
 * `enabled: false` skips the proof and distributor reads, for callers on a
 * chain where the claim cannot be sent.
 */
export function usePendleRewardClaims({
  enabled = true
}: { enabled?: boolean } = {}): PendleRewardClaimsHook {
  const { address } = useConnection();
  // The distributor is on Ethereum; in dev its reads run on the family's fork.
  const readChainId = familyMainnetId(useChainId());
  const readChainConfigured = useChains().some(chain => chain.id === readChainId);
  const distributor =
    pendleMerkleDistributorAddress[readChainId as keyof typeof pendleMerkleDistributorAddress];

  const { data: rewardsByMarket } = usePendleClaimableRewards();
  const tokens = useMemo(
    () =>
      Array.from(
        new Set(
          Object.values(rewardsByMarket ?? {}).flatMap(rewards => rewards.map(reward => reward.tokenAddress))
        )
      ),
    [rewardsByMarket]
  );
  const hasTokens = tokens.length > 0;
  const canRead = enabled && !!address && !!distributor && readChainConfigured;

  const {
    data: proofResults,
    isLoading: proofLoading,
    error: proofError,
    refetch: refetchProof
  } = useQuery({
    queryKey: ['pendle-merkle-proof', address?.toLowerCase()],
    queryFn: () => fetchPendleMerkleProof(address!),
    enabled: canRead && hasTokens,
    staleTime: 2 * 60 * 1000,
    gcTime: 5 * 60 * 1000
  });
  const proofResult = useMemo(
    () =>
      proofResults?.find(
        result =>
          result.chainId === mainnet.id &&
          result.distributorAddress?.toLowerCase() === distributor?.toLowerCase()
      ),
    [proofResults, distributor]
  );

  const contracts = useMemo(
    () => [
      {
        address: distributor,
        abi: pendleMerkleDistributorImplementationAbi,
        functionName: 'merkleRoot' as const,
        chainId: readChainId
      },
      ...tokens.map(token => ({
        address: distributor,
        abi: pendleMerkleDistributorImplementationAbi,
        functionName: 'claimed' as const,
        args: [token, address!] as const,
        chainId: readChainId
      }))
    ],
    [distributor, tokens, address, readChainId]
  );
  const {
    data: reads,
    isLoading: readsLoading,
    error: readsError,
    refetch: refetchReads
  } = useReadContracts({
    contracts,
    query: { enabled: canRead && hasTokens }
  });

  const result = useMemo((): Pick<PendleRewardClaimsHook, 'data' | 'status'> => {
    if (!canRead) return { data: NO_CLAIMS, status: 'unavailable' };
    // Nothing earned in the app's markets: nothing to claim, and no proof needed to say so.
    if (rewardsByMarket && !hasTokens) return { data: NO_CLAIMS, status: 'ready' };
    if (proofError || readsError) return { data: NO_CLAIMS, status: 'unavailable' };
    if (!rewardsByMarket || !proofResults || !reads || proofLoading || readsLoading) {
      return { data: NO_CLAIMS, status: 'loading' };
    }
    const [root, ...claimedReads] = reads;
    if (
      !proofResult ||
      root?.status !== 'success' ||
      (root.result as string).toLowerCase() !== proofResult.merkleRoot?.toLowerCase()
    ) {
      return { data: NO_CLAIMS, status: 'unavailable' };
    }
    const claimedByToken: Record<string, bigint> = {};
    tokens.forEach((token, index) => {
      const read = claimedReads[index];
      if (read?.status === 'success') claimedByToken[token.toLowerCase()] = read.result as bigint;
    });
    return { data: buildPendleRewardClaims(rewardsByMarket, proofResult, claimedByToken), status: 'ready' };
  }, [
    canRead,
    rewardsByMarket,
    hasTokens,
    proofError,
    readsError,
    proofResults,
    reads,
    proofLoading,
    readsLoading,
    proofResult,
    tokens
  ]);

  const mutate = useCallback(() => {
    void refetchProof();
    void refetchReads();
  }, [refetchProof, refetchReads]);

  return { ...result, mutate };
}
