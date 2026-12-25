# Dependency audit — reviewed ignores (2026-10-31)

`pnpm audit --prod` (CI, `.github/workflows/ci.yml`) fails on any known
production advisory **except** the ones below, listed in
`package.json → pnpm.auditConfig.ignoreGhsas`. Each has no compatible fix
today; all others were fixed by upgrading (next 15.5.28, axios 1.21,
multer 2.5, joi 17.13.9, compression 1.8.2, morgan 1.12.1, react-router-dom
6.30.6) or by `pnpm.overrides` inside the same major (proxy-addr,
body-parser, engine.io, fast-uri, ip-address, node-forge, @fastify/busboy,
@grpc/grpc-js, brace-expansion, follow-redirects, shell-quote, @xmldom/xmldom,
nanoid, source-map-js, sharp, qs, postcss, postcss-selector-parser, undici,
js-yaml). Before: 154 advisories (5 critical, 85 high). After: 0 unignored.

| GHSA | Package (where) | Why it is ignored | Revisit when |
|---|---|---|---|
| GHSA-mrhx-c7xc-m3w5 | zod 3.25 (website) | Fixed only in zod 4 (breaking API). zod runs in the browser for form checks; a "huge input" can only slow the user's own tab. | Moving the website forms to zod 4 |
| GHSA-5p2g-fcmc-qvqq, GHSA-w3rx-r6r6-pgpr | image-size 1.2.1 (customer-app, Expo tooling) | Fixed only in 2.x, which Expo's tooling does not support. Reads our own image assets at build time. | Expo SDK upgrade |
| GHSA-qr28-fpjm-wq7f, GHSA-vcc3-ghjq-m6fr | decode-uri-component 0.2.2 (customer-app via react-navigation → query-string 7) | Fixed versions are ESM-only and break query-string 7 (CJS). Decodes deep-link params on the user's own phone. | react-navigation moves to query-string 8+ |
| GHSA-wrjc-x8rr-h8h6, GHSA-337j-9hxr-rhxg | react-router 6.30 (admin panel) | Fixed only in react-router 7 (major). Admin links/routes are defined by the app, not by user input. | Admin panel router upgrade to v7 |
| GHSA-gcqx-w48m-w2h4 | deepmerge 4.3.1 (customer-app tooling) | No fixed version published. Low severity, build tooling. | A fixed release |
| GHSA-g3hv-75wg-m249 | minimatch < 11 (build/test tooling) | Fix only in 11 (major) used by eslint/jest/glob chains; patterns are ours. | Tooling upgrades |
| GHSA-3g3m-2fjr-6pw4 | glob < 14.0.2 (build/test tooling) | Fix only in 14 (major); build-time only. | Tooling upgrades |
| GHSA-474x-hrwr-fgx4 | fast-xml-parser < 5.12 (backend via firebase-admin → @google-cloud/storage) | Low severity (slow parse of a malformed XML document). The fix is only in 5.x, a major jump for a parser used solely by the Google Cloud Storage client — which this backend never calls (files go to Supabase Storage). | firebase-admin ships a storage client on fast-xml-parser 5 |

## Added 2026-12-20

Between 29 Nov and 20 Dec 2026 new advisories were published against packages
already in the tree: `pnpm audit --prod` went from 0 unignored to 47 (13
packages), and the full audit showed 3 critical. Fixed by upgrading inside the
same major through `pnpm.overrides`: tar 7.5.24, ws 8.23 / 7.5.14 / 6.2.7,
engine.io 6.6.13, protobufjs 7.6.6, node-forge 1.4.4, websocket-driver 0.8.3,
cross-spawn 7.1.1, semver 7.8.6 / 6.3.2, terser 5.51.3, fast-xml-parser 5.12.1;
and the admin panel's dev server moved to vite 6.4.6 (the critical
"network-exposed dev server" advisory has no fix in vite 5). After: 0 critical,
0 unignored in production. The ones below have no compatible fix.

| GHSA | Package (where) | Why it is ignored | Revisit when |
|---|---|---|---|
| GHSA-25mm-r35j-6hgm, GHSA-mhqm-9wj8-w7r4, GHSA-jmj2-9c5q-vw73, GHSA-hqgx-p3r3-2cfg, GHSA-gvrf-jx37-rjv5, GHSA-6wwr-g865-f46r, GHSA-4pf9-5fpx-xmr6, GHSA-3wwj-8j6r-q339, GHSA-98v3-7xjr-fg83, GHSA-wpwg-r92p-fjjh, GHSA-rgjp-p5j7-w36x, GHSA-qv2w-fc3h-pm27, GHSA-p96f-8xj2-g85p, GHSA-mpg7-vg3p-wc3m, GHSA-ffhw-4r4q-5cwv, GHSA-7c32-79xj-j3jp, GHSA-72fp-85cc-g945, GHSA-xm6h-2993-3ch9, GHSA-9hmx-4f52-v64x, GHSA-9239-v992-p74f, GHSA-5qxq-cgm8-6j7r, GHSA-343g-5v7x-x325 | tar 7.5.24 (customer-app / rider-app, only through `@expo/cli`) | All fixed only in tar 8, which needs Node 22 (CI, the EAS build image and `@expo/cli` 54 are on Node 20 and tar 7). tar is used by the Expo command-line tool at build time to unpack Expo's own project template from npm; it is not in the apps, the website or the API, and never unpacks a file a user supplies. | Expo SDK whose CLI uses tar 8 / the toolchain moves to Node 22 |
| GHSA-qxr8-q827-836c, GHSA-c6wh-w8c3-cv3g | glob < 14.0.6 (build / migration tooling: `@expo/cli`, `node-pg-migrate`) | Fixed only in glob 14 (major). The patterns and `ignore` lists are written in our own scripts and tool configs — nothing a visitor sends reaches them. | Tooling upgrades |
| GHSA-c859-jr93-m5j4 | minimatch < 11.0.8 (same tooling chains) | Fixed only in minimatch 11 (major). Concerns `minimatch.escape()` on untrusted text; the tools escape our own file names. | Tooling upgrades |
| GHSA-7m2v-44vx-v55w, GHSA-x8j4-g9rr-8j87 | react-router 6.30 (admin panel) | Fixed only in react-router 7 (major). The open redirect needs `redirect()` with attacker text — the panel does not call `redirect()` at all, and its one post-login redirect goes through `safeAdminRedirect`. The slow-match issue needs a crafted address typed into the admin's own browser; it can only slow that tab. | Admin panel router upgrade to 7 |

## Fixed 2026-12-25

New moderate advisories turned the CI audit red: axios (GHSA-26pv-57r2-4g6r, fixed by ^1.22.0 in every
workspace) and postcss-selector-parser under tailwindcss (GHSA-67xj-gfww-g738, override raised to ^6.1.6).
Both inside the same major. Nothing was added to the ignore list.
