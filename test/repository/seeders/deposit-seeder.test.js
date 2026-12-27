const AlchemyUtil = require('../../../src/datasources/alchemy');
const Contracts = require('../../../src/datasources/contracts/contracts');
const DepositRepository = require('../../../src/repository/postgres/queries/deposit-repository');
const DepositSeeder = require('../../../src/repository/postgres/startup-seeders/deposit-seeder');
const DepositService = require('../../../src/service/deposit-service');
const SiloService = require('../../../src/service/silo-service');
const CommonSubgraphRepository = require('../../../src/repository/subgraph/common-subgraph');
const AsyncContext = require('../../../src/utils/async/context');
const Log = require('../../../src/utils/logging');
const { allToBigInt } = require('../../../src/utils/number');
const { mockBeanstalkSG, mockWrappedSgReturnData } = require('../../util/mock-sg');

describe('Deposit Seeder', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    jest.spyOn(Log, 'info').mockImplementation(() => {});
    jest.spyOn(DepositRepository, 'numRows').mockResolvedValue(0);
    jest.spyOn(CommonSubgraphRepository, 'getMeta').mockResolvedValue({ block: 50 });
    jest.spyOn(AlchemyUtil, 'providerForChain').mockReturnValue({
      getBlock: jest.fn().mockResolvedValue({ number: 50 })
    });
  });
  test('Seeds all deposits', async () => {
    const depositsResponse = require('../../mock-responses/subgraph/silo-service/allDeposits.json');
    jest.spyOn(mockBeanstalkSG, 'rawRequest').mockResolvedValueOnce(mockWrappedSgReturnData(depositsResponse));

    const whitelistInfoResponse = allToBigInt(require('../../mock-responses/service/whitelistedTokenInfo.json'));
    jest.spyOn(SiloService, 'getWhitelistedTokenInfo').mockResolvedValue(whitelistInfoResponse);

    jest.spyOn(SiloService, 'getMowStems').mockResolvedValue(
      depositsResponse.siloDeposits.reduce((acc, next) => {
        acc[`${next.farmer.id}|${next.token}`] = 50n;
        return acc;
      }, {})
    );
    jest.spyOn(DepositService, 'batchUpdateLambdaBdvs').mockImplementation(() => {});
    jest.spyOn(AsyncContext, 'sequelizeTransaction').mockImplementation(() => {});

    await DepositSeeder.run();
    expect(SiloService.getWhitelistedTokenInfo).toHaveBeenCalledWith(expect.objectContaining({ block: 50 }));
  });

  test('Does nothing when there are deposits already', async () => {
    DepositRepository.numRows.mockResolvedValue(5);
    const rebuildSpy = jest.spyOn(DepositSeeder, 'rebuild').mockResolvedValue();
    await DepositSeeder.run();
    expect(rebuildSpy).not.toHaveBeenCalled();
  });
});
