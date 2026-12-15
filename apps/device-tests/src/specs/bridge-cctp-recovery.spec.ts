import { browser } from '@wdio/globals';
import {
  concat,
  createPublicClient,
  erc20Abi,
  getAddress,
  http,
  isAddress,
  isAddressEqual,
  keccak256,
  numberToHex,
  parseUnits,
  toFunctionSelector,
  type Address,
  type Hash
} from 'viem';
import {
  L1_USDC,
  MESSAGE_TRANSMITTER_V2,
  TOKEN_MESSENGER_V2,
  USDS_PSM_WRAPPER,
  cctpL2Contracts
} from '@/modules/bridge/adapters/cctp/contracts';
import { receiveCctpMessage } from '@/test/e2e/utils/cctpAttester';
import {
  attestationThreshold,
  attestedCopy,
  signAsTestAttesters,
  testAttester
} from '@/test/e2e/utils/cctpTestAttesters';
import { sentMessages } from '@/modules/bridge/adapters/cctp/message';
import { NetworkName } from '@/test/e2e/utils/constants';
import { getRpcUrlFromFile } from '@/test/e2e/utils/getRpcUrlFromFile';
import { accountPool } from '@/test/e2e/utils/accountPoolManager';
import { setErc20Balance } from '@/test/e2e/utils/setBalance';
import { l1AccountState } from '@/test/e2e/utils/bridgeRelay';
import { APPIUM_TEST_ACCOUNT_KEY } from '@/test/e2e/utils/testWallets';
import { keepPendingBridgesOnLoad, awaitDepositTxHash } from '../pendingStore';
import { BridgePage, type CctpSource } from '../pages/BridgePage';
import {
  clearSent,
  countLogsIncluding,
  countReceipts,
  failFetchesIncluding,
  failUrlHitCount,
  holdReceiptsTo,
  logHitCount,
  receiptsAfterFirstLog,
  resetRpcShim,
  sentTransactions,
  setBlockTimestampShift,
  setEmptyLogs,
  setNullReceipts,
  setSendRules,
  swallowedSendHashes
} from '../pageRpc';

// APP-614 recovery: every way a CCTP bridge to Ethereum can stall still ends with the
// funds claimable, or delivered, from this app. Fork Iris signs the burn. Circle is not stubbed.

const AMOUNT = '2';
const DELIVERED = parseUnits(AMOUNT, 18);
const SOURCE: CctpSource = { chainName: 'Tenderly Base', sourceLabel: 'Base', network: 'base' };
const PSM3 = getAddress(cctpL2Contracts('base').psm3);
const DEPOSIT_FOR_BURN = toFunctionSelector(
  'depositForBurn(uint256,uint32,bytes32,address,bytes32,uint256,uint32)'
);
const REJECTED = { action: 'error' as const, code: 4001, message: 'User rejected the request.' };

const sanitize = (error: unknown): never => {
  const message = error instanceof Error ? error.message : String(error);
  throw new Error(message.replace(/https?:\/\/\S+/g, 'the fork'), { cause: error });
};

const forkUrl = async (network: NetworkName) => {
  try {
    return await getRpcUrlFromFile(network);
  } catch (error) {
    return sanitize(error);
  }
};

const currentAccount = async (): Promise<Address> => {
  const account = await browser.execute(
    (key: string) => sessionStorage.getItem(key),
    APPIUM_TEST_ACCOUNT_KEY
  );
  if (!account || !isAddress(account)) throw new Error('No claimed account');
  return getAddress(account);
};

const useAccount = (account: Address) =>
  browser.execute(
    (key: string, value: string) => sessionStorage.setItem(key, value),
    APPIUM_TEST_ACCOUNT_KEY,
    account
  );

const storageEntries = (prefix: string) =>
  browser.execute(
    (start: string) => Object.entries(localStorage).filter(([key]) => key.startsWith(start)),
    prefix
  );

const l1UsdcBalance = async (account: Address) => {
  try {
    const l1 = createPublicClient({ transport: http(await getRpcUrlFromFile(NetworkName.mainnet)) });
    return await l1.readContract({
      address: L1_USDC,
      abi: erc20Abi,
      functionName: 'balanceOf',
      args: [account]
    });
  } catch (error) {
    return sanitize(error);
  }
};

