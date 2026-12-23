import type { ReactNode } from 'react';

/** Shared by every network toast so a new switch replaces the one on screen. */
export const NETWORK_TOAST_ID = 'network-change-toast';
export const CONNECT_TOAST_ID = 'wallet-connect-toast';

/** How long a one-line status toast stays up. */
export const STATUS_TOAST_DURATION = 4000;
/** The connect toast shows no sooner than this after the wallet connects. */
export const CONNECT_TOAST_DELAY_MS = 350;
/** On connect, the network toast follows the connect toast by this much. */
export const STACK_STAGGER_MS = 600;
/**
 * How long a network toast waits for the connect toast. Which connect toast
 * applies depends on the wallet's positions, and a slow read must not keep the
 * network change unannounced.
 */
export const NETWORK_HOLD_CAP_MS = 3000;

export type StatusToastContent = {
  title: string;
  icon: ReactNode;
  /** Defaults to STATUS_TOAST_DURATION. */
  duration?: number;
  /** A sentence too long for one line: the toast takes the standard width and wraps. */
  wraps?: boolean;
};

export type StatusToastQueueDeps = {
  show: (id: string, content: StatusToastContent, options: { hidden: boolean; onClose: () => void }) => void;
  /** Keeps the stack expanded, so two toasts are both readable, until the returned release runs. */
  holdExpanded: () => () => void;
  /** The app loader's cover is up: the toast stack is hidden, a toast shown now is never seen. */
  isCovered: () => boolean;
  /** Calls back once when the cover lifts. Returns a cancel. */
  onUncovered: (callback: () => void) => () => void;
};

type ConnectGate = {
  /** The connect toast to show, once it is known. */
  content?: StatusToastContent;
  /** CONNECT_TOAST_DELAY_MS has passed. */
  isDue: boolean;
  /** A network toast waits behind this gate. */
  holdsNetwork: boolean;
  timers: ReturnType<typeof setTimeout>[];
};

/**
 * Orders the wallet-connect toast and the network toast (APP-742, Figma
 * 5388:21187). A wallet that connects from another network raises both: the
 * connect toast shows first, at the bottom, and the network toast joins above
 * it STACK_STAGGER_MS later, both fully visible, each up for the same time so
 * they leave in the order they came.
 *
 * Sonner puts the newest toast at the bottom and piles the older ones behind
 * it, the reverse of that. So the network toast is created first, hidden, to
 * take the upper slot, and is revealed in place after the stagger, while the
 * stack is held expanded for as long as both are up.
 *
 * Outside a connect, a network toast goes straight through. Everything waits
 * for the app loader's cover to lift.
 */
export function createStatusToastQueue(deps: StatusToastQueueDeps) {
  let gate: ConnectGate | null = null;
  let pendingNetwork: StatusToastContent | null = null;
  /** The network toast created hidden, until its reveal. */
  let hiddenNetwork: StatusToastContent | null = null;
  let revealTimer: ReturnType<typeof setTimeout> | null = null;
  let stopWatchingCover: (() => void) | null = null;
  const onScreen = new Set<string>();
  let releaseExpanded: (() => void) | null = null;

  const syncExpanded = () => {
    const both = onScreen.has(NETWORK_TOAST_ID) && onScreen.has(CONNECT_TOAST_ID);
    if (both && !releaseExpanded) releaseExpanded = deps.holdExpanded();
    if (!both && releaseExpanded) {
      releaseExpanded();
      releaseExpanded = null;
    }
  };

  const clearReveal = () => {
    if (revealTimer) clearTimeout(revealTimer);
    revealTimer = null;
    hiddenNetwork = null;
  };

  const emit = (id: string, content: StatusToastContent, hidden = false) => {
    onScreen.add(id);
    syncExpanded();
    deps.show(id, content, {
      hidden,
      onClose: () => {
        onScreen.delete(id);
        if (id === NETWORK_TOAST_ID) clearReveal();
        syncExpanded();
      }
    });
  };

  const closeGate = () => {
    gate?.timers.forEach(clearTimeout);
    gate = null;
  };

  const flush = () => {
    if (deps.isCovered()) {
      stopWatchingCover ??= deps.onUncovered(() => {
        stopWatchingCover = null;
        flush();
      });
      return;
    }

    if (gate?.content && gate.isDue) {
      const connect = gate.content;
      closeGate();
      if (pendingNetwork && !onScreen.has(NETWORK_TOAST_ID)) {
        hiddenNetwork = pendingNetwork;
        pendingNetwork = null;
        emit(NETWORK_TOAST_ID, hiddenNetwork, true);
        emit(CONNECT_TOAST_ID, connect);
        revealTimer = setTimeout(() => {
          const network = hiddenNetwork;
          clearReveal();
          if (network) emit(NETWORK_TOAST_ID, network);
        }, STACK_STAGGER_MS);
        return;
      }
      emit(CONNECT_TOAST_ID, connect);
    }

    if (!pendingNetwork || gate?.holdsNetwork) return;
    const network = pendingNetwork;
    pendingNetwork = null;
    // A change during the stagger replaces what the reveal will show.
    if (hiddenNetwork) hiddenNetwork = network;
    else emit(NETWORK_TOAST_ID, network);
  };

  return {
    /** Announce a network change: now, or behind a connect toast that is still being decided. */
    network(content: StatusToastContent) {
      pendingNetwork = content;
      flush();
    },
    /** Drop a network toast that has not been shown yet. */
    cancelNetwork() {
      pendingNetwork = null;
    },
    /** The user connected a wallet: network toasts wait for `connectSettled`, up to the cap. */
    connectStarted() {
      closeGate();
      const opened: ConnectGate = { isDue: false, holdsNetwork: true, timers: [] };
      opened.timers.push(
        setTimeout(() => {
          opened.isDue = true;
          flush();
        }, CONNECT_TOAST_DELAY_MS),
        setTimeout(() => {
          opened.holdsNetwork = false;
          flush();
        }, NETWORK_HOLD_CAP_MS)
      );
      gate = opened;
    },
    /** The connect toast to show, or null when there is none to show. */
    connectSettled(content: StatusToastContent | null) {
      if (!gate) return;
      if (content) gate.content = content;
      else closeGate();
      flush();
    },
    reset() {
      closeGate();
      clearReveal();
      stopWatchingCover?.();
      stopWatchingCover = null;
      pendingNetwork = null;
      onScreen.clear();
      syncExpanded();
    }
  };
}

export type StatusToastQueue = ReturnType<typeof createStatusToastQueue>;
