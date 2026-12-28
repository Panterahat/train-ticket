import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { APP_VERSION } from '../src/version';

describe('Version Synchronization & CI Integrity', () => {
  it('keeps package.json and APP_VERSION strictly synchronized', () => {
    const pkg = JSON.parse(readFileSync(resolve(process.cwd(), 'package.json'), 'utf-8')) as {
      version: string;
      author: string;
    };

    expect(pkg.version).toBe(APP_VERSION);
    expect(pkg.author).toBe('hredhayxz');
  });

  it('ships CI workflow covering typecheck, lint, tests, and web build', () => {
    const ciPath = resolve(process.cwd(), '.github/workflows/ci.yml');
    expect(existsSync(ciPath)).toBe(true);

    const ciYaml = readFileSync(ciPath, 'utf-8');
    expect(ciYaml).toContain('npm run typecheck');
    expect(ciYaml).toContain('npm run lint');
    expect(ciYaml).toContain('npm run test:coverage');
    expect(ciYaml).toContain('npm run build');
  });
});
