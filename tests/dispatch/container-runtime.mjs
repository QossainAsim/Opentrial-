import { createDemoFixture, demoActor } from './demo-fixture.mjs';

export async function createRuntime() {
  const previewDatabase = process.env.ORDERTRAIL_TEST_DATABASE_URL;
  const fixture = await createDemoFixture(previewDatabase ?? process.env.DATABASE_URL, {
    persistForReleaseTest: previewDatabase === undefined,
  });
  return {
    ...fixture,
    readSession: async (request) => request.headers.get('cookie') === 'session=container-smoke' ? demoActor : null,
  };
}
