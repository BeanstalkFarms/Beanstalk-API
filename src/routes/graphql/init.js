const { ApolloServer } = require('@apollo/server');
const { koaMiddleware } = require('@as-integrations/koa');
const GraphQLSchema = require('./schema');

const initGraphql = async (router) => {
  const { typeDefs, resolvers } = await GraphQLSchema.getTypeDefsAndResolvers();
  const apollo = new ApolloServer({
    typeDefs,
    resolvers,
    // Apollo Server 5 answers these errors with status 400 by default; keep 200 for existing clients
    status400ForVariableCoercionErrors: false
  });
  await apollo.start();

  router.all('/graphql', koaMiddleware(apollo));
};
module.exports = initGraphql;
