import { browser } from '@wdio/globals';
import { getAddress, isAddress, parseUnits, type Address } from 'viem';
import {
  getEarned,
  getTokenBalance,
  getUrnAddress,
  getUrnDebt,
  getUrnFarm,
  getUrnInkArt,
  getUrnVoteDelegate,
  latestUrnIndex,
  mintFarmReward,
  stageLiquidatedUrn,
  LOCKSTAKE_CLIPPER,
  SKY_FARM,
  SKY_TOKEN,
  STAKE_ILK_SUBGRAPH,
  USDS_FARM,
  USDS_TOKEN,
  type StagedLiquidation
} from '@/test/e2e/utils/stakeOnChain';
import { APPIUM_TEST_ACCOUNT_KEY } from '@/test/e2e/utils/testWallets';
import { StakePage } from '../pages/StakePage';

// The same on-chain stake cases as the Playwright suite. Success copy is not
// the oracle: every write is checked on the vat, the farms, and the wallet.
// The liquidation case warps the fork clock, so it stays last.

const WAD = 10n ** 18n;
const ZERO = '0x0000000000000000000000000000000000000000';
const BORROW_SPEC_SKY = '25000000';
const STABILITY_FEE_SLACK = parseUnits('1000', 18);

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

const latestUrn = async (account: Address) => {
  const urnIndex = await onChain(() => latestUrnIndex(account));
  const urn = await onChain(() => getUrnAddress(account, BigInt(urnIndex)));
  return { urnIndex, urn };
};

const eq = (actual: bigint, expected: bigint, label: string) => {
  if (actual !== expected) throw new Error(`${label}: expected ${expected}, got ${actual}`);
};

const below = (actual: bigint, limit: bigint, label: string) => {
  if (actual >= limit) throw new Error(`${label}: expected below ${limit}, got ${actual}`);
};

const atLeast = (actual: bigint, floor: bigint, label: string) => {
  if (actual < floor) throw new Error(`${label}: expected at least ${floor}, got ${actual}`);
};

const barkUrn = (staged: StagedLiquidation) => [
  {
    index: Number(staged.urnIndex),
    skyLocked: staged.residualInk.toString(),
    usdsDebt: '0',
    barks: [
      {
        id: `${staged.bark.clipperId}-lsev2`,
        ilk: STAKE_ILK_SUBGRAPH,
        clip: LOCKSTAKE_CLIPPER.toLowerCase(),
        clipperId: staged.bark.clipperId,
        ink: staged.bark.ink,
        art: staged.bark.art,
        due: staged.bark.due,
        blockTimestamp: String(staged.bark.blockTimestamp),
        transactionHash: staged.bark.transactionHash
      }
    ],
    locks: [{ blockTimestamp: String(staged.bark.blockTimestamp - 86400) }],
    frees: [],
    draws: [{ blockTimestamp: String(staged.bark.blockTimestamp - 86400) }],
    wipes: []
  }
];

const start = async () => {
  const stake = new StakePage();
  await stake.publishIndexer();
  await stake.gotoConnected();
  return stake;
};

