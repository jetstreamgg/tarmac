import { register } from 'node:module';

// Workers load the suite as ESM. `@/` is a TypeScript path, which tsx does not resolve.
register('./alias-resolver.mjs', import.meta.url);
