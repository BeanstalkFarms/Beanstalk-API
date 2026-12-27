const DepositEvents = require('../../src/datasources/events/deposit-events');
const DepositsTask = require('../../src/scheduled/tasks/deposits');
const DepositSeeder = require('../../src/repository/postgres/startup-seeders/deposit-seeder');
const DepositRepository = require('../../src/repository/postgres/queries/deposit-repository');
const AppMetaService = require('../../src/service/meta-service');
const SiloService = require('../../src/service/silo-service');
const AlchemyUtil = require('../../src/datasources/alchemy');
const AsyncContext = require('../../src/utils/async/context');
const Log = require('../../src/utils/logging');
const { allToBigInt } = require('../../src/utils/number');

describe('Deposits Task', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('Range of blocks', () => {
    let rebuildSpy, listSpy;
    beforeEach(() => {
      jest.spyOn(Log, 'info').mockImplementation(() => {});
      jest.spyOn(DepositRepository, 'numRows').mockResolvedValue(5);
      jest
        .spyOn(AlchemyUtil, 'providerForChain')
        .mockReturnValue({ getBlock: jest.fn().mockResolvedValue({ number: 1000000 }) });
      jest.spyOn(SiloService, 'getWhitelistedTokenInfo').mockResolvedValue({});
      jest.spyOn(AsyncContext, 'sequelizeTransaction').mockImplementation((callback) => callback());
      jest.spyOn(AppMetaService, 'setLastDepositUpdate').mockResolvedValue();
      jest.spyOn(AppMetaService, 'setLastLambdaBdvs').mockResolvedValue();
      jest.spyOn(DepositsTask, 'updateMowStems').mockResolvedValue();
      rebuildSpy = jest.spyOn(DepositSeeder, 'rebuild').mockResolvedValue();
      listSpy = jest.spyOn(DepositsTask, 'updateDepositsList').mockResolvedValue();
    });

    test('Updates from events when the list is recent', async () => {
      jest.spyOn(AppMetaService, 'getLambdaMeta').mockResolvedValue({ lastUpdate: 990000, lastBdvs: {} });
      await DepositsTask.run({ isHourly: false });
      expect(rebuildSpy).not.toHaveBeenCalled();
      expect(listSpy).toHaveBeenCalledTimes(1);
      expect(listSpy.mock.calls[0][0]).toBe(990001);
    });

    test('Rebuilds the list when it is far behind', async () => {
      jest.spyOn(AppMetaService, 'getLambdaMeta').mockResolvedValue({ lastUpdate: 1000, lastBdvs: {} });
      await DepositsTask.run({ isHourly: false });
      expect(rebuildSpy).toHaveBeenCalledTimes(1);
      expect(listSpy).not.toHaveBeenCalled();
    });

    test('Does nothing when there are no new blocks', async () => {
      jest.spyOn(AppMetaService, 'getLambdaMeta').mockResolvedValue({ lastUpdate: 1000000, lastBdvs: {} });
      await DepositsTask.run({ isHourly: false });
      expect(rebuildSpy).not.toHaveBeenCalled();
      expect(listSpy).not.toHaveBeenCalled();
    });
  });

  test('Does not run twice at the same time, and runs again after a failure', async () => {
    jest.spyOn(Log, 'info').mockImplementation(() => {});
    let finish;
    const updateSpy = jest
      .spyOn(DepositsTask, 'updateDeposits')
      .mockImplementationOnce(() => new Promise((_, reject) => (finish = () => reject(new Error('failed')))))
      .mockResolvedValue();

    const first = DepositsTask.run();
    await DepositsTask.run();
    expect(updateSpy).toHaveBeenCalledTimes(1);

    finish();
    await expect(first).rejects.toThrow('failed');
    await DepositsTask.run();
    expect(updateSpy).toHaveBeenCalledTimes(2);
  });

  test('Identifies net deposit activity over block range', async () => {
    const events = require('../mock-responses/events/getSiloDepositEvents.json');
    jest.spyOn(DepositEvents, 'getSiloDepositEvents').mockResolvedValue(allToBigInt(events, ['type']));

    const netActivity = await DepositsTask.getNetChange(100, 200);

    expect(netActivity['abc|beantoken|-123456'].amount).toEqual(4500000n);
    expect(netActivity['def|beantoken|10'].amount).toEqual(-1600000n);
    expect(netActivity['ghi|urbean|-123456']).toBeUndefined();
  });

  test('Includes deposits whose bdv changed while their amount did not', async () => {
    const event = { account: 'abc', token: 'bean', amount: 50n };
    jest.spyOn(DepositEvents, 'getSiloDepositEvents').mockResolvedValue([
      { ...event, type: -1, stem: 500n, bdv: 30n },
      { ...event, type: 1, stem: 500n, bdv: 45n },
      { ...event, type: 1, stem: 600n, bdv: 30n },
      { ...event, type: -1, stem: 600n, bdv: 30n }
    ]);
    jest.spyOn(SiloService, 'getMowStems').mockResolvedValue({});

    const netActivity = await DepositsTask.getNetChange(100, 200);
    expect(netActivity).toEqual({ 'abc|bean|500': { amount: 0n, bdv: 15n } });

    const deposit = {
      account: 'abc',
      token: 'bean',
      stem: 500n,
      depositedAmount: 50n,
      depositedBdv: 30n,
      setStalkAndSeeds: jest.fn()
    };
    const { toDelete, toUpsert } = await DepositsTask.updateDtoList([deposit], netActivity, { bean: {} });
    expect(toDelete.length).toBe(0);
    expect(toUpsert).toEqual([deposit]);
    expect(deposit.depositedAmount).toBe(50n);
    expect(deposit.depositedBdv).toBe(45n);
  });

  test('Updates current values', async () => {
    const deposits = [
      {
        account: 'abc',
        token: 'bean',
        stem: 500n,
        depositedAmount: 50n,
        depositedBdv: 50n,
        setStalkAndSeeds: jest.fn()
      },
      {
        account: 'def',
        token: 'bean',
        stem: 500n,
        depositedAmount: 50n,
        depositedBdv: 50n,
        setStalkAndSeeds: jest.fn()
      }
    ];
    const activity = {
      'abc|bean|500': {
        amount: 10n,
        bdv: 10n
      },
      'def|bean|500': {
        amount: -50n,
        bdv: -50n
      },
      'def|bean|600': {
        amount: 250n,
        bdv: 250n
      }
    };
    const tokenInfos = {
      bean: { stalkIssuedPerBdv: 10000000000n, stalkEarnedPerSeason: 5000000n, stemTip: 40000000000n }
    };

    jest.spyOn(SiloService, 'getMowStems').mockResolvedValue({
      'abc|bean': 0n,
      'def|bean': 50n
    });

    const { toDelete, toUpsert } = await DepositsTask.updateDtoList(deposits, activity, tokenInfos);

    expect(toDelete.length).toBe(1);
    expect(toDelete[0].account).toBe('def');
    expect(toUpsert.length).toBe(2);
  });
});
