# VoxMind — Frontend

Next.js 16 client for **VoxMind** (FYP-F25-04). See the [root README](../README.md)
for the project overview.

Two surfaces in one app:

- **Public site** — landing, about, services, contact
- **The app** (`/app`) — upload, result view, documents, history, system & tier,
  settings, and the first-run setup wizard

## Setup

```bash
npm install
cp .env.example .env.local      # NEXT_PUBLIC_API_BASE_URL=http://localhost:8000
npm run dev
```

Open <http://localhost:3000>.

> **Keep the port at 3000.** The backend's CORS allowlist contains
> `http://localhost:3000` and nothing else, so moving the port makes every request
> fail with an opaque CORS error that looks like a frontend bug.

The backend must be running first — see [`../backend/README.md`](../backend/README.md).

## Stack

| | |
|---|---|
| Framework | **Next.js 16** (App Router) + React 19 |
| Language | **TypeScript** — typed against the FastAPI OpenAPI contract |
| Styling | **Tailwind CSS v4** (CSS-first: tokens live in `globals.css` under `@theme`) |
| Server state | **TanStack Query** |
| Client state | **Zustand** (audio player, preferences) |
| Forms | **React Hook Form** + **Zod** |
| Toasts | **sonner** |

Three version-specific details the code depends on:

1. Route-level redirects live in **`proxy.ts`** — Next 16 renamed `middleware.ts`
   and its exported function to `proxy`, and does not support the edge runtime there.
2. `params` and `searchParams` are **async**, unwrapped with React `use()`.
3. Tailwind v4 is CSS-first — there is deliberately **no `tailwind.config.js`**.

Fonts are self-hosted at build time via `next/font/google`, so the running app — and
its Docker container — makes **no outbound font request**, preserving the offline
posture.

## Structure

```
frontend/
├── app/
│   ├── (marketing)/    public site
│   ├── (auth)/         login, signup, verify-email, forgot/reset password
│   └── (app)/app/      the authenticated app
├── components/         ui/, files/, marketing/, settings/, layout/
├── lib/
│   ├── api/            typed client + endpoint wrappers
│   ├── hooks/          queries.ts (TanStack Query hooks)
│   └── utils/
└── types/api.ts        API contract types + status helpers
```

## Things worth knowing

**Audio needs a blob, not a `src`.** The stream endpoint requires an
`Authorization` header, which a bare `<audio src>` cannot send — so the player
fetches the stream as a blob and sets it as an object URL.

**Jobs are polled, not pushed.** The backend runs processing in `BackgroundTasks`,
so `POST` returns *before* the work starts. The UI holds a brief optimistic
"running" state, then polls the cheap `/status` endpoint and refetches the full
record only when the status actually changes. Polling pauses while the tab is
hidden and resumes on return — so a tab left open all afternoon doesn't hammer the
backend.

**The UI degrades with the tier.** Explain is disabled on Tier C rather than failing
on click, and the result view explains *why* instead of surfacing an error.

**Stale outputs are flagged.** The image pass rewrites `extracted_text`, so a
summary generated beforehand describes content the user is no longer looking at.
The API returns timestamps that let the UI warn instead of quietly serving a stale
result.

## Scripts

```bash
npm run dev      # dev server
npm run build    # production build
npm run lint     # eslint
npm test         # vitest (16 tests)
```

> **Working on this codebase?** Read [`AGENTS.md`](AGENTS.md) first — Next.js 16
> has breaking changes from earlier versions, and the guides in
> `node_modules/next/dist/docs/` are the authority.
