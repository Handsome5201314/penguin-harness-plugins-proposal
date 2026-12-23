# Model Access (`workbuddy-model-hub`) — review snapshot

A native PenguinHarness server plugin + workbench that brings **WorkBuddy** subscriptions
(China and international editions) into a Project as a managed account pool and a local
OpenAI-compatible endpoint.

## What it does

- **Account pool** — discovers local WorkBuddy logins read-only (`.info` files under the
  WorkBuddy auth directories; encrypted fields are decrypted in-process with the installed
  WorkBuddy client's own storage key), deduplicates accounts, keeps China (`cn`) and
  international (`intl`) editions separate, and supports priority, enable / disable and
  "current account".
- **Model catalog** — refreshes the model list from the official WorkBuddy configuration
  endpoints (with a fallback), normalizes credit multipliers, image support and token limits,
  and filters routing-only entries.
- **Per-model image switch** — a local override per edition + model id.
- **Failover** — on 401/403, 429, HTTP errors, timeouts or upstream error envelopes, retries
  with the next available account of the same edition in priority order and records the switch
  in the operation log.
- **Manual daily check-in** — only on explicit button click, at most once per account per day;
  no background timers.
- **Local chat proxy** — an OpenAI Chat Completions-compatible endpoint (streaming SSE and
  non-streaming) bound to `127.0.0.1` (default port 7385, falling back up to 7409), using a
  placeholder local key (`wb-hub-local`). Normalizes tool schemas, `tool_choice`, image input
  and a conservative retry on channel-limit errors.
- **Project model sync** — writes the catalog into the Project model table under the
  `workbuddy` group with the local proxy as provider; preserves other providers and existing
  `workbuddy-cli` rows.

## Security notes

- Local login state is read-only: the plugin does not modify WorkBuddy login files, does not
  refresh tokens, and never returns access tokens to the page or logs (`hasToken` only).
- The local proxy listens on loopback only and requires the placeholder key.
- The snapshot contains no credentials, no state file and no local auth data.

## Layout

```
package.json, tsconfig.json, ifaces.json, icon.svg
src/                         plugin entry
workbenches/workbuddy/       server module, WorkBuddy adapters, chat proxy, ui/ (React)
docs/api.md                  workbench API reference (sanitized)
```

## Review-snapshot notes

- The original README was replaced with this summary; personal contact details were removed.
- Version 0.1.0 is a working prototype. Comments and UI strings are largely Chinese, and it is
  not yet adapted to upstream conventions (English, `use-` naming for third-party products,
  tests, changelog).
- This snapshot does not include `.env`, logs or test fixtures.

## License

Local prototype under MIT; to be aligned with the repository's Apache-2.0 terms if merged.
