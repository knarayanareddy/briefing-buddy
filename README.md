# My Morning Brief — AI Executive Briefing Cockpit

> Transform raw data feeds into a cinematic, grounded, actionable daily briefing — with voice interaction, agentic verification, and narrated video playback.

🌐 **Live Demo**: [mymorningbriefer.lovable.app](https://mymorningbriefer.lovable.app)

---

## What It Does

My Morning Brief aggregates your data sources (email, calendar, GitHub, news, stocks, weather, Slack) and synthesizes them into a multi-segment **video briefing** — narrated, cited, and actionable. Think of it as your personal AI news anchor that knows your priorities.

### Key Capabilities

- 🎬 **Cinematic Briefings** — AI-generated multi-segment video with avatar presenter, b-roll imagery, and narrated dialogue
- 🔗 **Grounded Intelligence** — Every claim cites a `synced_item`; hallucinated sources are rejected at validation time
- 🎙️ **Voice Barge-In** — Pause playback mid-briefing, ask "What's the key risk here?", get a cited answer, then resume
- 🔍 **Deep Dive Agent** — Click into any segment for an agentic fact-check with tool traces and verdicts
- ⚡ **Agentic Actions** — AI proposes actions (create GitHub issue, send Slack message); you approve before execution
- 🔊 **ElevenLabs Narration** — Professional TTS with caching; falls back to Web Speech API
- 📊 **10 Briefing Modules** — Weather, Calendar, Inbox Triage, GitHub PRs, GitHub Mentions, AI News, Newsletters, Focus Plan, Watchlist Alerts, Jira Blockers
- 🔒 **Zero-Trust Security** — RLS on all tables, encrypted connector tokens (AES-GCM), PII masking before LLM calls, idempotent action execution

---

## Architecture

```
┌────────────────────────────────────────────────────────────────────┐
│                        FRONTEND (React + Vite)                     │
│  ┌──────────┐  ┌──────────┐  ┌──────────┐  ┌───────────────────┐  │
│  │ Briefing  │  │Connectors│  │ Builder  │  │  Voice Overlay    │  │
│  │ Player    │  │Dashboard │  │ (Profiles│  │  (Barge-in Q&A)   │  │
│  │ + Actions │  │ + Health │  │ +Modules)│  │  + Deep Dive      │  │
│  └─────┬────┘  └────┬─────┘  └────┬─────┘  └────────┬──────────┘  │
│        │            │             │                  │              │
└────────┼────────────┼─────────────┼──────────────────┼──────────────┘
         │            │             │                  │
    ┌────▼────────────▼─────────────▼──────────────────▼────┐
    │              EDGE FUNCTIONS (Deno)                      │
    │  ┌─────────────┐  ┌──────────────┐  ┌──────────────┐  │
    │  │generate-    │  │sync-*        │  │deep-dive-run │  │
    │  │script       │  │(rss/github/  │  │briefing-voice│  │
    │  │(planner →   │  │ calendar/    │  │tts-scene     │  │
    │  │ realizer →  │  │ gmail/stocks/│  │actions-*     │  │
    │  │ validator)  │  │ weather/     │  │              │  │
    │  │             │  │ slack)       │  │              │  │
    │  └──────┬──────┘  └──────┬──────┘  └──────┬───────┘  │
    │         │                │                │           │
    │  ┌──────▼────────────────▼────────────────▼───────┐   │
    │  │  orqClient (PII mask → retry → fallback)       │   │
    │  └──────────────────────┬─────────────────────────┘   │
    │                         │                              │
    └─────────────────────────┼──────────────────────────────┘
                              │
                 ┌────────────▼────────────┐
                 │  Lovable AI Gateway     │
                 │  (Gemini / GPT-5)       │
                 └─────────────────────────┘
    ┌─────────────────────────────────────────────────────┐
    │                  DATABASE (Postgres)                  │
    │  synced_items │ briefing_scripts │ actions            │
    │  deep_dive_runs │ tts_audio_cache │ connector_*      │
    │  rendered_segments │ render_jobs │ briefing_profiles  │
    │  ─────────────────────────────────────────────────    │
    │  RLS: auth.uid() = user_id on all user tables        │
    │  Vault: connector_secrets (AES-GCM encrypted)        │
    │  Cron: pg_cron + pg_net for scheduled sync           │
    └─────────────────────────────────────────────────────┘
```

> **Note:** scheduled sync/briefings require a one-time manual cron setup —
> no migration installs it. See [docs/scheduling.md](docs/scheduling.md).

---

## End-to-End Demo Flow

1. **Sign up / Sign in** → redirected to `/today` (Today page)
2. **Configure connectors** → `/connectors`: add RSS feeds, connect GitHub (OAuth), connect Google (OAuth), connect Slack (OAuth), set weather location, add stock tickers
3. **Create a briefing profile** → `/builder`: name it, enable modules (Weather, Calendar, News, GitHub PRs, Stocks, etc.), customize settings per module
4. **Generate briefing** → `/today`: select profile → "Synthesize" → watch the AI planner + realizer produce segments (cached if data unchanged via plan-hash)
5. **Render video** → click "Render" → Fal.ai generates avatar videos, Runware generates b-roll imagery, segments assemble into a playable briefing
6. **Play briefing** → click Play; navigate segments with timeline; view action cards per segment
7. **Voice barge-in** → click mic FAB → ask "What's the key risk here?" → see cited answer → click Resume
8. **Deep dive** → expand right panel on any segment → click "Start Deep Dive" → see agent trace timeline + verdict
9. **Execute action** → on an action card, click "Approve" → "Execute" → GitHub issue created / Slack message posted
10. **Narrated mode** → toggle narration → ElevenLabs audio plays per segment (cached after first play)
11. **Share** → generate a share link with optional expiry; recipients see read-only briefing

---

## Connectors

| Connector | Auth Method | Data Synced |
|-----------|-------------|-------------|
| **RSS** | Feed URLs (no auth) | News articles from configured feeds |
| **GitHub** | OAuth 2.0 (custom app) | PRs, mentions, issues, repo activity |
| **Google** | OAuth 2.0 (custom app) | Calendar events, Gmail inbox |
| **Slack** | OAuth 2.0 (custom app) | Channel messages, DMs |
| **Weather** | Open-Meteo (free, no key) | Temperature, conditions, forecast |
| **Stocks** | Yahoo Finance (free) | Price movements, watchlist alerts |

---

## Briefing Modules

| Module | Description | Required Connector |
|--------|-------------|--------------------|
| Local Weather | Current conditions & forecast | Weather (auto) |
| Today's Meetings | Upcoming calendar events | Google (optional) |
| Inbox Triage | High-priority unread emails | Google |
| GitHub PR Reviews | PRs awaiting your review | GitHub |
| GitHub Mentions | Issues/comments where you're @mentioned | GitHub |
| AI News Highlights | Latest AI/tech developments | RSS (optional) |
| Curated Newsletters | Industry newsletter summaries | Google (optional) |
| Daily Focus Plan | Synthesized goals & deep work blocks | None |
| Watchlist Alerts | Stock price movements | None |
| Jira Blockers | Critical tickets & blockers | Jira |

---

## Safety & Security Model

### Grounding
- Every briefing segment **must** cite `grounding_source_id` values from the planner's allowed list
- `validateSegmentGrounding()` rejects hallucinated source references
- Evidence Drawer shows the actual `synced_items` row behind each citation

### Human-in-the-Loop Actions
- AI **proposes** actions (e.g., "Create GitHub issue for this PR")
- User must **approve** before execution
- Server-side execution with `idempotency_key` prevents duplicates

### Idempotency
- `actions.idempotency_key` has a unique constraint
- Re-executing an approved action returns the cached result
- Plan-hash caching: identical data → same briefing (no wasted LLM calls)

### Secret Isolation
- All API keys stored in edge function environment (never in browser)
- Connector tokens encrypted with AES-GCM via `CONNECTOR_SECRET_KEY`
- PII masked before any LLM call or log entry
- Row-Level Security (RLS) on all user-facing tables

---

## Tech Stack

| Layer | Technology |
|-------|------------|
| **Frontend** | React 19, Vite 8, TypeScript 6 (strict), Tailwind CSS 4, shadcn/ui |
| **Backend** | Supabase / Lovable Cloud (Postgres + Deno 2 Edge Functions + Storage + RLS + pg_cron) |
| **Validation** | Zod 4 |
| **AI** | Lovable AI Gateway (Gemini 2.5 Flash / GPT-5) via `orqClient` routing |
| **Avatar Video** | Fal.ai (talking-head generation with 30s timeout) |
| **B-Roll Imagery** | Runware (AI image generation) |
| **Voice Recognition** | Web Speech API (browser-native) |
| **Narration** | ElevenLabs Turbo v2.5 with server-side caching |
| **OAuth** | Custom GitHub, Google, Slack OAuth apps |
| **Routing** | React Router 7 |
| **State** | TanStack Query + React state |
| **Quality** | ESLint 10, Vitest 5, Deno tests, GitHub Actions on Node 24 |

TypeScript is pinned to 6.0.x because `typescript-eslint` 8.x does not support TypeScript 7 yet. Upgrade both together when that peer range changes.

---

## Project Structure

```
src/
├── components/
│   ├── today/          # Briefing player, timeline, controls, voice overlay
│   ├── builder/        # Profile builder (modules, settings, preview)
│   ├── connectors/     # Connector cards, config modals, health dashboard
│   ├── layout/         # App shell, sidebar, header
│   ├── share/          # Share dialog
│   └── ui/             # shadcn/ui primitives
├── pages/              # Route pages (Today, Auth, Connectors, etc.)
├── hooks/              # Custom hooks (narration, voice chat, mobile)
├── lib/                # API client, module catalog, utilities
└── integrations/       # Auto-generated Supabase client & types

supabase/functions/
├── generate-script/    # Briefing planner → realizer → validator
├── start-render/       # Kicks off video rendering pipeline
├── render-worker/      # Processes individual segment renders
├── job-status/         # Polls render progress, unsticks segments
├── sync-*/             # Data sync per connector (rss, github, calendar, etc.)
├── deep-dive-run/      # Agentic fact-check with tool traces
├── actions-*/          # Create, approve, execute AI-proposed actions
├── elevenlabs-tts/     # TTS generation with caching
├── *-oauth-*/          # OAuth flows for GitHub, Google, Slack
└── _shared/            # Shared utilities (config, crypto, planner, etc.)
```

---

## Environment Variables

### Client-side (copy `.env.example` to `.env`)
- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_PUBLISHABLE_KEY`
- `VITE_SUPABASE_PROJECT_ID`

### Server-side Secrets
| Secret | Purpose |
|--------|---------|
| `INTERNAL_API_KEY` | Edge function auth for internal/service calls |
| `CONNECTOR_SECRET_KEY` | 32-byte base64 key for AES-GCM encryption of connector tokens |
| `ELEVENLABS_API_KEY` | Text-to-speech narration |
| `FAL_KEY` | Avatar video generation |
| `LOVABLE_API_KEY` | AI model access through the Lovable AI Gateway |
| `ORQ_API_KEY` | orq.ai routing (optional; falls back to direct gateway) |
| `RUNWARE_API_KEY` | B-roll image generation |
| `VEED_API_KEY` | Optional avatar provider |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | GitHub OAuth app |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google OAuth app |
| `SLACK_CLIENT_ID` / `SLACK_CLIENT_SECRET` | Slack OAuth app |
| `DAILY_GENERATE_LIMIT` / `DAILY_RENDER_LIMIT` | Per-user daily usage caps |
| `AVATAR_PROVIDER` / `ENABLE_RUNWARE` / `MAX_BROLL_SEGMENTS` | Rendering pipeline flags |
| `ALLOW_DUMMY_INTEL` | Enables the demo `seed-dummy-intel` function for JWT callers; keep unset in production |
| `SHARE_LINK_SECRET` | Optional signing secret for share links |
| `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` / `SUPABASE_ANON_KEY` | Runtime Supabase access inside edge functions (set by the platform) |

---

## Documentation

| Document | Description |
|----------|-------------|
| [docs/judging-proof.md](docs/judging-proof.md) | Rubric proof pack — feature-to-criteria mapping |
| [docs/your-brief.md](docs/your-brief.md) | Briefing profile configuration guide |
| [docs/brief-selector.md](docs/brief-selector.md) | Brief selector UX documentation |
| [docs/history-and-playback.md](docs/history-and-playback.md) | History and playback features |
| [docs/scheduling.md](docs/scheduling.md) | Scheduled briefing setup |
| [docs/share-links.md](docs/share-links.md) | Share link generation and access |
| [docs/dev-notes.md](docs/dev-notes.md) | Developer notes and architecture decisions |
| [SECURITY.md](SECURITY.md) | Security model and responsible disclosure |

---

## Quick Start

```bash
# 1. Clone and install (Node.js 22+, npm)
npm install

# 2. Configure browser-visible Supabase values
cp .env.example .env
# set VITE_SUPABASE_URL, VITE_SUPABASE_PUBLISHABLE_KEY, VITE_SUPABASE_PROJECT_ID

# 3. Set server-side secrets in Supabase Edge Function secrets (or Lovable Cloud → Secrets):
# INTERNAL_API_KEY, CONNECTOR_SECRET_KEY, LOVABLE_API_KEY, ELEVENLABS_API_KEY, FAL_KEY, RUNWARE_API_KEY,
# GITHUB_CLIENT_ID/SECRET, GOOGLE_CLIENT_ID/SECRET, SLACK_CLIENT_ID/SECRET

# 4. Apply migrations (supabase db push), then run locally
npm run dev
```

---

## Development

| Command | What it does |
|---|---|
| `npm run dev` | Start the Vite dev server |
| `npm run build` | Production build to `dist/` |
| `npm run build:dev` | Development-mode build |
| `npm run preview` | Preview the production build |
| `npm run typecheck` | `tsc --noEmit` for app and node configs |
| `npm run lint` | ESLint over the repo |
| `npm test` | Vitest unit tests (frontend and shared edge-function tests) |
| `npm run test:watch` | Vitest in watch mode |
| `npm run test:deno` | Deno unit tests for edge functions (Deno 2.x) |

CI (`.github/workflows/ci.yml`) runs install, lint, typecheck, tests and build on
Node 24, plus a Deno lint gate and Deno unit tests on every push/PR to `main`.
`tests/milestone_*` are integration tests requiring live `SUPABASE_URL` +
`SUPABASE_SERVICE_ROLE_KEY` and are not part of the default runs.

---

## Security notes for this revision

- OAuth callbacks verify state (constant-time compare, 10 minute TTL) and check every database write; Google tokens are stored encrypted in `connector_secrets`, never in `connector_configs`.
- `render-worker` accepts only the job owner or an internal-key caller; `seed-dummy-intel` requires an internal key or `ALLOW_DUMMY_INTEL=true`.
- Outbound RSS/connector fetches validate every URL and redirect hop against the SSRF guard.
- Migration `supabase/migrations/20261229000000_security_followups.sql` pins `search_path` and revokes public execute on `acquire_job_lock`, and enables RLS on `cron_secrets`. It has not been executed against a local database in this repo's checks.
- The 2026-11-03 production-readiness review and remediation plan live on the remote branch `docs/production-readiness-review-20261103` under `docs/production-readiness/2026-11-03/` and are not merged into `main`.

## License

No `LICENSE` file is included. All rights are reserved by the repository owner unless a license is added.

---

*Built for hackathon demo — 2026 Project Spark / My Morning Brief*
