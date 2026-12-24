import { formatBigInt } from '@/utils';
import { Token } from '../tokens/types';
import { getTokenDecimals } from '../tokens/tokens.constants';
import { useChainId } from 'wagmi';
import { useReadPsm3L2PreviewSwapExactIn } from '../generated';
import { ZERO_ADDRESS } from '../index';

/**
 * `holder` marks the amount as that wallet's balance: when it changes, the last
 * preview stays until the new one lands, instead of reading 0 in between. Only
 * for figures on display; a form must not validate against the old value.
 */
export const usePreviewSwapExactIn = (
  amount: bigint | undefined,
  inToken: Token | undefined,
  outToken: Token | undefined,
  chainIdParam?: number,
  holder?: `0x${string}`
) => {
  const currentChainId = useChainId();
  const chainId = chainIdParam || currentChainId;
  const {
    data: amountOut,
    isLoading,
    error,
    refetch
  } = useReadPsm3L2PreviewSwapExactIn({
    args: [
      inToken?.address[chainId] || ZERO_ADDRESS,
      outToken?.address[chainId] || ZERO_ADDRESS,
      amount || 0n
    ],
    chainId: chainId as 8453 | 42161,
    // The call itself names no wallet, so the scope puts it in the query key.
    scopeKey: holder,
    query: {
      placeholderData: (previous, previousQuery) => {
        const previousKey = previousQuery?.queryKey[1];
        return holder && previousKey?.scopeKey === holder && previousKey.chainId === chainId
          ? previous
          : undefined;
      }
    }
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
      error: amount && inToken && outToken && amountOut === undefined ? error : null,
      refetch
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
    error: null,
    refetch
  };
};
