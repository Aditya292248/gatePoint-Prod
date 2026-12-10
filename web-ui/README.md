# Gatepoint web UI

The React + Vite + Tailwind app: the landing page, sign-in, the MCP consent screen, the demo pages and the signed-in dashboard.

## Run it

From the repository root (`pnpm install` first):

```bash
pnpm --filter @gatepoint/web dev         # http://localhost:5173
pnpm --filter @gatepoint/web test
pnpm --filter @gatepoint/web typecheck
pnpm --filter @gatepoint/web build
```

The app calls the gateway at `VITE_API_URL`, read at build time (see `.env.example`; default `http://localhost:3000`). `/` means the page's own origin, which is how the Docker image's nginx serves it.

## Layout

| Path                            | What it is                                                                                                |
| ------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `src/App.tsx`, `src/main.tsx`   | Routes and entry point. Everything but the landing page loads on demand.                                  |
| `src/landing/`                  | The landing page's sections and calls to action.                                                          |
| `src/pages/`                    | Sign-in, docs, the consent screen and the demo welcome page.                                              |
| `src/app/`                      | The signed-in app: `shell/`, `pages/`, `data/` (gateway fetchers), `ui/`.                                 |
| `src/ui/`                       | The shared UI kit (buttons, dialogs, drawers, toasts).                                                    |
| `src/services/`, `src/context/` | Sign-in, consent, demo and Slack API calls, and the signed-in user context.                               |
| `src/config.ts`                 | Build-time settings (`API_BASE_URL`) and the repository URL.                                              |
| `public/`                       | `setup.md` (a copy of `docs/setup/AGENT_SETUP.md`: `pnpm --filter @gatepoint/setup sync`) and `llms.txt`. |