/** The page re-reads a null receipt only when Ethereum mines another block. */
const mineEthereumBlock = async () => {
  try {
    const l1 = createPublicClient({ transport: http(await forkUrl(NetworkName.mainnet)) });
    const from = testAttester(0);
    const hash = (await l1.request({
      method: 'eth_sendTransaction',
      params: [{ from, to: from, value: '0x0', gas: '0x5208', gasPrice: '0x0' }]
    } as never)) as Hash;
    const receipt = await l1.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') throw new Error('The fork did not mine a block');
  } catch (error) {
    return sanitize(error);
  }
};

/** The message Fork Iris already gave the page, received by someone else. */
const receiveForkIrisMessage = async (txHash: Hash) => {
  try {
    const l2 = createPublicClient({ transport: http(await forkUrl(NetworkName.base)) });
    const l1 = createPublicClient({ transport: http(await forkUrl(NetworkName.mainnet)) });
    const receipt = await l2.getTransactionReceipt({ hash: txHash });
    const sent = sentMessages(receipt.logs);
    if (sent.length !== 1) throw new Error(`Expected one MessageSent, found ${sent.length}`);
    const message = attestedCopy(sent[0].message, keccak256(concat([txHash, numberToHex(0, { size: 32 })])));
    const attestation = await signAsTestAttesters(message, await attestationThreshold(l1));
    await receiveCctpMessage({ message, attestation });
  } catch (error) {
    return sanitize(error);
  }
};

/**
 * The others-claim scan drops a mint that looks older than the burn. Fork clocks drift, so Ethereum's
 * timestamps move forward for the page until a mint reads as after this burn.
 */
const alignEthereumClock = async (txHash: Hash) => {
  try {
    const l2 = createPublicClient({ transport: http(await forkUrl(NetworkName.base)) });
    const l1 = createPublicClient({ transport: http(await forkUrl(NetworkName.mainnet)) });
    const receipt = await l2.getTransactionReceipt({ hash: txHash });
    const [burned, head] = await Promise.all([
      l2.getBlock({ blockNumber: receipt.blockNumber }),
      l1.getBlock()
    ]);
    const behind = Number(burned.timestamp - head.timestamp);
    if (behind > 30) await setBlockTimestampShift(await forkUrl(NetworkName.mainnet), behind + 180);
  } catch (error) {
    return sanitize(error);
  }
};

const pendingSnapshot = () =>
  browser.execute(() =>
    JSON.stringify(Object.entries(localStorage).filter(([key]) => key.startsWith('bridgePending:v1:')))
  );

const replacePending = (json: string) =>
  browser.execute((entries: string) => {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith('bridgePending:v1:')) localStorage.removeItem(key);
    }
    for (const [key, value] of JSON.parse(entries) as [string, string][]) localStorage.setItem(key, value);
  }, json);

const expectDelivered = (account: Address, before: bigint) =>
  browser.waitUntil(async () => (await l1AccountState(account)).usds - before === DELIVERED, {
    timeout: 30_000,
    interval: 1_000,
    timeoutMsg: 'Ethereum USDS did not increase by 2'
  });

const openOnBase = async (batch = true) => {
  const bridge = new BridgePage();
  await bridge.prepare(SOURCE, { batch });
  return bridge;
};

const reconnect = async (bridge: BridgePage, batch = true) => {
  await bridge.open();
  await bridge.connect({ batch });
  await bridge.switchChain(SOURCE.chainName);
};

const confirmBurn = async (bridge: BridgePage) => {
  await bridge.openReview(AMOUNT);
  await bridge.expectCctpReview();
  await bridge.confirm();
  await bridge.expectSuccess('Bridge initiated!');
  return awaitDepositTxHash('ethereum');
};

const claim = async (bridge: BridgePage) => {
  await bridge.expectEthereumStatus('Ready to claim', 90_000);
  await bridge.claim();
  await bridge.expectSuccess('Funds claimed successfully!');
};