describe('Stake on-chain', () => {
  it('smoke: destination shell renders both tabs with live engine reads', async () => {
    const stake = await start();
    await stake.expectDestinationShell();
    await stake.expectOverview();
  });

  it('smoke: flow deep links mount the takeover and reject junk urn indexes', async () => {
    const stake = await start();
    await stake.deepLink('flow=open');
    await stake.expectTakeover();
    await stake.expectStakeAmount('');
    await stake.expectJunkUrnIgnored();
  });

  it('open + borrow + delegate multicall lands ink, art, farm and delegate on-chain', async () => {
    const stake = await start();
    await stake.openPosition({ sky: BORROW_SPEC_SKY, usds: '38000', delegate: true });

    const { urnIndex, urn } = await latestUrn(await claimedAccount());
    const { ink } = await onChain(() => getUrnInkArt(urn));
    eq(ink, parseUnits(BORROW_SPEC_SKY, 18), 'Locked SKY');

    const debt = await onChain(() => getUrnDebt(urn));
    atLeast(debt, parseUnits('38000', 18), 'Borrowed USDS');
    below(debt, parseUnits('38000', 18) + STABILITY_FEE_SLACK, 'Borrowed USDS');

    const farm = await onChain(() => getUrnFarm(urn));
    if (farm.toLowerCase() !== SKY_FARM.toLowerCase()) {
      throw new Error(`Reward farm was ${farm}`);
    }
    const delegate = await onChain(() => getUrnVoteDelegate(urn));
    if (delegate.toLowerCase() === ZERO) throw new Error('Vote delegate was unset');

    await stake.gotoManage(urnIndex);
    await stake.expectDelegate(true);
  });

  it('stake more and withdraw move vat ink by the exact staged amounts', async () => {
    const stake = await start();
    await stake.openPosition({ sky: '2000000' });
    const account = await claimedAccount();
    const { urnIndex, urn } = await latestUrn(account);
    const opened = await onChain(() => getUrnInkArt(urn));
    eq(opened.ink, parseUnits('2000000', 18), 'Opened SKY');

    await stake.openManage(urnIndex);
    await stake.fillManageStake('500000');
    await stake.confirmManage();
    const staked = await onChain(() => getUrnInkArt(urn));
    eq(staked.ink, parseUnits('2500000', 18), 'SKY after staking more');

    const skyBefore = await onChain(() => getTokenBalance(SKY_TOKEN, account));
    await stake.openManage(urnIndex);
    await stake.withdrawMode();
    await stake.fillManageStake('1000000');
    await stake.confirmManage();

    const withdrawn = await onChain(() => getUrnInkArt(urn));
    eq(withdrawn.ink, parseUnits('1500000', 18), 'SKY after withdraw');
    const skyDelta = (await onChain(() => getTokenBalance(SKY_TOKEN, account))) - skyBefore;
    atLeast(skyDelta, parseUnits('800000', 18), 'SKY returned to the wallet');
    if (skyDelta > parseUnits('1000000', 18)) {
      throw new Error(`SKY returned to the wallet: expected at most 1000000 wad, got ${skyDelta}`);
    }
  });

  it('borrow more, dust-gap repay guard, then wipe-all clears art on-chain', async () => {
    const stake = await start();
    await stake.openPosition({ sky: BORROW_SPEC_SKY, usds: '38000' });
    const account = await claimedAccount();
    const { urnIndex, urn } = await latestUrn(account);
    const debtBeforeBorrowMore = await onChain(() => getUrnDebt(urn));
    const borrowMore = parseUnits('5000', 18);

    await stake.openManage(urnIndex);
    await stake.fillManageBorrow('5000');
    await stake.confirmManage();
    const debt = await onChain(() => getUrnDebt(urn));
    atLeast(debt, debtBeforeBorrowMore + borrowMore, 'Debt after borrowing more');
    below(debt, debtBeforeBorrowMore + borrowMore + STABILITY_FEE_SLACK, 'Debt after borrowing more');

    await stake.openManage(urnIndex);
    await stake.repayMode();
    await stake.fillManageBorrow('20000');
    await stake.expectDustGap();

    const usdsBefore = await onChain(() => getTokenBalance(USDS_TOKEN, account));
    await stake.repayMax();
    await stake.confirmManage();

    const cleared = await onChain(() => getUrnInkArt(urn));
    eq(cleared.art, 0n, 'Debt after wipe-all');
    const usdsSpent = usdsBefore - (await onChain(() => getTokenBalance(USDS_TOKEN, account)));
    atLeast(usdsSpent, debt, 'USDS spent to wipe the debt');
  });

  it('mixed flow: withdraw + borrow in one bundle moves ink down and art up together', async () => {
    const stake = await start();
    await stake.openPosition({ sky: BORROW_SPEC_SKY });
    const account = await claimedAccount();
    const { urnIndex, urn } = await latestUrn(account);
    const opened = await onChain(() => getUrnInkArt(urn));
    eq(opened.ink, parseUnits(BORROW_SPEC_SKY, 18), 'Opened SKY');

    await stake.openManage(urnIndex);
    await stake.withdrawMode();
    await stake.fillManageStake('400000');
    await stake.enableManageBorrow();
    await stake.fillManageBorrow('31000');

    const usdsBefore = await onChain(() => getTokenBalance(USDS_TOKEN, account));
    await stake.confirmManage();

    const { ink } = await onChain(() => getUrnInkArt(urn));
    eq(ink, parseUnits('24600000', 18), 'SKY after the mixed withdraw');
    const borrowWad = parseUnits('31000', 18);
    const debt = await onChain(() => getUrnDebt(urn));
    atLeast(debt, borrowWad, 'Debt after the mixed borrow');
    below(debt, borrowWad + STABILITY_FEE_SLACK, 'Debt after the mixed borrow');
    eq(
      (await onChain(() => getTokenBalance(USDS_TOKEN, account))) - usdsBefore,
      parseUnits('31000', 18),
      'USDS received'
    );
  });

  it('mixed flow: supply + repay in one bundle moves ink up and art down together', async () => {
    const stake = await start();
    await stake.openPosition({ sky: BORROW_SPEC_SKY, usds: '38000' });
    const account = await claimedAccount();
    const { urnIndex, urn } = await latestUrn(account);
    const debtBeforeMixed = await onChain(() => getUrnDebt(urn));
    const repayWad = parseUnits('7000', 18);

    await stake.openManage(urnIndex);
    await stake.fillManageStake('200000');
    await stake.repayMode();
    await stake.fillManageBorrow('7000');

    const usdsBefore = await onChain(() => getTokenBalance(USDS_TOKEN, account));
    await stake.confirmManage();

    const { ink } = await onChain(() => getUrnInkArt(urn));
    eq(ink, parseUnits('25200000', 18), 'SKY after the mixed supply');
    const debt = await onChain(() => getUrnDebt(urn));
    atLeast(debt, debtBeforeMixed - repayWad, 'Debt after the mixed repay');
    below(debt, debtBeforeMixed - repayWad + STABILITY_FEE_SLACK, 'Debt after the mixed repay');
    eq(usdsBefore - (await onChain(() => getTokenBalance(USDS_TOKEN, account))), repayWad, 'USDS repaid');
  });

  it('delegate change rewires the urn vote delegate on-chain', async () => {
    const stake = await start();
    await stake.openPosition({ sky: '2400000', delegate: true });
    const { urnIndex, urn } = await latestUrn(await claimedAccount());
    const delegateBefore = await onChain(() => getUrnVoteDelegate(urn));
    if (delegateBefore.toLowerCase() === ZERO) throw new Error('Vote delegate was unset');

    await stake.gotoManage(urnIndex);
    await stake.changeDelegate();

    const delegateAfter = await onChain(() => getUrnVoteDelegate(urn));
    if (delegateAfter.toLowerCase() === ZERO) throw new Error('Vote delegate was cleared');
    if (delegateAfter.toLowerCase() === delegateBefore.toLowerCase()) {
      throw new Error('Vote delegate did not change');
    }
  });

  it('claim pays rewards out and claim & restake locks them back into the urn', async () => {
    const stake = await start();
    await stake.openPosition({ sky: '2000000' });
    const account = await claimedAccount();
    const { urnIndex, urn } = await latestUrn(account);

    await onChain(() => mintFarmReward(SKY_FARM, urn, parseUnits('31.4', 18)));
    await onChain(() => mintFarmReward(USDS_FARM, urn, parseUnits('22.9', 18)));
    await stake.reloadConnected();

    const usdsBefore = await onChain(() => getTokenBalance(USDS_TOKEN, account));
    const skyWalletBefore = await onChain(() => getTokenBalance(SKY_TOKEN, account));
    await stake.gotoManage(urnIndex);
    await stake.openClaim();
    await stake.claimRewards();

    eq(await onChain(() => getEarned(USDS_FARM, urn)), 0n, 'USDS rewards left on the farm');
    eq(
      (await onChain(() => getTokenBalance(USDS_TOKEN, account))) - usdsBefore,
      parseUnits('22.9', 18),
      'USDS claimed'
    );
    below(await onChain(() => getEarned(SKY_FARM, urn)), WAD, 'SKY rewards left on the farm');
    atLeast(
      (await onChain(() => getTokenBalance(SKY_TOKEN, account))) - skyWalletBefore,
      parseUnits('31.4', 18),
      'SKY claimed'
    );

    await onChain(() => mintFarmReward(SKY_FARM, urn, parseUnits('31.4', 18)));
    const { ink: inkBefore } = await onChain(() => getUrnInkArt(urn));
    const skyBefore = await onChain(() => getTokenBalance(SKY_TOKEN, account));
    await stake.gotoManage(urnIndex);
    await stake.openClaim();
    await stake.claimAndRestake();

    below(await onChain(() => getEarned(SKY_FARM, urn)), WAD, 'SKY rewards left after restake');
    const inkDelta = (await onChain(() => getUrnInkArt(urn))).ink - inkBefore;
    atLeast(inkDelta, parseUnits('31.4', 18), 'SKY restaked into the urn');
    const walletDrift = (await onChain(() => getTokenBalance(SKY_TOKEN, account))) - skyBefore;
    if (walletDrift <= -WAD || walletDrift >= WAD) {
      throw new Error(`Restaked SKY moved the wallet by ${walletDrift}`);
    }
  });

  it('liquidation recovery bundle claims rewards and frees the refunded SKY', async () => {
    const stake = await start();
    const account = await claimedAccount();
    const staged = await onChain(() => stageLiquidatedUrn(account));
    if (staged.residualInk <= 0n) throw new Error('Liquidation left no SKY in the urn');
    await onChain(() => mintFarmReward(USDS_FARM, staged.urn, parseUnits('10', 18)));
    await onChain(() => mintFarmReward(SKY_FARM, staged.urn, parseUnits('5', 18)));

    await stake.reloadConnected(barkUrn(staged));
    await stake.deepLink(`flow=manage&urn_index=${staged.urnIndex}`);
    await stake.expectPostMortem();

    const usdsBefore = await onChain(() => getTokenBalance(USDS_TOKEN, account));
    const skyBefore = await onChain(() => getTokenBalance(SKY_TOKEN, account));
    await stake.claimRecovery();

    const { ink, art } = await onChain(() => getUrnInkArt(staged.urn));
    eq(ink, 0n, 'SKY left in the liquidated urn');
    eq(art, 0n, 'Debt left in the liquidated urn');
    eq(await onChain(() => getEarned(USDS_FARM, staged.urn)), 0n, 'USDS rewards left after recovery');
    eq(await onChain(() => getEarned(SKY_FARM, staged.urn)), 0n, 'SKY rewards left after recovery');
    eq(
      (await onChain(() => getTokenBalance(USDS_TOKEN, account))) - usdsBefore,
      parseUnits('10', 18),
      'USDS recovered'
    );
    const skyDelta = (await onChain(() => getTokenBalance(SKY_TOKEN, account))) - skyBefore;
    if (skyDelta <= 0n) throw new Error('Recovery did not return SKY to the wallet');
  });
});
