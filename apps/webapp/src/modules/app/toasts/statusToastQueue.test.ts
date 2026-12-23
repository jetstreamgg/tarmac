import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CONNECT_TOAST_DELAY_MS,
  CONNECT_TOAST_ID,
  NETWORK_HOLD_CAP_MS,
  NETWORK_TOAST_ID,
  STACK_STAGGER_MS,
  createStatusToastQueue,
  type StatusToastContent
} from './statusToastQueue';

const network = (name: string): StatusToastContent => ({ title: `Network changed to ${name}`, icon: null });
const connect: StatusToastContent = { title: 'Wallet connected. Earn is withdraw only', icon: null };

function setup() {
  const shown: { id: string; title: string; hidden: boolean; at: number }[] = [];
  const closers = new Map<string, () => void>();
  const state = { covered: false, holds: 0, uncover: null as (() => void) | null };
  const start = Date.now();
  const queue = createStatusToastQueue({
    show: (id, content, { hidden, onClose }) => {
      shown.push({ id, title: content.title, hidden, at: Date.now() - start });
      closers.set(id, onClose);
    },
    holdExpanded: () => {
      state.holds += 1;
      return () => {
        state.holds -= 1;
      };
    },
    isCovered: () => state.covered,
    onUncovered: callback => {
      state.uncover = callback;
      return () => {
        state.uncover = null;
      };
    }
  });
  const liftCover = () => {
    state.covered = false;
    const callback = state.uncover;
    state.uncover = null;
    callback?.();
  };
  return { queue, shown, state, liftCover, close: (id: string) => closers.get(id)?.() };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('statusToastQueue', () => {
  it('shows a network toast at once when no wallet is connecting', () => {
    const { queue, shown, state } = setup();
    queue.network(network('Base'));
    expect(shown).toEqual([{ id: NETWORK_TOAST_ID, title: 'Network changed to Base', hidden: false, at: 0 }]);
    expect(state.holds).toBe(0);
  });

  it('on connect from another network: the connect toast first, the network toast above it after the stagger', () => {
    const { queue, shown, state } = setup();
    queue.connectStarted();
    queue.network(network('Base'));
    queue.connectSettled(connect);
    // Nothing before the connect delay.
    expect(shown).toEqual([]);

    vi.advanceTimersByTime(CONNECT_TOAST_DELAY_MS);
    // The network toast is created first, hidden: sonner stacks older toasts
    // above newer ones, so this is what puts it above the connect toast.
    expect(shown.map(({ id, hidden }) => ({ id, hidden }))).toEqual([
      { id: NETWORK_TOAST_ID, hidden: true },
      { id: CONNECT_TOAST_ID, hidden: false }
    ]);
    // Both fully visible, not piled.
    expect(state.holds).toBe(1);

    vi.advanceTimersByTime(STACK_STAGGER_MS - 1);
    expect(shown).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(shown[2]).toMatchObject({
      id: NETWORK_TOAST_ID,
      hidden: false,
      at: CONNECT_TOAST_DELAY_MS + STACK_STAGGER_MS
    });
  });

  it('lets the stack pile again once either toast of the pair has left', () => {
    const { queue, state, close } = setup();
    queue.connectStarted();
    queue.network(network('Base'));
    queue.connectSettled(connect);
    vi.advanceTimersByTime(CONNECT_TOAST_DELAY_MS + STACK_STAGGER_MS);
    expect(state.holds).toBe(1);

    close(CONNECT_TOAST_ID);
    expect(state.holds).toBe(0);
  });

  it('shows the connect toast alone when the wallet connects on the same network', () => {
    const { queue, shown, state } = setup();
    queue.connectStarted();
    queue.connectSettled(connect);
    vi.advanceTimersByTime(CONNECT_TOAST_DELAY_MS);
    expect(shown.map(({ id, hidden }) => ({ id, hidden }))).toEqual([
      { id: CONNECT_TOAST_ID, hidden: false }
    ]);
    expect(state.holds).toBe(0);
  });

  it('releases a held network toast when there is no connect toast to show', () => {
    const { queue, shown } = setup();
    queue.connectStarted();
    queue.network(network('Base'));
    expect(shown).toEqual([]);

    // Unrestricted region, or positions that could not be read.
    queue.connectSettled(null);
    expect(shown.map(({ id, hidden }) => ({ id, hidden }))).toEqual([
      { id: NETWORK_TOAST_ID, hidden: false }
    ]);
  });

  it('never holds the network toast past the cap, and still shows a late connect toast with it', () => {
    const { queue, shown, state } = setup();
    queue.connectStarted();
    queue.network(network('Base'));
    vi.advanceTimersByTime(NETWORK_HOLD_CAP_MS - 1);
    expect(shown).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(shown.map(({ id, hidden }) => ({ id, hidden }))).toEqual([
      { id: NETWORK_TOAST_ID, hidden: false }
    ]);

    // The positions load while the network toast is still up.
    queue.connectSettled(connect);
    expect(shown[1]).toMatchObject({ id: CONNECT_TOAST_ID, hidden: false });
    expect(state.holds).toBe(1);
  });

  it('a network change during the stagger replaces what is revealed', () => {
    const { queue, shown } = setup();
    queue.connectStarted();
    queue.network(network('Base'));
    queue.connectSettled(connect);
    vi.advanceTimersByTime(CONNECT_TOAST_DELAY_MS);
    queue.network(network('Arbitrum One'));
    expect(shown).toHaveLength(2);

    vi.advanceTimersByTime(STACK_STAGGER_MS);
    expect(shown[2]).toMatchObject({
      id: NETWORK_TOAST_ID,
      title: 'Network changed to Arbitrum One',
      hidden: false
    });
  });

  it('a later network change, with the connect toast gone, shows alone', () => {
    const { queue, shown, state, close } = setup();
    queue.connectStarted();
    queue.connectSettled(connect);
    vi.advanceTimersByTime(CONNECT_TOAST_DELAY_MS);
    close(CONNECT_TOAST_ID);

    queue.network(network('Base'));
    expect(shown[1]).toMatchObject({ id: NETWORK_TOAST_ID, hidden: false });
    expect(state.holds).toBe(0);
  });

  it('waits for the app loader cover, then shows the pair in order', () => {
    const { queue, shown, state, liftCover } = setup();
    state.covered = true;
    queue.connectStarted();
    queue.network(network('Base'));
    queue.connectSettled(connect);
    vi.advanceTimersByTime(NETWORK_HOLD_CAP_MS + 1000);
    expect(shown).toEqual([]);

    liftCover();
    expect(shown.map(({ id, hidden }) => ({ id, hidden }))).toEqual([
      { id: NETWORK_TOAST_ID, hidden: true },
      { id: CONNECT_TOAST_ID, hidden: false }
    ]);
  });

  it('a second network change under the cover supersedes the queued one', () => {
    const { queue, shown, state, liftCover } = setup();
    state.covered = true;
    queue.network(network('Ethereum'));
    queue.network(network('Base'));
    liftCover();
    expect(shown.map(toast => toast.title)).toEqual(['Network changed to Base']);
  });

  it('a cancelled network toast is not shown at reveal', () => {
    const { queue, shown, state, liftCover } = setup();
    state.covered = true;
    queue.network(network('Base'));
    queue.cancelNetwork();
    liftCover();
    expect(shown).toEqual([]);
  });

  it('a network toast closed during the stagger is not brought back', () => {
    const { queue, shown, close } = setup();
    queue.connectStarted();
    queue.network(network('Base'));
    queue.connectSettled(connect);
    vi.advanceTimersByTime(CONNECT_TOAST_DELAY_MS);
    close(NETWORK_TOAST_ID);
    vi.advanceTimersByTime(STACK_STAGGER_MS);
    expect(shown).toHaveLength(2);
  });
});
