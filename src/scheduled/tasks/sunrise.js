const SiloService = require('../../service/silo-service');
const YieldService = require('../../service/yield-service');
const Log = require('../../utils/logging');
const OnSunriseUtil = require('../util/on-sunrise');
const DepositsTask = require('./deposits');

class SunriseTask {
  static async handleSunrise() {
    Log.info('Waiting for sunrise to be processed by subgraphs...');
    await OnSunriseUtil.waitForSunrise();
    Log.info('Sunrise was processed by the subgraphs, proceeding.');

    // Update whitelisted token info
    const tokenModels = await SiloService.updateWhitelistedTokenInfo();

    await YieldService.saveSeasonalApys({ tokenModels });

    // Keeps the deposits current to within a season, whether or not the more frequent deposits job is activated.
    await DepositsTask.run({ isHourly: true });
  }
}

module.exports = SunriseTask;
