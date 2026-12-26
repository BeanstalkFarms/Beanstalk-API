const { GraphQLClient } = require('graphql-request');
const fs = require('fs');

const BASE_URL = 'https://graph.bean.money/';

// The proxy refuses requests over its rate limit without processing them, and the limit refills continuously.
const RATE_LIMIT_RETRY_DELAYS_MS = [300, 900, 2700];

async function rawRequest(client, query) {
  for (let attempt = 0; ; ++attempt) {
    try {
      return await client.rawRequest(query);
    } catch (err) {
      if (err?.response?.status !== 429 || attempt === RATE_LIMIT_RETRY_DELAYS_MS.length) {
        throw err;
      }
      // Up to 50% extra, so that requests refused together do not return together
      const delay = RATE_LIMIT_RETRY_DELAYS_MS[attempt] * (1 + Math.random() / 2);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

class SubgraphClients {
  static _clients = {};

  static baseUrl() {
    return BASE_URL;
  }

  static named(name) {
    return SubgraphClients.fromUrl(BASE_URL + name);
  }

  // let callNumber = 1;
  static fromUrl(url) {
    const requestFunction = async (query) => {
      const client = this._getClient(url);
      const res = await rawRequest(client, query);

      // Attach response metadata to the client function
      requestFunction.meta = {
        version: res.headers.get('x-version'),
        deployment: res.headers.get('x-deployment'),
        indexedBlock: res.headers.get('x-indexed-block')
      };

      // if (EnvUtil.getDeploymentEnv() === 'local') {
      //   // Use this to assist in mocking. Should be commented in/out as needed.
      //   await fs.promises.writeFile(
      //     `${__dirname}/../../test/mock-responses/subgraph/silo-apy/gaugeApyInputs_${callNumber++}.json`,
      //     JSON.stringify(response, null, 2)
      //   );
      //   console.log('wrote subgraph output to test directory');
      // }
      return res.data;
    };
    return requestFunction;
  }

  static _getClient(url) {
    if (!this._clients[url]) {
      // The fetch bundled with graphql-request fails on larger responses in recent versions of Node 22
      this._clients[url] = new GraphQLClient(url, { fetch: globalThis.fetch });
    }
    return this._clients[url];
  }
}

module.exports = SubgraphClients;
