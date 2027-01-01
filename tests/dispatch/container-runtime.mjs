import { createDemoFixture, demoActor } from './demo-fixture.mjs';

export async function createRuntime() {
  const fixture = await createDemoFixture(process.env.ORDERTRAIL_TEST_DATABASE_URL);
  return {
    ...fixture,
    readSession: async (request) => request.headers.get('cookie') === 'session=container-smoke' ? demoActor : null,
  };
}
