import { createRuntime } from './container-runtime.mjs';

const runtime = await createRuntime();
await runtime.close();
