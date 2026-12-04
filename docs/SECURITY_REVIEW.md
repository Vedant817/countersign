# Security review — 4 December 2026 (IST)

Priority f, part 2; branch `prod/real-users`. Main remains frozen at `eb05a31`.
The route-by-route review and final acceptance evidence are completed below in the final security pass.

## Dependency audit

The initial real `pnpm audit` returned exit 1: **29 vulnerabilities; 1 low, 17 moderate, 8 high,
3 critical**. Registry versions and the advisory patch ranges were checked before changing pins.

Patched within the installed major versions: Next/ESLint config 16.4.5, Zod 4.6.6, Undici 7.30.1,
Vite 8.3.3 and cross-spawn 7.1.0. Overrides are version-scoped in `pnpm-workspace.yaml`; the global
one-day release-age policy remains enabled. Manifest pins and `pnpm-lock.yaml` agree.

The Next patch addresses the affected Next 16 range in
[GHSA-2464-fhr4-w9xw](https://github.com/advisories/GHSA-2464-fhr4-w9xw). Zod's patched version is
documented in [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5), and
cross-spawn's Windows fix in [GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m).

After the changes, `pnpm audit --json` returned exit 1 with this actual summary:

```json
{ "info": 0, "low": 0, "moderate": 3, "high": 0, "critical": 0 }
```

The remaining moderate advisories are esbuild under drizzle-kit
([GHSA-67mh-4wv8-2f99](https://github.com/advisories/GHSA-67mh-4wv8-2f99)) and minimatch 10 under
TypeScript ESLint ([GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249),
[GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4)). Their published fixes require
esbuild 0.25+ and minimatch 11.0.8+, outside these callers' existing compatibility ranges. This pass
does not force those breaking development-tool upgrades. This is not a zero-advisory claim.
