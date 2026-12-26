const SubgraphClients = require('../../src/datasources/subgraph-client');

const URL = 'https://graph.bean.money/rate-limit-test';
const failure = (status) => Object.assign(new Error(`status ${status}`), { response: { status } });

describe('Subgraph requests over the rate limit', () => {
  let rawRequest;
  beforeEach(() => {
    jest.useFakeTimers();
    rawRequest = jest.spyOn(SubgraphClients._getClient(URL), 'rawRequest');
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  test('Are repeated until they are accepted', async () => {
    rawRequest
      .mockRejectedValueOnce(failure(429))
      .mockRejectedValueOnce(failure(429))
      .mockResolvedValue({ data: { ok: true }, headers: new Map() });
    const result = SubgraphClients.fromUrl(URL)('{ok}');
    await jest.advanceTimersByTimeAsync(2000);
    await expect(result).resolves.toEqual({ ok: true });
    expect(rawRequest).toHaveBeenCalledTimes(3);
  });

  test.each([
    [429, 4],
    [500, 1]
  ])('Status %s fails after %s attempts', async (status, attempts) => {
    rawRequest.mockRejectedValue(failure(status));
    const result = expect(SubgraphClients.fromUrl(URL)('{ok}')).rejects.toThrow(`status ${status}`);
    await jest.advanceTimersByTimeAsync(6000);
    await result;
    expect(rawRequest).toHaveBeenCalledTimes(attempts);
  });
});
