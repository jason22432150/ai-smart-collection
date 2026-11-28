'use strict';
/**
 * M0 supports only a single, shared demo owner. Production must fail closed.
 * No environment should enable it implicitly.
 */
function assertDemoMode(env) {
  if (!env || env.ALLOW_DEMO_AUTH !== 'true') {
    throw new Error('Demo API disabled. Set ALLOW_DEMO_AUTH=true only for isolated local development.');
  }
  if (env.NODE_ENV !== 'development' && env.NODE_ENV !== 'test') {
    throw new Error('Demo API requires NODE_ENV=development or test; production/unknown mode is forbidden.');
  }
}
module.exports = { assertDemoMode };
