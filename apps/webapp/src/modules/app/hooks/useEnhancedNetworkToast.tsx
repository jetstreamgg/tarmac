import { useCallback, useEffect, useRef } from 'react';
import { t } from '@lingui/core/macro';
import { getChainIcon, isL2ChainId } from '@/utils';
import { Intent } from '@/lib/enums';
import { requiresMainnet } from '@/lib/widget-network-map';
import { statusToasts } from '../toasts/statusToasts';

interface NetworkToastProps {
  currentChain: { id: number; name: string };
  currentIntent?: Intent;
  previousIntent?: Intent;
  isAutoSwitch?: boolean;
}

const getWidgetName = (intent: Intent): string => {
  switch (intent) {
    case Intent.TRADE_INTENT:
      return 'Trade';
    case Intent.SAVINGS_INTENT:
      return 'Savings';
    case Intent.BALANCES_INTENT:
      return 'Balances';
    case Intent.UPGRADE_INTENT:
      return 'Upgrade';
    case Intent.REWARDS_INTENT:
      return 'Rewards';
    case Intent.STAKE_INTENT:
      return 'Stake';
    case Intent.EXPERT_INTENT:
      return 'stUSDS';
    case Intent.VAULTS_INTENT:
      return 'Vaults';
    case Intent.FIXED_INTENT:
      return 'Fixed Yield';
    case Intent.CONVERT_INTENT:
      return 'Convert';
    default:
      return 'this widget';
  }
};

/**
 * The network toast (Figma 5388:21187): one line, "Network changed to X" with
 * the network's icon. The one longer form explains a switch the app made to
 * reach a mainnet-only product; it keeps the standard width and wraps.
 *
 * `statusToasts` shows it: after the app loader's cover lifts, one at a time
 * (a newer change replaces the one waiting or on screen), and behind the
 * connect toast when the change comes with a wallet connecting.
 */
export function useEnhancedNetworkToast() {
  const toastTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // A toast still waiting (the debounce, the cover, a connect toast) is
  // dropped with the shell.
  useEffect(
    () => () => {
      if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
      statusToasts.cancelNetwork();
    },
    []
  );

  const showNetworkToast = useCallback(
    ({ currentChain, currentIntent, previousIntent, isAutoSwitch }: NetworkToastProps) => {
      // The app switched to mainnet for a mainnet-only product: say why.
      const explainsAutoSwitch =
        !!isAutoSwitch && !!currentIntent && requiresMainnet(currentIntent) && !isL2ChainId(currentChain.id);
      const networkName = currentChain.name;
      const title = explainsAutoSwitch
        ? `To access ${getWidgetName(currentIntent)}, you need to be on mainnet. We've switched your network automatically.`
        : t`Network changed to ${networkName}`;

      // Clear any existing timeout to prevent multiple toasts
      if (toastTimeoutRef.current) {
        clearTimeout(toastTimeoutRef.current);
      }

      toastTimeoutRef.current = setTimeout(
        () => {
          toastTimeoutRef.current = null;
          statusToasts.network({
            title,
            icon: getChainIcon(currentChain.id, 'size-8'),
            wraps: explainsAutoSwitch,
            // The explanation gets more time to read.
            duration: explainsAutoSwitch ? 8000 : undefined
          });
        },
        currentIntent === previousIntent ? 700 : 0
      );
    },
    []
  );

  return { showNetworkToast };
}
