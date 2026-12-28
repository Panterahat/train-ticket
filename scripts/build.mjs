import { resolve, dirname } from 'node:path';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');

async function runBuild() {
  await build({
    root: rootDir,
    configFile: resolve(rootDir, 'vite.config.ts'),
  });

  // Explicitly verify SiteGround/Apache deployment files are present in dist/
  const htaccessSrc = resolve(rootDir, 'public', '.htaccess');
  const htaccessDest = resolve(rootDir, 'dist', '.htaccess');
  if (existsSync(htaccessSrc) && !existsSync(htaccessDest)) {
    copyFileSync(htaccessSrc, htaccessDest);
  }
  const phpSrc = resolve(rootDir, 'public', 'api', 'shohoz.php');
  const phpDest = resolve(rootDir, 'dist', 'api', 'shohoz.php');
  if (existsSync(phpSrc) && !existsSync(phpDest)) {
    mkdirSync(dirname(phpDest), { recursive: true });
    copyFileSync(phpSrc, phpDest);
  }
  if (!existsSync(htaccessDest) || !existsSync(phpDest)) {
    throw new Error('Missing SiteGround deployment files (dist/.htaccess or dist/api/shohoz.php).');
  }

  // Print transparent JS bundle size report
  const jsFiles = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      const full = resolve(dir, entry);
      if (statSync(full).isDirectory()) {
        walk(full);
      } else if (entry.endsWith('.js')) {
        const rawBuf = readFileSync(full);
        jsFiles.push({
          file: full.replace(`${resolve(rootDir, 'dist')}\\`, '').replace(`${resolve(rootDir, 'dist')}/`, ''),
          bytes: rawBuf.length,
          gzipBytes: gzipSync(rawBuf).length,
        });
      }
    }
  };
  walk(resolve(rootDir, 'dist'));

  let coreJsBytes = 0;
  let coreJsGzipBytes = 0;
  for (const item of jsFiles) {
    if (!item.file.includes('trains-data')) {
      coreJsBytes += item.bytes;
      coreJsGzipBytes += item.gzipBytes;
    }
  }

  console.log('\n=== BD Rail Matrix Web Bundle Report ===');
  for (const item of jsFiles) {
    console.log(
      `  ${item.file.padEnd(26)} ${(item.bytes / 1024).toFixed(2).padStart(6)} KB  (gzip: ${(item.gzipBytes / 1024).toFixed(2)} KB)`,
    );
  }
  console.log(
    `  Core JS Total (excl. data): ${(coreJsBytes / 1024).toFixed(2)} KB  (gzip: ${(coreJsGzipBytes / 1024).toFixed(2)} KB)\n`,
  );
}

runBuild().catch((err) => {
  console.error(err);
  process.exit(1);
});
