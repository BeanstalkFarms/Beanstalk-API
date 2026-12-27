const { C } = require('../../constants/runtime-constants');
const DepositEvents = require('../../datasources/events/deposit-events');
const DepositDto = require('../../repository/dto/DepositDto');
const DepositService = require('../../service/deposit-service');
const AsyncContext = require('../../utils/async/context');
const ChainUtil = require('../../utils/chain');
const AppMetaService = require('../../service/meta-service');
const DepositRepository = require('../../repository/postgres/queries/deposit-repository');
const DepositSeeder = require('../../repository/postgres/startup-seeders/deposit-seeder');
const { percentDiff } = require('../../utils/number');
const Log = require('../../utils/logging');
const SiloService = require('../../service/silo-service');

const DEFAULT_UPDATE_THRESHOLD = 0.01;
const HOURLY_UPDATE_THRESHOLD = 0.005;
// If the deposits are further behind than this, the list is rebuilt from the subgraph instead of from events.
// This is about 7 hours on Arbitrum. RPC providers do not serve the events of arbitrarily large ranges.
const MAX_BLOCKS_BEHIND = 100000;

class DepositsTask {
  static __isRunning = false;

  // Updates the deposits unless an update is already in progress
  static async run(options) {
    if (DepositsTask.__isRunning) {
      Log.info('Deposits task is still running, skipping...');
      return;
    }

    try {
      DepositsTask.__isRunning = true;
      await DepositsTask.updateDeposits(options);
    } finally {
      DepositsTask.__isRunning = false;
    }
  }

  static async updateDeposits({ isHourly = new Date().getMinutes() === 0 } = {}) {
    const count = await DepositRepository.numRows();
    if (count === 0) {
      Log.info(`Skipping deposit task, deposits table was empty.`);
      return;
    }

    const { lastUpdate, lastBdvs } = await AppMetaService.getLambdaMeta();

    // Determine range of blocks to update on
    const currentBlock = (await C().RPC.getBlock()).number;
    // Buffer to avoid issues with a chain reorg
    const updateBlock = currentBlock - ChainUtil.blocksPerInterval(C().CHAIN, 10000);

    if (updateBlock <= lastUpdate) {
      return;
    }
    if (updateBlock - lastUpdate > MAX_BLOCKS_BEHIND) {
      Log.info(`Deposits were last updated at block ${lastUpdate}, rebuilding the list from the subgraph.`);
      await DepositSeeder.rebuild();
      return;
    }

    const tokenInfos = await SiloService.getWhitelistedTokenInfo({ block: updateBlock, chain: C().CHAIN });

    await AsyncContext.sequelizeTransaction(async () => {
      await DepositsTask.updateDepositsList(lastUpdate + 1, updateBlock, tokenInfos);
      await DepositsTask.updateMowStems(lastUpdate + 1, updateBlock, tokenInfos);
      if (isHourly) {
        // Need to update the mowable stalk/seed count on every deposit
        const allDeposits = await DepositService.getAllDeposits();
        allDeposits.forEach((d) => {
          d.setStalkAndSeeds(tokenInfos[d.token]);
          d.updateLambdaStats(d.bdvOnLambda, tokenInfos[d.token]);
        });
        await DepositService.updateDeposits(allDeposits);
      }
      await AppMetaService.setLastDepositUpdate(updateBlock);
    });

    await AsyncContext.sequelizeTransaction(async () => {
      await DepositsTask.updateLambdaOnBdvChanged(
        lastBdvs,
        updateBlock,
        tokenInfos,
        // Uses a looser update threshold once per hour
        isHourly ? HOURLY_UPDATE_THRESHOLD : DEFAULT_UPDATE_THRESHOLD
      );
      await AppMetaService.setLastLambdaBdvs(lastBdvs);
    });
  }

  // Updates the list of deposits in the database, adding/removing entries as needed
  static async updateDepositsList(fromBlock, toBlock, tokenInfos) {
    const netActivity = await DepositsTask.getNetChange(fromBlock, toBlock);

    // Pull corresponding db entries
    const depositsToRetrieve = [];
    for (const key in netActivity) {
      const elem = key.split('|');
      depositsToRetrieve.push({
        chain: C().CHAIN,
        account: elem[0],
        token: elem[1],
        stem: BigInt(elem[2])
      });
    }
    const deposits = await DepositService.getDepositsIn(depositsToRetrieve);

    const { toUpsert, toDelete } = await DepositsTask.updateDtoList(deposits, netActivity, tokenInfos, toBlock);

    if (toDelete.length > 0) {
      await DepositService.removeDeposits(toDelete);
    }

    // Update lambda stats on the updateable deposits
    if (toUpsert.length > 0) {
      await DepositService.batchUpdateLambdaBdvs(toUpsert, tokenInfos, toBlock);
      await DepositService.updateDeposits(toUpsert);
    }
  }

