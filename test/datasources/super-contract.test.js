const SuperContract = require('../../src/datasources/contracts/super-contract');

const delayed = (value, ms) => new Promise((resolve) => setTimeout(() => resolve(value), ms));

describe('SuperContract', () => {
  test('Waits for a response which takes longer than a moment', async () => {
    const underlying = { price: jest.fn().mockImplementation(() => delayed(5n, 50)) };

    expect(await new SuperContract(underlying).price()).toEqual(5n);
    expect(underlying.price).toHaveBeenCalledTimes(1);
  });

  test('Repeats a failed request', async () => {
    const underlying = { price: jest.fn().mockRejectedValueOnce(new Error('network')).mockResolvedValue(5n) };

    expect(await new SuperContract(underlying).price()).toEqual(5n);
    expect(underlying.price).toHaveBeenCalledTimes(2);
  });

  test('Does not repeat a failure for which the caller skips the retry', async () => {
    const underlying = { price: jest.fn().mockRejectedValue(new Error('reverted')) };
    const options = { target: 'SuperContract', skipRetry: (e) => e.message === 'reverted' };

    await expect(new SuperContract(underlying).price(1n, options)).rejects.toThrow('reverted');
    expect(underlying.price).toHaveBeenCalledTimes(1);
    expect(underlying.price).toHaveBeenCalledWith(1n);
  });
});
