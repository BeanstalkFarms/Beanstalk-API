// Exercise Sequelize's PostgreSQL generator without connecting to a database.
const { Sequelize: Postgres } = require('sequelize');
const { sequelize, Sequelize } = require('../../src/repository/postgres/models');
const defineDeposit = require('../../src/repository/postgres/models/deposit-model');
const DepositRepository = require('../../src/repository/postgres/queries/deposit-repository');

describe('Deposit pagination', () => {
  const db = new Postgres({ dialect: 'postgres', logging: false });
  const originalModels = sequelize.models;
  const originalOp = Sequelize.Op;
  const uniqueOrder = ['chain', 'account', 'tokenId', 'stem'].map((key) => `"Deposit"."${key}" ASC`).join(', ');

  beforeAll(() => {
    db.define('Token', { address: Postgres.STRING }, { tableName: 'token' });
    const Deposit = defineDeposit(db, Postgres);
    Deposit.associate(db.models);
    sequelize.models = db.models;
    Sequelize.Op = Postgres.Op;
    Sequelize.literal.mockImplementation((sql) => Postgres.literal(sql));
    jest.spyOn(db, 'query').mockResolvedValue([]);
  });

  afterAll(async () => {
    sequelize.models = originalModels;
    Sequelize.Op = originalOp;
    Sequelize.literal.mockReset();
    jest.restoreAllMocks();
    await db.close();
  });

  test.each([
    ['bdv', 'bdvOnLambda', 'depositedBdv'],
    ['stalk', 'stalkOnLambda', 'currentStalk'],
    ['seeds', 'seedsOnLambda', 'currentSeeds']
  ])('preserves absolute %s ranking and breaks ties across page boundaries', async (field, next, current) => {
    for (const skip of [0, 100, 9700, 11000]) {
      await DepositRepository.findAllWithOptions({ sort: { field, type: 'absolute' }, limit: 100, skip });
      expect(db.query.mock.lastCall[0]).toContain(
        `ORDER BY ABS("${next}" - "${current}") DESC, ${uniqueOrder} LIMIT 100${skip ? ` OFFSET ${skip}` : ''};`
      );
    }
  });

  test.each([
    ['bdv', 'bdvOnLambda', 'depositedBdv'],
    ['stalk', 'stalkOnLambda', 'currentStalk'],
    ['seeds', 'seedsOnLambda', 'currentSeeds']
  ])('ranks deposits with zero current %s last in the relative sort', async (field, next, current) => {
    const rank = `ABS("${next}" - "${current}") / NULLIF("${current}", 0) DESC NULLS LAST`;
    for (const skip of [0, 100, 9700, 11000]) {
      await DepositRepository.findAllWithOptions({ sort: { field, type: 'relative' }, limit: 100, skip });
      expect(db.query.mock.lastCall[0]).toContain(
        `ORDER BY ${rank}, ${uniqueOrder} LIMIT 100${skip ? ` OFFSET ${skip}` : ''};`
      );
    }
  });

  test('orders filtered and unranked pages by the same unique key', async () => {
    await DepositRepository.findAllWithOptions({ criteriaList: [{ token: '0xabc' }], limit: 50, skip: 50 });
    const sql = db.query.mock.lastCall[0];
    expect(sql).toContain(`"Token"."address" = '0xabc'`);
    expect(sql).toContain(`ORDER BY ${uniqueOrder} LIMIT 50 OFFSET 50;`);
  });
});
