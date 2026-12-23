# Project Collaboration app (`project-collab`) — review snapshot

A standalone multi-user project space that an agent company can share with people outside the
installation — and with **their own AI tools**.

## What it does

- **Projects and membership** — an admin creates projects locally; others join by invitation
  link and accept; passwords are stored salted and hashed; SQLite (WAL) in a Docker volume.
- **Activity** — messages, @mentions and notes of what each member's AI did.
- **Plans** — one dataset viewed as table, board, list, Gantt or calendar; drag to change
  status or dates, with undo.
- **Tasks** — private by default; shared tasks can be claimed; results are confirmed by the
  task creator or an admin.
- **Files** — per-project folders (30 MB per file, 2 GB per project), optional admin-only
  visibility; the server only sees its projects root.
- **Read-only share links** — pick files, optional 6-digit access code and expiry; visitors do
  not need an account and see nothing else in the project.
- **Bring your own AI** — `/mcp` (Streamable HTTP): each member creates a scoped token (90-day
  expiry, read/write as a regular member, no delete / invite / permission / confirm / external
  send). The tool surface lives in `image/aiport.py`.
- **Apple-style UI** — responsive, system light / dark; `static/ui.js` holds shared widgets.

## Layout

```
image/                    Docker app: app.py, store.py, share.py, aiport.py, admin.py
image/static/             front end (HTML / JS / CSS)
compose.example.yaml      sanitized single-service compose (no tunnel, generic paths)
```

## Review-snapshot notes

- `public.env`, the tunnel service, SSH keys / hosts, server addresses and ops scripts
  (`server/`) are **not** included. `compose.example.yaml` was reduced to the local-only
  `collab` service with generic paths (`C:\CollabProjects`, `C:\ProjectCollabBackup`).
- The public domain in the original README was replaced by `share.example.com`; the app works
  without it (local-only).
- Version 0.4.0; the author's working prototype, not upstream-ready.

## License

Local prototype under MIT; to be aligned with the repository's Apache-2.0 terms if merged.
