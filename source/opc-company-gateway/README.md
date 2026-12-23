# Company Control Console (`opc-company-gateway`) — review snapshot

A native PenguinHarness server plugin + workbench that lets a Company Mode organization
onboard **external AI executors** and give them real work.

## What it does

- **External executor registry** — register agents such as WorkBuddy, Codex, Claude Code or a
  custom executor, each with its own identity, owner and status.
- **One-time pairing** — an executor trades a single-use pairing code for its own bearer token;
  only the SHA-256 of the token is stored.
- **Company roles and company cards** — the CEO, WorkBuddy / Codex executors and paired
  personal entries share one company role model. The company-card view shows a deliberately
  limited slice of company state (no private chats, credentials, raw attachments or other
  executors' queues).
- **Native tickets** — dispatch, claim / lease, progress, result return, review and rework;
  budgets and circuit breakers are checked server-side; starting billable work requires the
  owner's explicit confirmation.
- **Workbench** — a React UI covering the decision inbox, pixel office, organization map,
  projects, tickets, company card, personal pairing, onboarding, operations and settings.
- **Local protocol surface** — executors talk to a local HTTP endpoint (`127.0.0.1:7369` by
  default) with their own bearer token; the management surface is authenticated as the project
  owner.

## Layout

```
package.json, tsconfig.json, ifaces.json, icon.svg
src/                         plugin entry
workbenches/gateway/         server module (TypeScript) + ui/ (React workbench)
```

## Review-snapshot notes

- Internal domains, absolute paths and personal URLs were replaced with `example.com` /
  `C:\workspace` placeholders. Default executor onboarding prompts that contained an internal
  domain are therefore placeholders and will not work without configuration.
- Runtime data, caches, unit tests, and the large UI background images (`hq.jpg`, `hq.png`) are
  not included; parts of the office UI will look unstyled without them.
- The code is the author's working prototype (version 3.11.0). It is not yet adapted to the
  upstream repository's English, packaging and test conventions.

## License

Local prototype under MIT; to be aligned with the repository's Apache-2.0 terms if merged.
