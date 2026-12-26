jest.mock('../../src/utils/env', () => ({
  getEnabledChains: jest.fn().mockReturnValue([])
}));

const { Contract } = require('alchemy-sdk');
const AlchemyUtil = jest.requireActual('../../src/datasources/alchemy');

const ADDRESS = '0x0000000000000000000000000000000000000001';
const ABI = ['function balanceOf(address) view returns (uint256)'];
const CHAIN_ID = '0xa4b1';

describe('AlchemyUtil provider', () => {
  let provider;
  let contract;

  // The block that was sent to the node with each eth_call
  const sentBlocks = () =>
    provider._send.mock.calls
      .flatMap(([payload]) => payload)
      .filter((request) => request.method === 'eth_call')
      .map((request) => request.params[1]);

  beforeEach(() => {
    provider = AlchemyUtil._makeProvider('arb', 'http://127.0.0.1:1');
    provider._send = jest.fn(async (payload) =>
      [payload].flat().map(({ id, method }) => ({
        id,
        result: method === 'eth_chainId' ? CHAIN_ID : '0x' + '7b'.padStart(64, '0')
      }))
    );
    contract = new Contract(ADDRESS, ABI, provider);
  });

  afterEach(() => {
    provider.destroy();
  });

  test('Reads a contract at the requested block', async () => {
    const result = await contract.balanceOf(ADDRESS, { blockTag: 40001309 });

    expect(BigInt(result)).toEqual(123n);
    expect(sentBlocks()).toEqual(['0x2625f1d']);
  });

  test('Reads a contract at the latest block by default', async () => {
    await contract.balanceOf(ADDRESS);
    await contract.balanceOf(ADDRESS, { blockTag: 'latest' });

    expect(sentBlocks()).toEqual(['latest', 'latest']);
  });

  test('Still accepts the block as part of the transaction', async () => {
    await provider.call({ to: ADDRESS, data: '0x', blockTag: 16 });

    expect(sentBlocks()).toEqual(['0x10']);
  });
});
