/**
 * Batch Mining Mode — Octopus Method
 *
 * Standalone script that runs ONLY the mining phase:
 *   1. AI-powered niche research (dynamic search queries)
 *   2. YouTube Shorts mining with engagement validation
 *   3. Database population with validated viral ideas
 *
 * Use this to populate the database without triggering the
 * full generation pipeline. Run `npm run mine` to execute.
 */

import { PrismaClient } from '@prisma/client';
import { researchNiches } from './services/nicheResearcher';
import { mineYouTubeShorts, persistMinedVideos } from './services/youtubeMiner';

function elapsed(startMs: number): string {
  const seconds = ((Date.now() - startMs) / 1000).toFixed(1);
  return `${seconds}s`;
}

async function runMiningSession(): Promise<void> {
  const prisma = new PrismaClient();
  const sessionStart = Date.now();

  console.log('\n' + '╔' + '═'.repeat(58) + '╗');
  console.log('║' + '  🐙  OCTOPUS MINER — Batch Mining Mode'.padEnd(58) + '║');
  console.log('╚' + '═'.repeat(58) + '╝\n');

  try {
    // ── Phase 1: Niche Research ────────────────────────────────
    console.log('═'.repeat(60));
    console.log('  🧠  PHASE 1 — AI Niche Research');
    console.log('═'.repeat(60) + '\n');

    let stepStart = Date.now();
    const bestNiches = await researchNiches();

    console.log(`\n  ✅ Done in ${elapsed(stepStart)} — ${bestNiches.length} search queries generated\n`);

    // ── Phase 2: YouTube Mining ────────────────────────────────
    console.log('═'.repeat(60));
    console.log('  ⛏️  PHASE 2 — YouTube Shorts Mining');
    console.log('═'.repeat(60) + '\n');

    stepStart = Date.now();
    const minedVideos = await mineYouTubeShorts(bestNiches);

    console.log(`\n  ✅ Done in ${elapsed(stepStart)} — ${minedVideos.length} videos passed validation\n`);

    // ── Phase 3: Database Persistence ──────────────────────────
    if (minedVideos.length > 0) {
      console.log('═'.repeat(60));
      console.log('  💾  PHASE 3 — Database Persistence');
      console.log('═'.repeat(60) + '\n');

      stepStart = Date.now();
      const persistence = await persistMinedVideos(minedVideos, prisma);

      console.log(`\n  ✅ Done in ${elapsed(stepStart)} — ${persistence.created} new, ${persistence.updated} updated\n`);
    }

    // ── Session Summary ────────────────────────────────────────
    console.log('\n' + '╔' + '═'.repeat(58) + '╗');
    console.log('║' + '  ✅ Mining session complete!'.padEnd(58) + '║');
    console.log('╠' + '═'.repeat(58) + '╣');
    console.log('║' + `  🧠  Niches:  ${String(bestNiches.length).padStart(4)} AI-generated queries`.padEnd(58) + '║');
    console.log('║' + `  ⛏️  Mined:   ${String(minedVideos.length).padStart(4)} validated videos`.padEnd(58) + '║');
    console.log('║' + `  ⏱️  Time:    ${elapsed(sessionStart)}`.padEnd(58) + '║');
    console.log('╠' + '═'.repeat(58) + '╣');
    console.log('║' + '  Database populated with validated viral ideas.'.padEnd(58) + '║');
    console.log('║' + '  Run `npm start` to process the full pipeline.'.padEnd(58) + '║');
    console.log('╚' + '═'.repeat(58) + '╝\n');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`\n💥 MINING SESSION FAILED: ${msg}\n`);
    process.exit(1);
  } finally {
    await prisma.$disconnect();
  }
}

runMiningSession();
