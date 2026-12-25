const Contracts = require('../src/datasources/contracts/contracts');
const WellDto = require('../src/repository/dto/WellDto');
const PriceService = require('../src/service/price-service');
const ConstantProductWellUtil = require('../src/service/utils/pool/constant-product');
const LiquidityUtil = require('../src/service/utils/pool/liquidity');
const WellFnUtil = require('../src/service/utils/pool/well-fn');

describe('Pool Math', () => {
  test('Pool Liquidity USD', async () => {
    const sampleWell = require('./mock-responses/subgraph/entities/well.json');
    const well = new WellDto(sampleWell);

    jest
      .spyOn(PriceService, 'getTokenPrice')
      .mockResolvedValueOnce({ usdPrice: 0.98 })
      .mockResolvedValueOnce({ usdPrice: 2800 });

    const liquidity = await LiquidityUtil.calcWellLiquidityUSD(well, 20800000);

    expect(liquidity).toBeCloseTo(51184.59741693586);
  });
  test('Liquidity depth', async () => {
    const mockWellDto = {
      reserves: {
        raw: [14263546671971n, 2216675511188549508768n]
      },
      rates: {
        raw: [6434657034n, 155408438179298n]
      },
      tokenDecimals: () => [6, 18],
      wellFunction: {
        id: 'abc',
        data: '0x'
      }
    };
    jest.spyOn(Contracts, 'getWellFunction').mockReturnValue({
      calcReserveAtRatioSwap: jest
        .fn()
        .mockResolvedValueOnce(2194835811232559843749n)
        .mockResolvedValueOnce(14123015691385n)
        .mockResolvedValueOnce(2239180408272262904842n)
        .mockResolvedValueOnce(14408357965030n)
    });

    const depth2 = await LiquidityUtil.calcDepth(mockWellDto);

    expect(depth2.buy.float[0]).toBeCloseTo(140530.980586);
    expect(depth2.buy.float[1]).toBeCloseTo(21.839699955989666);
    expect(depth2.sell.float[0]).toBeCloseTo(144811.293059);
    expect(depth2.sell.float[1]).toBeCloseTo(22.504897083713395);
  });
  describe('Liquidity depth of pools where the well function rejects a price', () => {
    const STABLE_WELL = {
      reserves: [118374000000n, 5785000000n]
    };
    const revert = () => Object.assign(new Error('execution reverted: LUT: Invalid price'), { code: 'CALL_EXCEPTION' });
    const mockWell = () => ({
      reserves: { raw: STABLE_WELL.reserves },
      rates: { raw: [20774900n, 48135n] },
      tokenDecimals: () => [6, 6],
      wellFunction: { id: 'abc', data: '0x' }
    });

    test('Uses the price as seen from the other token', async () => {
      const wellFn = {
        // Only the reserve of the first token can be calculated
        calcReserveAtRatioSwap: jest.fn().mockImplementation(async (reserves, j, ratios) => {
          if (j === 1) {
            throw revert();
          }
          // A higher price of the second token means less of the second and more of the first token
          const price = (ratios[1] * 10n ** 12n) / ratios[0];
          const initial = 48135n * 10n ** 6n;
          return price > initial ? 116742000000n : 120081000000n;
        }),
        calcLpTokenSupply: jest.fn().mockResolvedValue(777n),
        calcReserve: jest.fn().mockImplementation(async (reserves, j, supply) => {
          expect(j).toEqual(1);
          expect(supply).toEqual(777n);
          expect(reserves[1]).toEqual(STABLE_WELL.reserves[1]);
          return reserves[0] === 116742000000n ? 5866000000n : 5705000000n;
        })
      };
      jest.spyOn(Contracts, 'getWellFunction').mockReturnValue(wellFn);

      const depth2 = await LiquidityUtil.calcDepth(mockWell());

      expect(depth2.buy.float[0]).toBeCloseTo(1632);
      expect(depth2.buy.float[1]).toBeCloseTo(80);
      expect(depth2.sell.float[0]).toBeCloseTo(1707);
      expect(depth2.sell.float[1]).toBeCloseTo(81);
      expect(wellFn.calcReserve).toHaveBeenCalledTimes(2);
    });

    test('Fails with the original error when neither price is accepted', async () => {
      const wellFn = {
        calcReserveAtRatioSwap: jest.fn().mockImplementation(async (_, j) => {
          throw new Error(`rejected ${j}`);
        }),
        calcLpTokenSupply: jest.fn().mockResolvedValue(777n),
        calcReserve: jest.fn()
      };
      jest.spyOn(Contracts, 'getWellFunction').mockReturnValue(wellFn);

      await expect(LiquidityUtil.calcDepth(mockWell())).rejects.toThrow('rejected 1');
      expect(wellFn.calcReserve).not.toHaveBeenCalled();
    });

    test('Does not repeat a calculation which reverted', async () => {
      const wellFn = {
        calcReserveAtRatioSwap: jest.fn().mockResolvedValue(1n)
      };
      jest.spyOn(Contracts, 'getWellFunction').mockReturnValue(wellFn);

      await LiquidityUtil.calcDepth(mockWell());

      const options = wellFn.calcReserveAtRatioSwap.mock.calls[0][4];
      expect(options.target).toEqual('SuperContract');
      expect(options.skipRetry(revert())).toBe(true);
      expect(options.skipRetry(new Error('timeout'))).toBe(false);
    });
  });
  test('Liquidity depth moves the price by the same percentage when one token is very valuable', async () => {
    // One whole unit of the first token is worth 98 units of the second token, 2% of which is less than 2 units.
    const calcReserveAtRatioSwap = jest.fn().mockResolvedValue(1n);
    jest.spyOn(Contracts, 'getWellFunction').mockReturnValue({ calcReserveAtRatioSwap });

    await LiquidityUtil.calcDepth({
      reserves: { raw: [150000000000n, 147000n] },
      rates: { raw: [1018309587106n, 98n] },
      tokenDecimals: () => [6, 8],
      wellFunction: { id: 'abc', data: '0x' }
    });

    const priceOf = (call) => Number(call[2][0]) / Number(call[2][1]);
    const [buy0, buy1, sell0, sell1] = calcReserveAtRatioSwap.mock.calls;
    const initial = 1018309587106 / 1e8;
    expect(priceOf(buy0) / initial).toBeCloseTo(1.02, 6);
    expect(priceOf(buy1) / initial).toBeCloseTo(1 / 1.02, 6);
    expect(priceOf(sell0) / initial).toBeCloseTo(0.98, 6);
    expect(priceOf(sell1) / initial).toBeCloseTo(1 / 0.98, 6);
  });
  describe('Liquidity event volume', () => {
    test('Add Liquidity', async () => {
      const prevLp = 38729833462074168851n;
      const newLp = 54772255750516611345n;
      const deltaLp = newLp - prevLp;
      const calcLPTokenUnderlyingMock = jest.fn().mockResolvedValueOnce([878679656n, 292893218813452475n]);
      jest.spyOn(Contracts, 'get').mockReturnValue({
        calcLpTokenSupply: jest.fn().mockResolvedValueOnce(prevLp).mockResolvedValueOnce(newLp),
        calcLPTokenUnderlying: calcLPTokenUnderlyingMock
      });

      const result = await WellFnUtil.calcLiquidityVolume(
        {
          wellFunction: {
            id: 'abc',
            data: '0x'
          }
        },
        [1500n * BigInt(10 ** 6), 1n * BigInt(10 ** 18)],
        [3000n * BigInt(10 ** 6), 1n * BigInt(10 ** 18)]
      );

      expect(calcLPTokenUnderlyingMock).toHaveBeenCalledWith(deltaLp, expect.any(Array), newLp, expect.any(String));
      expect(result[0]).toEqual(-621320344n);
      expect(result[1]).toEqual(292893218813452475n);
    });
    test('Remove Liquidity', async () => {
      const prevLp = 173205080756887729352n;
      const newLp = 116189500386222506555n;
      const deltaLp = prevLp - newLp;
      const calcLPTokenUnderlyingMock = jest.fn().mockResolvedValueOnce([987538820n, 3291796067500630910n]);
      jest.spyOn(Contracts, 'get').mockReturnValue({
        calcLpTokenSupply: jest.fn().mockResolvedValueOnce(prevLp).mockResolvedValueOnce(newLp),
        calcLPTokenUnderlying: calcLPTokenUnderlyingMock
      });

      const result = await WellFnUtil.calcLiquidityVolume(
        {
          wellFunction: {
            id: 'xyz',
            data: '0x'
          }
        },
        [3000n * BigInt(10 ** 6), 10n * BigInt(10 ** 18)],
        [1500n * BigInt(10 ** 6), 9n * BigInt(10 ** 18)]
      );

      expect(calcLPTokenUnderlyingMock).toHaveBeenCalledWith(deltaLp, expect.any(Array), prevLp, expect.any(String));
      expect(result[0]).toEqual(512461180n);
      expect(result[1]).toEqual(-2291796067500630910n);
    });
  });

  describe('Off-chain calculations', () => {
    test('Constant product rate', async () => {
      const prices = ConstantProductWellUtil.calcRate([13834969782037n, 4519904117717436850412n], [6, 18]);

      expect(prices.raw[0]).toEqual(326701408743658n);
      expect(prices.raw[1]).toEqual(3060898953n);
      expect(prices.float[0]).toBeCloseTo(0.000326701408743658);
      expect(prices.float[1]).toBeCloseTo(3060.898953);
    });
  });
});
