import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { APP_NAME, APP_VERSION, getAppBanner } from '../src/version';
import { bootstrapDashboard, initDashboard } from '../src/dashboard';

describe('Project Skeleton & Zero-Dependency Guardrails', () => {
  beforeEach(() => {
    document.body.textContent = '';
  });

  it('exposes accurate application metadata and version banner', () => {
    expect(APP_NAME).toBe('BD Rail Matrix');
    expect(APP_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    expect(getAppBanner()).toBe('BD Rail Matrix v0.0.2');
  });

  it('enforces zero external runtime dependencies in package.json', () => {
    const pkgRaw = readFileSync(resolve(process.cwd(), 'package.json'), 'utf-8');
    const pkg = JSON.parse(pkgRaw) as { dependencies?: Record<string, string> };
    expect(pkg.dependencies ?? {}).toEqual({});
  });

  it('initializes dashboard root cleanly and handles missing DOM/Document safely', () => {
    expect(initDashboard(null)).toBe(false);
    expect(bootstrapDashboard(null)).toBe(false);

    const dashRoot = document.createElement('div');
    dashRoot.id = 'dashboard-root';
    document.body.appendChild(dashRoot);

    expect(initDashboard()).toBe(true);
    expect(bootstrapDashboard(document)).toBe(true);
    expect(dashRoot.dataset.app).toBe('BD Rail Matrix v0.0.2');
  });
});
