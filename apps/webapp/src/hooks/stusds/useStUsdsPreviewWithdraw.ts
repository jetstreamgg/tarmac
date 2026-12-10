import { useState } from 'react';
import { keepPreviousData } from '@tanstack/react-query';
import { useStUsdsBigIntRead } from './useStUsdsBigIntRead';

export function useStUsdsPreviewWithdraw(assets: bigint) {
  const read = useStUsdsBigIntRead('previewWithdraw', assets, {
    // The amount re-keys this read on every live-max drift (~15s on a Curve
    // withdraw); without a placeholder each drift drops `data` and pulses
    // `isLoading` for a round trip, greying out Confirm from the review
    // screen and degrading the native rate to the 0n stub mid-refetch.
    placeholderData: keepPreviousData
  });

  // The placeholder is the shares for the previous amount. Read against the new
  // amount it gives a wrong protocol price (a tenth of the amount reads as ten
  // times the price), so scale it to the new amount: the price is linear.
  const [settled, setSettled] = useState<{ assets: bigint; shares: bigint }>();
  const { data: shares, isPlaceholderData } = read;
  if (
    !isPlaceholderData &&
    assets > 0n &&
    shares &&
    (settled?.assets !== assets || settled.shares !== shares)
  ) {
    setSettled({ assets, shares });
  }

  if (!isPlaceholderData || !settled || settled.assets === assets) return read;
  return { ...read, data: (settled.shares * assets) / settled.assets };
}
