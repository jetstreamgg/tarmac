import { useQuery } from '@tanstack/react-query';
import { baLabsDataSource, ZERO_ADDRESS } from '../constants';
import { ReadHook } from '../hooks';
import { BaLabsDataError } from '../shared/fetchBaLabsData';
import { toReadHook } from '../shared/toReadHook';
import { farmDepositorUrl, fetchFarmDepositor } from './baLabsFarms';

type RewardsData = {
  walletAddress: string;
  balance: string;
  /** Rewards accrued and not yet claimed. */
  rewardBalance: string;
};

const EMPTY_REWARDS_DATA: RewardsData = { walletAddress: '', balance: '', rewardBalance: '' };

// A wallet that never supplied to the farm gets a 404 envelope: no position, so
// nothing accrued to show. Any other failure rejects.
async function fetchRewardsData(url: URL): Promise<RewardsData> {
  try {
    const data = await fetchFarmDepositor(url);
    return {
      walletAddress: data.wallet_address || '',
      balance: data.balance || '',
      rewardBalance: data.reward_balance || ''
    };
  } catch (error) {
    if (error instanceof BaLabsDataError && error.status === 404) return EMPTY_REWARDS_DATA;
    throw error;
  }
}

export const useUserRewardsBalance = ({
  contractAddress,
  address
}: {
  contractAddress?: `0x${string}`;
  address: `0x${string}`;
}): ReadHook & { data?: RewardsData } => {
  // Callers pass the zero address while no wallet is connected: it holds no
  // position, so it is not asked for (the endpoint would answer 404).
  const url =
    contractAddress && address && address !== ZERO_ADDRESS
      ? farmDepositorUrl(contractAddress, address)
      : undefined;

  const query = useQuery<RewardsData | undefined>({
    enabled: Boolean(url),
    queryKey: ['rewards-data', url?.href],
    queryFn: () => (url ? fetchRewardsData(url) : Promise.resolve(undefined))
  });

  return toReadHook(query, [baLabsDataSource(url)]);
};
