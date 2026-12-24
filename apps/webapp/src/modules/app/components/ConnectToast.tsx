import { useEffect, useEffectEvent, useState } from 'react';
import { useConnectionEffect } from 'wagmi';
import { t } from '@lingui/core/macro';
import { useEarnMarketplace } from '@/hooks/earn/useEarnMarketplace';
import { NoResults } from '@/modules/icons';
import { useSupplyAccess } from '@/modules/portfolio/hooks/useSupplyAccess';
import { useConnectedContext } from '@/modules/ui/context/ConnectedContext';
import { statusToasts } from '../toasts/statusToasts';

/** Positions not read this long after the wallet is in: say nothing. */
export const CONNECT_TOAST_POSITIONS_CAP_MS = 10_000;

export type ConnectToastKind = 'withdraw-only' | 'view-only';

/**
 * Which connect toast a restricted wallet gets: `pending` while its positions
 * are still being read, `none` when they can't be. A wallet that may hold a
 * position is never told "view only".
 */
export function connectToastKind({
  hasPosition,
  isPositionsError
}: {
  /** From `useEarnMarketplace`: undefined while unknown, which is never "no position". */
  hasPosition: boolean | undefined;
  isPositionsError: boolean;
}): ConnectToastKind | 'pending' | 'none' {
  if (hasPosition) return 'withdraw-only';
  if (hasPosition === false) return 'view-only';
  return isPositionsError ? 'none' : 'pending';
}

const connectToastContent = (kind: ConnectToastKind) =>
  kind === 'withdraw-only'
    ? {
        title: t`Wallet connected. Earn is withdraw only`,
        icon: <img src="/illustrations/illustration-savings-1.png" alt="" className="size-8 object-contain" />
      }
    : {
        title: t`Wallet connected. Earn is view only`,
        icon: <NoResults className="size-8" aria-hidden />
      };

/** Reads the wallet's Earn positions and settles the connect toast once. */
function ConnectToastDecision({ onSettled }: { onSettled: () => void }) {
  const { hasPosition, isPositionsError } = useEarnMarketplace();
  const kind = connectToastKind({ hasPosition, isPositionsError });

  const settle = useEffectEvent((settled: ConnectToastKind | 'none') => {
    statusToasts.connectSettled(settled === 'none' ? null : connectToastContent(settled));
    onSettled();
  });

  useEffect(() => {
    if (kind !== 'pending') settle(kind);
  }, [kind]);

  useEffect(() => {
    const cap = setTimeout(() => settle('none'), CONNECT_TOAST_POSITIONS_CAP_MS);
    return () => clearTimeout(cap);
  }, []);

  return null;
}

/**
 * Tells a user whose region takes no new Earn supply what their wallet can do
 * there, when they connect it (APP-742; Figma 5388:21124 withdraw only,
 * 5388:21158 view only). Only for a connection the user makes: a saved one
 * restored on reload says nothing. Mount once per shell.
 */
export function ConnectToast() {
  // The connection being decided: a new object per connect, so each one is settled.
  const [connection, setConnection] = useState<object | null>(null);
  const { earnAccess } = useSupplyAccess();
  const { isConnectedAndAcceptedTerms } = useConnectedContext();

  useConnectionEffect({
    onConnect: ({ isReconnected }) => {
      // The event, not the state: wagmi's silent reconnect on every refresh
      // must never read as "the user just connected".
      if (isReconnected) return;
      setConnection({});
      statusToasts.connectStarted();
    },
    onDisconnect: () => {
      setConnection(null);
      statusToasts.connectSettled(null);
    }
  });

  // An open region has nothing to say: let a waiting network toast through.
  useEffect(() => {
    if (connection && earnAccess === 'open') statusToasts.connectSettled(null);
  }, [connection, earnAccess]);

  // The positions are read only here, for a restricted user who has just
  // connected: the marketplace is too much to mount on every page for everyone.
  if (!connection || earnAccess !== 'restricted' || !isConnectedAndAcceptedTerms) return null;
  return <ConnectToastDecision onSettled={() => setConnection(null)} />;
}
