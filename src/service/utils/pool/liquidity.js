const Contracts = require('../../../datasources/contracts/contracts');
const PriceService = require('../../price-service');
const NumberUtil = require('../../../utils/number');

class LiquidityUtil {
  // Calculates the current usd liquidity for a pool having these tokens and reserves
  static async calcWellLiquidityUSD(well, blockNumber) {
    let totalLiquidity = 0;
    for (let i = 0; i < well.tokens.length; ++i) {
      const tokenPrice = await PriceService.getTokenPrice(well.tokens[i].address, { blockNumber });
      const tokenCount = NumberUtil.createNumberSpread(well.reserves.raw[i], well.tokens[i].decimals);
      totalLiquidity += tokenPrice.usdPrice * tokenCount.float;
    }
    return totalLiquidity;
  }

  /**
   * Calculates the liquidity depth if a trade were to occur that would move the price by `percent`
   * @param {WellDto} well - contains information about the current reserves, rates, etc
   * @param {*} percent (defualt 2) - the percent for which to calculate depth
   * @returns buy/sell depth in terms of each token
   */
  static async calcDepth(well, percent = 2) {
    const [reserves, rates, decimals] = [well.reserves.raw, well.rates.raw, well.tokenDecimals()];
    const oneToken = decimals.map((d) => BigInt(10 ** d));

    // The two rates are inverses, use the one with more digits. The other can be only a few units of a valuable token.
    const price = rates[0] > rates[1] ? [rates[0], oneToken[1]] : [oneToken[0], rates[1]];
    const change = BigInt(Math.floor(percent * 100));
    const pricesWith = (change0, change1) => [price[0] * (10000n + change0), price[1] * (10000n + change1)];

    const ratesBuy0 = pricesWith(change, 0n);
    const ratesBuy1 = pricesWith(0n, change);
    const ratesSell0 = pricesWith(-change, 0n);
    const ratesSell1 = pricesWith(0n, -change);

    const wellFn = Contracts.getWellFunction(well.wellFunction.id);
    const data = well.wellFunction.data;
    const [reserve1Buy0, reserve0Buy1, reserve1Sell0, reserve0Sell1] = await Promise.all([
      LiquidityUtil._calcReserveAtRatioSwap(wellFn, reserves, 1, ratesBuy0, data),
      LiquidityUtil._calcReserveAtRatioSwap(wellFn, reserves, 0, ratesBuy1, data),
      LiquidityUtil._calcReserveAtRatioSwap(wellFn, reserves, 1, ratesSell0, data),
      LiquidityUtil._calcReserveAtRatioSwap(wellFn, reserves, 0, ratesSell1, data)
    ]);

    return {
      buy: NumberUtil.createNumberSpread([reserves[0] - reserve0Buy1, reserves[1] - reserve1Buy0], decimals),
      sell: NumberUtil.createNumberSpread([reserve0Sell1 - reserves[0], reserve1Sell0 - reserves[1]], decimals)
    };
  }

  // Returns the reserve of token `j` after a swap which moves the price to `ratios`
  static async _calcReserveAtRatioSwap(wellFn, reserves, j, ratios, data) {
    // Another attempt does not help when the calculation itself reverts
    const options = { target: 'SuperContract', skipRetry: (e) => e.code === 'CALL_EXCEPTION' };
    try {
      return BigInt(await wellFn.calcReserveAtRatioSwap(reserves, j, ratios, data, options));
    } catch (err) {
      // The price table of Stable2 can cover a price as seen from one token, but not its inverse as seen from the other.
      // In that case get the other reserve at the same price. The LP token supply is not changed by a swap.
      const i = 1 - j;
      const [otherReserve, lpTokenSupply] = await Promise.all([
        wellFn.calcReserveAtRatioSwap(reserves, i, ratios, data, options),
        wellFn.calcLpTokenSupply(reserves, data)
      ]).catch(() => {
        throw err;
      });
      const newReserves = [...reserves];
      newReserves[i] = BigInt(otherReserve);
      return BigInt(await wellFn.calcReserve(newReserves, j, lpTokenSupply, data));
    }
  }
}

module.exports = LiquidityUtil;
