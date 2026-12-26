jest.mock('../../src/datasources/redis-client', () => ({}));

const SubgraphCache = require('../../src/repository/subgraph/subgraph-cache');

describe('Subgraph cache', () => {
  let lookups;
  let running;
  let maxRunning;

  beforeEach(() => {
    running = maxRunning = 0;
    lookups = jest.spyOn(SubgraphCache, '_getUpdatedResults').mockImplementation(async (name, where) => {
      maxRunning = Math.max(maxRunning, ++running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      --running;
      if (where === 'fails') {
        throw new Error('high traffic');
      }
      return [name, where];
    });
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('Simultaneous requests for the same results share one lookup', async () => {
    const [a, b] = await Promise.all([SubgraphCache.get('cache_seasons', ''), SubgraphCache.get('cache_seasons', '')]);
    expect(lookups).toHaveBeenCalledTimes(1);
    expect(a).toEqual(['cache_seasons', '']);
    expect(b).toEqual(a);
    // Callers sort the results in place
    expect(b).not.toBe(a);

    await SubgraphCache.get('cache_seasons', '');
    expect(lookups).toHaveBeenCalledTimes(2);
  });

  test('Limits the number of simultaneous lookups', async () => {
    const wheres = Array.from({ length: 15 }, (_, i) => `silo: "${i}"`);
    const results = await Promise.all(wheres.map((where) => SubgraphCache.get('cache_seasons', where)));
    expect(results.map((r) => r[1])).toEqual(wheres);
    expect(maxRunning).toEqual(4);
  });

  test('A failure reaches each caller and does not block later lookups', async () => {
    const failures = Array.from({ length: 6 }, () => SubgraphCache.get('cache_seasons', 'fails'));
    for (const result of await Promise.allSettled(failures)) {
      expect(result.reason.message).toEqual('high traffic');
    }
    await Promise.allSettled(['silo', 'field', 'bean', 'pool', 'plot'].map((name) => SubgraphCache.get(name, 'fails')));
    await expect(SubgraphCache.get('cache_seasons', 'works')).resolves.toEqual(['cache_seasons', 'works']);
  });
});
