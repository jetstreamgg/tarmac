import { useCallback, useEffect, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { mainnet } from 'viem/chains';
import { useChainId, useChains, useConnection, useReadContracts } from 'wagmi';
import { familyMainnetId } from '@/utils';
import { pendleMerkleDistributorAddress, pendleMerkleDistributorImplementationAbi } from '../generated';
import { resolvePendleRewardClaims } from './helpers';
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
 *
 * The rules are in `resolvePendleRewardClaims`.
 */
export type PendleRewardClaimsStatus = 'loading' | 'ready' | 'unavailable';

export type PendleRewardClaimsHook = {
  data: PendleRewardClaim[];
  status: PendleRewardClaimsStatus;
  /** Refetches the proof and the distributor reads; call it after a claim. */
  mutate: () => void;
};

const NO_CLAIMS: PendleRewardClaim[] = [];

export const ROOT_RETRY_INTERVAL_MS = 30 * 1000;
export const ROOT_RETRY_LIMIT = 10;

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
 * revert, so the status is `unavailable` until the two agree. While they
 * disagree both are refetched, at once and then every 30 seconds up to
 * `ROOT_RETRY_LIMIT` times: Pendle posts a new root about weekly, and its API
 * and the chain do not change over at the same moment.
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

  const { data: rewardsByMarket, isError: listFailed } = usePendleClaimableRewards();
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
    error: proofError,
    refetch: refetchProof
  } = useQuery({
    queryKey: ['pendle-merkle-proof', address?.toLowerCase()],
    queryFn: () => fetchPendleMerkleProof(address!),
    enabled: canRead && hasTokens,
    retry: 1,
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
    error: readsError,
    refetch: refetchReads
  } = useReadContracts({
    contracts,
    query: { enabled: canRead && hasTokens }
  });

  const result = useMemo((): Pick<PendleRewardClaimsHook, 'data' | 'status'> => {
    if (!canRead) return { data: NO_CLAIMS, status: 'unavailable' };
    const [root, ...claimedReads] = reads ?? [];
    const claimedByToken: Record<string, bigint> = {};
    tokens.forEach((token, index) => {
      const read = claimedReads[index];
      if (read?.status === 'success') claimedByToken[token.toLowerCase()] = read.result as bigint;
    });
    const readsFailed = !reads && !!readsError;
    const resolved = resolvePendleRewardClaims({
      rewardsByMarket,
      listFailed,
      proof: {
        // null once resolved without an entry for this distributor.
        result: proofResults ? (proofResult ?? null) : undefined,
        failed: !!proofError
      },
      merkleRoot: reads
        ? root?.status === 'success'
          ? (root.result as string)
          : null
        : readsFailed
          ? null
          : undefined,
      claimedByToken: reads || readsFailed ? claimedByToken : undefined
    });
    // One empty list for every empty result, so consumers' memos hold.
    return { data: resolved.data.length === 0 ? NO_CLAIMS : resolved.data, status: resolved.status };
  }, [
    canRead,
    rewardsByMarket,
    listFailed,
    proofResults,
    proofResult,
    proofError,
    reads,
    readsError,
    tokens
  ]);

  const mutate = useCallback(() => {
    void refetchProof();
    void refetchReads();
  }, [refetchProof, refetchReads]);

  const rootRead = reads?.[0];
  const rootsDisagree =
    canRead &&
    !!proofResult?.merkleRoot &&
    rootRead?.status === 'success' &&
    (rootRead.result as string).toLowerCase() !== proofResult.merkleRoot.toLowerCase();
  useEffect(() => {
    if (!rootsDisagree) return;
    mutate();
    let attempts = 1;
    const timer = setInterval(() => {
      mutate();
      attempts += 1;
      if (attempts >= ROOT_RETRY_LIMIT) clearInterval(timer);
    }, ROOT_RETRY_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [rootsDisagree, mutate]);

  return { ...result, mutate };
}
