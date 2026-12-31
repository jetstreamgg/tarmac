import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const srcRoot = fileURLToPath(new URL('../../webapp/src/', import.meta.url));

const resolveAt = specifier => {
  const target = path.join(srcRoot, specifier.slice(2));
  const candidates = [
    target,
    `${target}.ts`,
    `${target}.tsx`,
    `${target}.js`,
    `${target}.mjs`,
    path.join(target, 'index.ts'),
    path.join(target, 'index.tsx')
  ];
  return candidates.find(file => existsSync(file) && statSync(file).isFile());
};

export async function resolve(specifier, context, nextResolve) {
  if (!specifier.startsWith('@/')) return nextResolve(specifier, context);
  const file = resolveAt(specifier);
  if (!file) throw new Error(`Cannot resolve ${specifier}`);
  return { url: pathToFileURL(file).href, shortCircuit: true };
}
