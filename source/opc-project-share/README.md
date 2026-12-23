# Project Collaboration — entry plugin (`opc-project-share`) — review snapshot

A small PenguinHarness plugin that adds the **Shared Projects / 协作项目** entry to the App
Center and embeds the standalone collaboration app (`source/project-collab/`) in an iframe.

## What it does

- Declares the plugin card (`Shared Projects` / `协作项目`) and the `ProjectShareModule`.
- Serves the iframe wrapper under `/api/project-share/ui/*` (admin-only) and embeds the local
  collaboration app at `http://localhost:18792/`.
- Does not proxy requests, hold credentials or share the host's login with the app: the
  collaboration app has its own accounts and database.

## Layout

```
package.json, tsconfig.json, ifaces.json, icon.svg
src/index.ts        plugin card declaration
src/server.ts       admin-only route + iframe
ui/                 iframe wrapper (HTML / JS / CSS)
build/build.mjs     local build script
```

## Review-snapshot notes

- The previous "Project Share" (0.2.0) and compiled `dist/` output are not included.
- The app URL is hard-coded to `http://localhost:18792/`; upstream would probably make this a
  setting.
- MIT prototype, version 0.3.0.

## License

Local prototype under MIT; to be aligned with the repository's Apache-2.0 terms if merged.