  // Updates mow stems for all deposits associated with users who have potentially mown.
  static async updateMowStems(fromBlock, toBlock, tokenInfos) {
    const stalkChangeEvents = await DepositEvents.getStalkBalanceChangedEvents(fromBlock, toBlock);
    // Determine what assets each account has deposited and has possibly just mown
    const accountsCriteria = Array.from(new Set(stalkChangeEvents.map((e) => e.account))).map((account) => ({
      account
    }));
    const mownDeposits = await DepositService.getDepositsIn(accountsCriteria);

    // Update mow stem for each
    await DepositService.assignMowStems(mownDeposits, toBlock);
    mownDeposits.forEach((d) => {
      d.setStalkAndSeeds(tokenInfos[d.token]);
      d.updateLambdaStats(d.bdvOnLambda, tokenInfos[d.token]);
    });

    await DepositService.updateDeposits(mownDeposits);
  }

  // Updates lambda bdv stats if the bdv of an asset has changed by more than `updateThreshold` since the last update.
  static async updateLambdaOnBdvChanged(lastBdvs, blockNumber, tokenInfos, updateThreshold) {
    // Check whether bdv of a token has meaningfully changed since the last update
    const tokensToUpdate = [];
    for (const token in tokenInfos) {
      lastBdvs[token] ||= tokenInfos[token].bdv;
      if (percentDiff(lastBdvs[token], tokenInfos[token].bdv) > updateThreshold) {
        tokensToUpdate.push(token);
        lastBdvs[token] = tokenInfos[token].bdv;
      }
    }

    if (tokensToUpdate.length > 0) {
      const tokensCriteria = tokensToUpdate.map((token) => ({ token }));
      const depositsToUpdate = await DepositService.getDepositsIn(tokensCriteria);
      await DepositService.batchUpdateLambdaBdvs(depositsToUpdate, tokenInfos, blockNumber);
      await DepositService.updateDeposits(depositsToUpdate);
    }
  }

  // Gets the set of net deposit activity over this range in token amounts
  static async getNetChange(fromBlock, toBlock) {
    const newEvents = await DepositEvents.getSiloDepositEvents(fromBlock, toBlock);
    const netActivity = {};
    for (const event of newEvents) {
      const key = `${event.account}|${event.token}|${event.stem}`;
      netActivity[key] ||= {
        amount: 0n,
        bdv: 0n
      };
      netActivity[key].amount += BigInt(event.type) * event.amount;
      netActivity[key].bdv += BigInt(event.type) * event.bdv;
    }

    // Filter 0 entries (no net activity). The bdv can also change when the amount does not, i.e. in a convert.
    for (const key in netActivity) {
      if (netActivity[key].amount === 0n && netActivity[key].bdv === 0n) {
        delete netActivity[key];
      }
    }
    return netActivity;
  }

  // Increase/decrease deposited amounts. Identifies which deposits should be deleted or upserted
  static async updateDtoList(deposits, netActivity, tokenInfos, blockNumber) {
    const toUpsert = [];
    const toDelete = [];
    for (const deposit of deposits) {
      const key = `${deposit.account}|${deposit.token}|${deposit.stem}`;
      deposit.depositedAmount += netActivity[key].amount;
      if (deposit.depositedAmount === 0n) {
        toDelete.push(deposit);
      } else {
        deposit.depositedBdv += netActivity[key].bdv;
        toUpsert.push(deposit);
      }
    }

    // Find new deposits which arent in the db yet
    const depositKeys = new Set(deposits.map((d) => `${d.account}|${d.token}|${d.stem}`));
    const newDeposits = [];
    for (const key in netActivity) {
      if (!depositKeys.has(key) && netActivity[key].amount !== 0n) {
        const newDeposit = new DepositDto();
        newDeposits.push(newDeposit);

        const [account, token, stem] = key.split('|');
        newDeposit.account = account;
        newDeposit.token = token;
        newDeposit.stem = BigInt(stem);
        newDeposit.depositedAmount = netActivity[key].amount;
        newDeposit.depositedBdv = netActivity[key].bdv;
      }
    }

    await DepositService.assignMowStems(newDeposits, blockNumber);
    toUpsert.push(...newDeposits);

    // Update current values
    for (const deposit of toUpsert) {
      deposit.setStalkAndSeeds(tokenInfos[deposit.token]);
    }

    return { toUpsert, toDelete };
  }
}
module.exports = DepositsTask;
