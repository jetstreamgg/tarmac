import { browser } from '@wdio/globals';
import { getAddress, isAddress, parseUnits, type Address } from 'viem';
import { getUrnAddress, getUrnDebt, latestUrnIndex } from '@/test/e2e/utils/stakeOnChain';
import { APPIUM_TEST_ACCOUNT_KEY } from '@/test/e2e/utils/testWallets';
import { StakePage } from '../pages/StakePage';

// Stake on Ethereum. The same cases as the Playwright suite, on the device.
// The positions table cannot see fork urns, so a position is opened and then
// read through the manage deep link. Borrowed USDS is checked on the vat.

const BORROW_SPEC_SKY = '25000000';

const claimedAccount = async (): Promise<Address> => {
  const account = await browser.execute(
    (key: string) => sessionStorage.getItem(key),
    APPIUM_TEST_ACCOUNT_KEY
  );
  if (!account || !isAddress(account)) throw new Error('No claimed account');
  return getAddress(account);
};

const onChain = async <T>(read: () => Promise<T>): Promise<T> => {
  try {
    return await read();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(message.replace(/https?:\/\/\S+/g, 'the fork'), { cause: error });
  }
};

describe('Stake', () => {
  it('destination shell renders tabs with the empty positions state', async () => {
    const stake = new StakePage();
    await stake.gotoConnected();
    await stake.expectDestinationShell();
  });

  it('opens a stake + borrow + delegate position through the takeover', async () => {
    const stake = new StakePage();
    await stake.gotoConnected();
    await stake.openPosition({ sky: BORROW_SPEC_SKY, usds: '38000', delegate: true });

    await stake.gotoManage(0);
    await stake.expectStaked('25,000,000');
    await stake.expectDelegate(true);
  });

  it('opens a stake-only position from the empty-state CTA', async () => {
    const stake = new StakePage();
    await stake.gotoConnected();
    await stake.openFromEmptyState();
    await stake.fillStake('2400000');
    await stake.confirmOpen();

    await stake.gotoManage(0);
    await stake.expectStaked('2,400,000');
    await stake.expectDelegate(false);
  });

  it('borrows more against an existing position through the manage sheet', async () => {
    const stake = new StakePage();
    await stake.gotoConnected();
    await stake.openPosition({ sky: BORROW_SPEC_SKY, usds: '30000' });

    const account = await claimedAccount();
    const urnIndex = await onChain(() => latestUrnIndex(account));
    const urn = await onChain(() => getUrnAddress(account, BigInt(urnIndex)));
    const initialDebt = await onChain(() => getUrnDebt(urn));
    const minDebt = parseUnits('30000', 18);
    const maxDebt = parseUnits('30100', 18);
    if (initialDebt < minDebt || initialDebt >= maxDebt) {
      throw new Error(`Initial debt was ${initialDebt}`);
    }

    await stake.openManage(urnIndex);
    await stake.expectBorrowMode();
    await stake.fillManageBorrow('5000');
    await stake.confirmManage();

    const borrowMore = parseUnits('5000', 18);
    const debt = await onChain(() => getUrnDebt(urn));
    if (debt < initialDebt + borrowMore || debt >= initialDebt + borrowMore + parseUnits('1000', 18)) {
      throw new Error(`Debt was ${debt}`);
    }

    await stake.gotoManage(urnIndex);
    await stake.expectManageEntry();
  });

  it('risk slider two-way sync in the takeover borrow card', async () => {
    const stake = new StakePage();
    await stake.gotoConnected();
    await stake.deepLink('flow=open');
    await stake.expectTakeover();
    await stake.fillStake(BORROW_SPEC_SKY);
    await stake.enableBorrow();
    await stake.fillBorrow('20000');
    await stake.expectSliderFollows('40000');
    await stake.expectRiskPill();
  });

  it('honors stake deep-link params and ignores the retired legacy ones', async () => {
    const stake = new StakePage();
    await stake.gotoConnected();
    await stake.deepLink('flow=open&input_amount=123&linked_action=nope&reward=0x0');
    await stake.expectStakeAmount('');

    await stake.openPosition({ sky: '2400000' });
    await stake.deepLink('flow=manage&urn_index=0&stake_tab=free');
    await stake.expectManageTakeover();
    await stake.expectWithdrawAndRepay();
  });
});
