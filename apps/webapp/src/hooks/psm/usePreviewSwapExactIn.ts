import { formatBigInt } from '@/utils';
import { Token } from '../tokens/types';
import { getTokenDecimals } from '../tokens/tokens.constants';
import { useChainId } from 'wagmi';
import { useReadPsm3L2PreviewSwapExactIn } from '../generated';
import { ZERO_ADDRESS } from '../index';

export const usePreviewSwapExactIn = (
  amount: bigint | undefined,
  inToken: Token | undefined,
  outToken: Token | undefined,
  chainIdParam?: number
) => {
  const currentChainId = useChainId();
  const chainId = chainIdParam || currentChainId;
  const {
    data: amountOut,
    isLoading,
    error
  } = useReadPsm3L2PreviewSwapExactIn({
    args: [
      inToken?.address[chainId] || ZERO_ADDRESS,
      outToken?.address[chainId] || ZERO_ADDRESS,
      amount || 0n
    ],
    chainId: chainId as 8453 | 42161
  });

  // A 0 amount (or missing token) previews to 0 by definition, so only a wanted
  // read counts as loading. Callers must not render the in-flight 0n fallback
  // below as a final value.
  const previewLoading = Boolean(amount && inToken && outToken) && isLoading;

  if (!amount || !amountOut || !inToken || !outToken) {
    return {
      formatted: '0',
      value: 0n,
      isLoading: previewLoading,
      // Set when the 0n above stands for a wanted read that failed.
      error: amount && inToken && outToken && amountOut === undefined ? error : null
    };
  }
  // use the correct decimals for the out token
  const tokenDecimals = getTokenDecimals(outToken, chainId);

  // Format the result
  const formattedAmount = formatBigInt(amountOut, { unit: tokenDecimals });

  return {
    value: amountOut,
    formatted: formattedAmount,
    isLoading: previewLoading,
    error: null
  };
};
