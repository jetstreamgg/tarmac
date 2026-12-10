import { useQuery } from '@tanstack/react-query';
import { baLabsDataSource, ZERO_ADDRESS } from '../constants';
import { ReadHook } from '../hooks';
import { toReadHook } from '../shared/toReadHook';
import { farmDepositorUrl, fetchFarmDepositor } from './baLabsFarms';

type RewardsData = {
  walletAddress: string;
  balance: string;
  /** Rewards accrued and not yet claimed. */
  rewardBalance: string;
};

const EMPTY_REWARDS_DATA: RewardsData = { walletAddress: '', balance: '', rewardBalance: '' };

// A wallet that never supplied to the farm gets a 404 envelope, which lands
// here like any other failure: no position, so nothing accrued to show.
async function fetchRewardsData(url: URL): Promise<RewardsData> {
  try {
    const data = await fetchFarmDepositor(url);
    return {
      walletAddress: data.wallet_address || '',
      balance: data.balance || '',
      rewardBalance: data.reward_balance || ''
    };
  } catch (error) {
    console.error('Error fetching BaLabs data:', error);
    return EMPTY_REWARDS_DATA;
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
