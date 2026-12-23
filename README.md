# PenguinHarness plugins — review package

This package accompanies a contribution proposal to the **PenguinHarness** project
(`Prism-Shadow/penguin-harness`). It contains three plugins built natively on PenguinHarness,
with a focus on **Company Mode** and on letting external AI tools and outside collaborators
join a company.

- **Prepared by:** Shuaishuai Li (李帅帅 / Alan Li) — GitHub [Handsome5201314](https://github.com/Handsome5201314), personal site <https://xiaozhiserver.cloud/>
- **Date:** 2026-12-23
- **Public copy:** <https://github.com/Handsome5201314/penguin-harness-plugins-proposal>
- **Read first:** [`CONTRIBUTION_PROPOSAL.md`](CONTRIBUTION_PROPOSAL.md)

## Contents

```
screenshots/   Icons and UI screenshots (7 files)
source/        Sanitized source snapshot of the three plugins
CONTRIBUTION_PROPOSAL.md
README.md
```

| Plugin | Folder | Form factor |
| --- | --- | --- |
| Company Control Console (`opc-company-gateway`) | `source/opc-company-gateway/` | Native PenguinHarness server plugin + workbench (TypeScript / React) |
| Model Access (`workbuddy-model-hub`) | `source/workbuddy-model-hub/` | Native PenguinHarness server plugin + workbench (TypeScript / React) |
| Project Collaboration (`opc-project-share` + `project-collab`) | `source/opc-project-share/`, `source/project-collab/` | Entry plugin (TypeScript) + standalone Docker app (Python / Starlette / SQLite) |

## Sanitization and omissions

This is a **review snapshot**, not a release. Before export:

- Internal domains, absolute local paths, server IP addresses, SSH/tunnel configuration,
  deployment scripts and credentials-bearing files (`public.env`, private ops scripts)
  were removed or replaced with `example.com` / `C:\workspace` placeholders.
- Personal contact details found in the original READMEs were removed.
- Large UI background images (`hq.jpg`, `hq.png` in the gateway workbench) were omitted.
- This snapshot keeps the local **MIT** license and the local package names. Any upstream
  contribution will follow the repository's license (Apache-2.0), naming and packaging rules.
- Unit tests were not included in this snapshot; the source is the working code as it runs
  on the author's own PenguinHarness instance.

## Status

Working prototypes, not upstream-ready. The code and UI strings are largely Chinese, some
defaults are specific to the author's setup, and it has not been adapted to
`.github/CONTRIBUTING.md` yet. The proposal asks the maintainers which part is worth
upstreaming and through which route.

## License

Source files retain their local MIT license intent for this review snapshot. Licensing of any
merged contribution is to be agreed with the maintainers.
