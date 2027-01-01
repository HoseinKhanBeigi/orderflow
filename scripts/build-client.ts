import * as esbuild from 'esbuild';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

export async function buildClient(watch = false): Promise<void> {
  const options: esbuild.BuildOptions = {
    absWorkingDir: root,
    entryPoints: {
      'client.bundle': join(root, 'src/client/browser-hub.ts'),
    },
    outdir: join(root, 'public'),
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    sourcemap: true,
    logLevel: 'warning',
    define: {
      'process.env.NODE_ENV': '"production"',
      'process.env.EXCHANGES': '"binance"',
      'process.env.SPOT_EXCHANGES': '"binance"',
      'process.env.DATABASE_URL': '""',
      'process.env.SYMBOLS': '""',
    },
    alias: {
      ws: join(root, 'src/client/browser-ws.ts'),
    },
    banner: {
      js: 'var process = globalThis.process || { env: {} };',
    },
  };

  // STERM research layer, effort–response disagreement and market context as small ES modules that public/app.js imports.
  const stermOptions: esbuild.BuildOptions = {
    absWorkingDir: root,
    entryPoints: {
      sterm: join(root, 'src/footprint/sterm.ts'),
      disagreement: join(root, 'src/footprint/disagreement.ts'),
      'market-context': join(root, 'src/footprint/market-context.ts'),
      'agreement-migration': join(root, 'src/footprint/agreement-migration.ts'),
    },
    outdir: join(root, 'public'),
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    logLevel: 'warning',
  };

  if (watch) {
    const ctx = await esbuild.context(options);
    await ctx.watch();
    const stermCtx = await esbuild.context(stermOptions);
    await stermCtx.watch();
    return;
  }
  await esbuild.build(options);
  await esbuild.build(stermOptions);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await buildClient(process.argv.includes('--watch'));
}