/** The withdrawal scan writes this after it has read every L2, including any burn it would add. */
const withdrawalScanFinished = () =>
  browser.execute(() =>
    Object.keys(localStorage).some(key => key.startsWith('bridgeRecoveryScan:v1:withdrawal:'))
  );

const lookUpBurn = async (bridge: BridgePage, txHash: string) => {
  await bridge.clickTestId('bridge-claim-lookup-open');
  await bridge.clickTestId('bridge-claim-lookup-network-base');
  await bridge.setField('bridge-claim-lookup-hash', txHash);
  await bridge.clickTestId('bridge-claim-lookup-find');
  await browser.waitUntil(async () => (await bridge.count('pending-bridge-card')) === 1, {
    timeout: 60_000,
    timeoutMsg: 'The lookup did not add the bridge'
  });
};

describe('Bridge: CCTP recovery', () => {
  beforeEach(async () => {
    await resetRpcShim();
  });

  it('A burn declined after the swap leaves a Continue card that burns only the swapped USDC', async () => {
    const account = await currentAccount();
    const before = (await l1AccountState(account)).usds;
    const bridge = await openOnBase(false);
    await setSendRules([{ dataPrefix: DEPOSIT_FOR_BURN, ...REJECTED }]);
    await bridge.openReview(AMOUNT);
    await bridge.confirm();
    await browser.waitUntil(async () => (await bridge.dialogText()).toLowerCase().includes('declined'), {
      timeout: 90_000,
      timeoutMsg: 'The declined burn did not show'
    });
    await setSendRules([]);
    await bridge.clickTestId('transaction-modal-close');
    await browser.waitUntil(async () => (await bridge.count('continue-bridge-card')) === 1, {
      timeout: 30_000,
      timeoutMsg: 'No Continue card after the declined burn'
    });
    if ((await bridge.count('pending-bridge-card')) !== 0)
      throw new Error('A pending card was left after the declined burn');

    await clearSent();
    await bridge.clickTestId('continue-bridge-action');
    if (!(await bridge.text('bridge-modal-review'))) throw new Error('Continue did not open review');
    await bridge.confirm();
    await bridge.expectSuccess('Bridge initiated!');
    const sent = (await sentTransactions()).map(send => getAddress(send.to));
    if (sent.some(to => isAddressEqual(to, PSM3))) throw new Error('Continue swapped again');
    if (sent.filter(to => isAddressEqual(to, TOKEN_MESSENGER_V2)).length !== 1) {
      throw new Error('Continue did not burn the swapped USDC once');
    }
    if ((await bridge.count('continue-bridge-card')) !== 0) throw new Error('The Continue card stayed');
    await claim(bridge);
    await expectDelivered(account, before);
  });

  it('A burn the page lost to a reload mid-send is found by the scan, and the claim delivers', async () => {
    const account = await currentAccount();
    const before = (await l1AccountState(account)).usds;
    const bridge = await openOnBase(false);
    await setSendRules([{ dataPrefix: DEPOSIT_FOR_BURN, action: 'swallow' }]);
    await bridge.openReview(AMOUNT);
    await bridge.confirm();
    await browser.waitUntil(async () => (await swallowedSendHashes()).length === 1, {
      timeout: 90_000,
      timeoutMsg: 'The burn was not mined'
    });
    const intents = await storageEntries('bridgeSendIntent:');
    if (intents.length !== 1) throw new Error(`Expected one send intent, found ${intents.length}`);

    await setSendRules([]);
    await keepPendingBridgesOnLoad();
    await reconnect(bridge, false);
    await browser.waitUntil(async () => (await bridge.count('pending-bridge-card')) === 1, {
      timeout: 60_000,
      timeoutMsg: 'The scan did not find the burn'
    });
    if (!(await bridge.cardText('Ethereum')).includes(`${AMOUNT}.00`))
      throw new Error('The found card had the wrong amount');
    await claim(bridge);
    await expectDelivered(account, before);
  });

  it("With a burn the scan can't see, the lookup finds it by its hash and the claim delivers", async () => {
    const account = await currentAccount();
    const before = (await l1AccountState(account)).usds;
    let bridge = await openOnBase();
    const txHash = await confirmBurn(bridge);
    // Any URL: the page's Base client and the fork admin URL are not always the same string.
    await setEmptyLogs('*', TOKEN_MESSENGER_V2);
    bridge = new BridgePage();
    await reconnect(bridge);
    await browser.waitUntil(withdrawalScanFinished, {
      timeout: 90_000,
      timeoutMsg: 'The scan did not finish'
    });
    if ((await bridge.count('pending-bridge-card')) !== 0)
      throw new Error('The scan showed a burn it cannot see');

    await lookUpBurn(bridge, txHash);
    if (!(await bridge.cardText('Ethereum')).includes(`${AMOUNT}.00`))
      throw new Error('The found card had the wrong amount');
    await browser.waitUntil(async () => (await bridge.count('bridge-claim-lookup-form')) === 0, {
      timeout: 15_000,
      timeoutMsg: 'The lookup stayed open'
    });
    await claim(bridge);
    await expectDelivered(account, before);
  });

  it('A conversion declined after the claim leaves a Convert action that delivers the USDS', async () => {
    const account = await currentAccount();
    const before = (await l1AccountState(account)).usds;
    const bridge = await openOnBase(false);
    await confirmBurn(bridge);
    await bridge.expectEthereumStatus('Ready to claim', 90_000);
    await clearSent();
    await setSendRules([{ to: USDS_PSM_WRAPPER.toLowerCase(), ...REJECTED }]);
    await bridge.clickCardAction('Ethereum');
    await browser.waitUntil(async () => (await bridge.dialogText()).toLowerCase().includes('declined'), {
      timeout: 90_000,
      timeoutMsg: 'The declined conversion did not show'
    });
    await setSendRules([]);
    const sent = await sentTransactions();
    if (!sent[0] || !isAddressEqual(getAddress(sent[0].to), MESSAGE_TRANSMITTER_V2)) {
      throw new Error('The claim did not receive the message first');
    }
    await bridge.clickTestId('transaction-modal-close');
    await browser.waitUntil(
      async () =>
        (await bridge.text('pending-bridge-convert-note')) ===
        "Your bridge arrived as USDC because the conversion to USDS didn't complete. Convert it now at a 1:1 rate.",
      { timeout: 60_000, timeoutMsg: 'The convert note did not appear' }
    );
    await bridge.expectCardStatus('Ethereum', 'Arrived as USDC', 30_000);
    if ((await l1AccountState(account)).usds !== before)
      throw new Error('USDS changed before the conversion');

    await bridge.clickTestId('pending-bridge-convert');
    await browser.waitUntil(async () => (await bridge.dialogText()).includes('Review conversion'), {
      timeout: 30_000,
      timeoutMsg: 'Convert did not open its review'
    });
    await bridge.confirm();
    await bridge.expectSuccess('Funds converted successfully!');
    await expectDelivered(account, before);
    await browser.waitUntil(async () => (await bridge.count('pending-bridge-convert')) === 0, {
      timeout: 60_000,
      timeoutMsg: 'Convert stayed after the USDS was delivered'
    });
  });

  it('A burn someone else delivers on Ethereum arrives as USDC, and the card converts it once', async () => {
    const account = await currentAccount();
    const before = await l1AccountState(account);
    const bridge = await openOnBase();
    const txHash = await confirmBurn(bridge);
    await bridge.expectEthereumStatus('Ready to claim', 90_000);
    await alignEthereumClock(txHash);
    await receiveForkIrisMessage(txHash);
    // A fresh load reads the minted USDC. The open page can keep the zero balance that gates the scan.
    await keepPendingBridgesOnLoad();
    await reconnect(bridge);
    try {
      await browser.waitUntil(async () => (await bridge.text('pending-bridge-convert-note')).length > 0, {
        timeout: 180_000,
        interval: 1_000
      });
    } catch {
      throw new Error(
        `The card did not offer to convert the USDC someone else delivered. Status was "${await bridge.cardStatus('Ethereum')}"`
      );
    }
    await bridge.expectCardStatus('Ethereum', 'Arrived as USDC', 30_000);
    if ((await bridge.count('pending-bridge-action')) !== 0)
      throw new Error('Claim stayed after the USDC arrived');
    const after = await l1AccountState(account);
    if (after.nonce !== before.nonce || after.usds !== before.usds) {
      throw new Error('The wallet moved before its owner converted');
    }

    await bridge.clickTestId('pending-bridge-convert');
    await browser.waitUntil(async () => (await bridge.dialogText()).includes('Review conversion'), {
      timeout: 30_000,
      timeoutMsg: 'Convert did not open its review'
    });
    await bridge.confirm();
    await bridge.expectSuccess('Funds converted successfully!');
    await expectDelivered(account, before.usds);
    await browser.waitUntil(async () => (await bridge.count('pending-bridge-convert')) === 0, {
      timeout: 60_000,
      timeoutMsg: 'Convert was offered again'
    });
  });

  it('A claim sent from another device that sold for USDS reads Claimed and offers no convert', async () => {
    const account = await currentAccount();
    const before = (await l1AccountState(account)).usds;
    const bridge = await openOnBase();
    const txHash = await confirmBurn(bridge);
    await bridge.expectEthereumStatus('Ready to claim', 90_000);
    await setErc20Balance(L1_USDC, '7', 6, NetworkName.mainnet, account);
    const pending = await storageEntries('bridgePending:v1:');
    await browser.execute(() => {
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith('bridgePending:v1:')) localStorage.removeItem(key);
      }
    });

    await reconnect(bridge);
    if ((await bridge.count('pending-bridge-card')) !== 0)
      throw new Error('The other device already had the card');
    await lookUpBurn(bridge, txHash);
    await claim(bridge);
    await expectDelivered(account, before);

    await keepPendingBridgesOnLoad();
    await browser.execute((json: string) => {
      const entries = JSON.parse(json) as [string, string][];
      for (const [key, value] of entries) localStorage.setItem(key, value);
    }, JSON.stringify(pending));
    await countLogsIncluding(TOKEN_MESSENGER_V2);
    await countReceipts();
    await reconnect(bridge);
    await bridge.expectEthereumStatus('Claimed', 90_000);
    await browser.waitUntil(async () => (await logHitCount()) > 0, {
      timeout: 60_000,
      timeoutMsg: 'The card did not scan for the other device’s claim'
    });
    // The receipt baseline is the count when the mint query was sent, so a receipt that
    // already came back still counts. That receipt is what decides not to offer a convert.
    await browser.waitUntil(async () => (await receiptsAfterFirstLog()) > 0, {
      timeout: 60_000,
      timeoutMsg: 'The scan did not read the claim receipt'
    });
    if ((await bridge.count('pending-bridge-convert-note')) !== 0)
      throw new Error('A convert note was offered');
    if ((await bridge.count('pending-bridge-convert')) !== 0) throw new Error('Convert was offered');
    if ((await bridge.count('pending-bridge-action')) !== 0)
      throw new Error('Claim was offered after it was claimed');
  });

  it('An Iris outage keeps the card Pending, and it becomes claimable once Iris answers', async () => {
    const account = await currentAccount();
    const before = (await l1AccountState(account)).usds;
    await failFetchesIncluding('/__fork-iris');
    const bridge = await openOnBase();
    await confirmBurn(bridge);
    await browser.waitUntil(async () => (await failUrlHitCount()) >= 2, {
      timeout: 90_000,
      timeoutMsg: 'The card did not ask Iris during the outage'
    });
    await bridge.expectCardStatus('Ethereum', 'Pending', 15_000);
    await failFetchesIncluding('');
    await claim(bridge);
    await expectDelivered(account, before);
  });

  it('A bundled burn sent while Ethereum runs a month ahead of Base still becomes claimable', async () => {
    const account = await currentAccount();
    const before = (await l1AccountState(account)).usds;
    const mainnet = await forkUrl(NetworkName.mainnet);
    await setBlockTimestampShift(mainnet, 31 * 86_400);
    const bridge = await openOnBase();
    await confirmBurn(bridge);
    await bridge.expectEthereumStatus('Ready to claim', 90_000);
    await setBlockTimestampShift(mainnet, 0);
    await claim(bridge);
    await expectDelivered(account, before);
  });

  it('To another wallet: the sender sees the status and the claim link, and only the recipient claims', async () => {
    const sender = await currentAccount();
    const recipient = getAddress(
      accountPool.getAccountAddress(await accountPool.claimAccount('cctp-recovery-recipient'))
    );
    const { nonce: senderNonce } = await l1AccountState(sender);
    await keepPendingBridgesOnLoad();
    const bridge = await openOnBase();
    await bridge.setRecipient(recipient);
    await bridge.clickTestId('bridge-recipient-save');
    await bridge.openReview(AMOUNT);
    if (!(await bridge.text('bridge-modal-recipient-warning')))
      throw new Error('Review did not warn about the recipient');
    await bridge.confirm();
    await bridge.expectSuccess('Bridge initiated!');
    const txHash = await awaitDepositTxHash('ethereum');
    if (!(await bridge.text('pending-bridge-recipient-note')))
      throw new Error('The card did not name the recipient');
    await bridge.expectEthereumStatus('Ready to claim', 90_000);
    if ((await bridge.count('pending-bridge-action')) !== 0) throw new Error('The sender was offered Claim');
    if (
      !(await bridge.text('pending-bridge-recipient-note')).includes(
        'needs to claim it from that wallet to receive USDS'
      )
    ) {
      throw new Error('The card did not tell the sender who claims');
    }

    const recipientBefore = (await l1AccountState(recipient)).usds;
    // The sender's card stays in storage for the return trip. The recipient's page must not list it.
    const pending = await pendingSnapshot();
    await replacePending('[]');
    await useAccount(recipient);
    await bridge.openClaimLink(txHash);
    if ((await bridge.fieldValue('bridge-claim-lookup-hash')).toLowerCase() !== txHash.toLowerCase()) {
      throw new Error('The claim link did not fill the burn hash');
    }
    if ((await bridge.text('bridge-claim-lookup-message')) !== 'Connect your wallet to look it up.') {
      throw new Error('The claim link did not ask the recipient to connect');
    }
    await bridge.clickTestId('bridge-claim-lookup-close');
    await bridge.connect();
    await lookUpBurn(bridge, txHash);
    await claim(bridge);
    await expectDelivered(recipient, recipientBefore);

    await replacePending(pending);
    await useAccount(sender);
    await reconnect(bridge);
    await bridge.expectEthereumStatus('Claimed', 90_000);
    if ((await l1AccountState(sender)).nonce !== senderNonce) throw new Error('The sender sent the claim');
  });

  it('A sale the page lost to a reload is not offered as Convert again, and the card follows it', async () => {
    const account = await currentAccount();
    const before = (await l1AccountState(account)).usds;
    await keepPendingBridgesOnLoad();
    const bridge = await openOnBase(false);
    await confirmBurn(bridge);
    await bridge.expectEthereumStatus('Ready to claim', 90_000);
    await setErc20Balance(L1_USDC, '7', 6, NetworkName.mainnet, account);
    const extra = parseUnits('7', 6);
    await setSendRules([{ to: USDS_PSM_WRAPPER.toLowerCase(), action: 'swallow' }]);
    await bridge.clickCardAction('Ethereum');
    await browser.waitUntil(async () => (await swallowedSendHashes()).length === 1, {
      timeout: 90_000,
      timeoutMsg: 'The sale was not mined'
    });
    await browser.waitUntil(async () => (await l1UsdcBalance(account)) === extra, {
      timeout: 30_000,
      timeoutMsg: 'The extra USDC was not what remained'
    });
    await expectDelivered(account, before);
    if (!(await browser.execute(() => localStorage.getItem('bridgeSaleIntent:v1')))) {
      throw new Error('The page did not keep the sale it lost');
    }

    await setSendRules([]);
    await reconnect(bridge, false);
    await bridge.expectCardStatus('Ethereum', 'Claimed', 90_000);
    if ((await bridge.count('pending-bridge-convert')) !== 0)
      throw new Error('Convert was offered for a sale that mined');
    if ((await bridge.count('pending-bridge-sale-waiting-note')) !== 0)
      throw new Error('The card still waited on the sale');
    if ((await l1UsdcBalance(account)) !== extra) throw new Error('The extra USDC was sold');
    if ((await bridge.count('pending-bridge-card')) !== 1) throw new Error('The card did not stay');
  });

  it('A claim stays Claiming while its approve is unmined, and a declined sale ends as Arrived as USDC', async () => {
    const bridge = await openOnBase(false);
    await confirmBurn(bridge);
    await bridge.expectEthereumStatus('Ready to claim', 90_000);
    await holdReceiptsTo(L1_USDC);
    await bridge.clickCardAction('Ethereum');
    await bridge.expectCardStatus('Ethereum', 'Claiming', 90_000);
    if ((await bridge.count('pending-bridge-convert')) !== 0)
      throw new Error('Convert showed while the claim was pending');
    const until = Date.now() + 15_000;
    await browser.waitUntil(
      async () => Date.now() >= until && (await bridge.cardStatus('Ethereum')) === 'Claiming',
      {
        timeout: 20_000,
        interval: 1_000,
        timeoutMsg: 'The card left Claiming while the approval was unmined'
      }
    );
    if ((await bridge.count('pending-bridge-convert')) !== 0)
      throw new Error('Convert showed after the approval stayed pending');

    await setSendRules([{ to: USDS_PSM_WRAPPER.toLowerCase(), ...REJECTED }]);
    await holdReceiptsTo('');
    await mineEthereumBlock();
    try {
      await browser.waitUntil(async () => (await bridge.dialogText()).toLowerCase().includes('declined'), {
        timeout: 90_000,
        interval: 1_000
      });
    } catch {
      throw new Error(
        `The declined sale did not show. Dialog was "${await bridge.dialogText()}". Status was "${await bridge.cardStatus('Ethereum')}"`
      );
    }
    await bridge.clickTestId('transaction-modal-close');
    await browser.waitUntil(
      async () =>
        (await bridge.text('pending-bridge-convert-note')) ===
        "Your bridge arrived as USDC because the conversion to USDS didn't complete. Convert it now at a 1:1 rate.",
      { timeout: 90_000, timeoutMsg: 'The convert note did not appear' }
    );
    await bridge.expectCardStatus('Ethereum', 'Arrived as USDC', 30_000);
    if (await bridge.controlDisabled('pending-bridge-convert')) throw new Error('Convert was disabled');
    if (
      (await bridge.count('pending-bridge-keep-usdc')) !== 1 ||
      (await bridge.controlDisabled('pending-bridge-keep-usdc'))
    ) {
      throw new Error('Keep USDC was not enabled');
    }
  });

  it('Switching to Convert while a claim is minimized still sells the USDC', async () => {
    const account = await currentAccount();
    const before = (await l1AccountState(account)).usds;
    const bridge = await openOnBase(false);
    await confirmBurn(bridge);
    await bridge.expectEthereumStatus('Ready to claim', 90_000);
    await setNullReceipts(true);
    await bridge.clickCardAction('Ethereum');
    await browser.waitUntil(
      async () => (await bridge.attribute('transaction-modal-close', 'aria-label')) === 'Minimize',
      {
        timeout: 90_000,
        timeoutMsg: 'The claim could not be minimized'
      }
    );
    await bridge.expectCardStatus('Ethereum', 'Claiming', 30_000);
    if ((await bridge.count('pending-bridge-convert')) !== 0)
      throw new Error('Convert showed while the claim was minimized');
    await bridge.clickTestId('transaction-modal-close');
    await browser.waitUntil(
      async () =>
        (await bridge.text('pending-bridges-locked')).includes(
          'A transaction is in progress. Open it to continue.'
        ),
      { timeout: 30_000, timeoutMsg: 'The bridge did not stay locked' }
    );
    if ((await bridge.text('pending-bridges-open-transaction')) !== 'Open transaction') {
      throw new Error('The locked bridge did not offer to open the transaction');
    }
    if (!(await bridge.elementAttached('bridge-from-amount')))
      throw new Error('The bridge amount left the page');
    await bridge.openConvertTab();
    if (!(await bridge.elementAttached('bridge-from-amount')))
      throw new Error('Switching to Convert unmounted the bridge');

    await setNullReceipts(false);
    await mineEthereumBlock();
    await bridge.expectSuccess('Funds claimed successfully!', 120_000);
    await expectDelivered(account, before);
  });
});
