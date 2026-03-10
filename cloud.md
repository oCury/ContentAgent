# Faceless Video Automation Agent: System Architecture

## 🎯 Objective
An autonomous agent designed to mine YouTube Shorts trends, validate profitable niches, process media (either by repurposing existing viral clips or generating new ones via Veo 3.1), and ensure strict compliance with YouTube's monetization policies.

## 🏗️ Tech Stack
- **Framework:** Next.js 15 (App Router) + TypeScript
- **Database:** Prisma ORM + PostgreSQL (for state machine and lifecycle management)
- **Browser Automation:** Playwright (Incognito mode for unbiased scraping)
- **AI Engine:** Gemini 3.1 Pro (Niche evaluation, retention-focused scripting, and policy auditing)
- **Video Engine:** Veo 3.1 (Video generation) + FFmpeg (Local media assembly)
- **Task Orchestration:** Node Cron or BullMQ for daily mining routines.

## 🗂️ Data Domain (Entities)
- `Niche`: { name, viabilityScore, trendStatus, lastAnalyzed }
- `TrendSource`: { originalUrl, viewCount, publishDate, platform, rawVideoPath }
- `VideoProject`: { title, script, status: [MINED, SCRIPTED, ASSETS_READY, RENDERING, PUBLISHED], compliancePassed: boolean }

## 🛡️ The AI Jail (Sandboxing)
The agent operates securely within a Docker container equipped with:
1. Node.js runtime.
2. Playwright with Chromium dependencies.
3. FFmpeg binaries for media processing.
4. A mounted volume at `/storage` for raw and processed media assets.
5. During the development and testing phase of standalone background services, the Docker container must use a keep-alive command (e.g., `tail -f /dev/null`) to remain running, preventing premature crashes due to incomplete web server setups.
6. After adding or updating dependencies in `package.json`, the Docker image **must** be rebuilt and the anonymous `node_modules` volume purged to avoid stale module errors. Run: `docker-compose down -v && docker-compose up -d --build`.
7. The Playwright Docker base image version **must** match the `playwright` npm package version to avoid browser binary mismatches (e.g., `mcr.microsoft.com/playwright:v1.58.2-jammy` for `playwright@^1.58.0`).
8. All `page.evaluate()` calls **must** use string-based expressions (template literals) instead of function callbacks, to prevent `tsx`/esbuild `__name` injection errors in the browser context. DOM parsing logic should run in Node.js.

## ⚙️ Core Modules
1. **Miner Module:** Opens an incognito Playwright instance -> navigates to YT Shorts -> filters by "This Month" -> infinitely scrolls to capture videos with > 1.5M views.
2. **Compliance Module:** Daily task where Gemini 3.1 Pro audits the latest YouTube Monetization Policies and cross-references generated scripts/assets to prevent "Content ID" flags or "Low Effort Content" strikes.
3. **Production Module:** Decides media strategy. If repurposing is viable, downloads via internal scraper. If original content is needed, prompts Veo 3.1 to generate 5-second B-roll clips for each script paragraph (targeting a 40-60s total runtime).

## ⚠️ Known Issues & Prisma Gotchas

### JSON Column Null Queries
When querying Prisma `Json?` columns for empty/null states, you **cannot** use a direct `null` assignment like `{ imagePaths: null }`. This will throw a validation error: `Argument imagePaths must not be null`.

**Solution:** Use `Prisma.JsonNullValueFilter` constants:
```typescript
import { Prisma } from '@prisma/client';

// To find records where a JSON field is NULL (never set):
where: {
  imagePrompts: { not: Prisma.JsonNullValueFilter.DbNull },
  OR: [
    { imagePaths: { equals: Prisma.JsonNullValueFilter.DbNull } },
    { imagePaths: { equals: Prisma.JsonNullValueFilter.JsonNull } }
  ]
}
```

- `DbNull` — The column is SQL `NULL` (never set).
- `JsonNull` — The column contains the JSON literal `null`.

Always check for both when looking for "empty" JSON fields.