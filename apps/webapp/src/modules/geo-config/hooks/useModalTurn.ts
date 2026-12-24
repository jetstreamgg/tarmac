import { useEffect, useRef } from 'react';
import { useIsAnotherModalOpen } from '@/hooks/ui/useOpenModals';
import { useConnectModal } from '@/modules/ui/context/ConnectModalContext';
import { useTransaction } from '@/modules/ui/context/TransactionContext';

/** How long a requested modal waits for another one to leave before the request lapses. */
const REQUEST_WAIT_MS = 1000;

/**
 * Whether nothing else is on screen: the app loader, the connect step, a
 * transaction, or any other modal, sheet or drawer. The two contexts are asked
 * as well as the registry: each can be "open" before its dialog has mounted (a
 * lazy chunk, a wallet's own overlay).
 */
export function useIsUnobstructed(loaderCovering: boolean): boolean {
  const { isOpen: connectModalOpen } = useConnectModal();
  const { isModalOpen: transactionModalOpen } = useTransaction();
  const anotherModalOpen = useIsAnotherModalOpen();
  return !loaderCovering && !connectModalOpen && !transactionModalOpen && !anotherModalOpen;
}

/**
 * A request for a modal doesn't outlive its moment: it lapses if another modal
 * keeps it waiting (the wallet drawer it was made from takes 300ms to leave),
 * or opens over it. Otherwise it would come up later, unasked. `clear` must be
 * stable.
 */
export function useRequestLapse(isRequested: boolean, isRequestClear: boolean, clear: () => void) {
  const wasShown = useRef(false);
  useEffect(() => {
    if (!isRequested) {
      wasShown.current = false;
      return;
    }
    if (isRequestClear) {
      wasShown.current = true;
      return;
    }
    if (wasShown.current) {
      clear();
      return;
    }
    const id = setTimeout(clear, REQUEST_WAIT_MS);
    return () => clearTimeout(id);
  }, [isRequested, isRequestClear, clear]);
  // Unmounting drops a pending request with it.
  useEffect(() => clear, [clear]);
}
