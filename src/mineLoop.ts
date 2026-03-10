/**
 * Night Shift Mining Loop — Continuous Overnight Mining
 *
 * Runs the mining pipeline in an infinite loop with safe delays
 * between cycles to avoid YouTube IP bans and API rate limits.
 *
 * Features:
 *   - Infinite loop with cycle tracking
 *   - 15-minute cooldown between cycles
 *   - Graceful error handling (cycle failures don't crash the loop)
 *   - Detailed logging for overnight monitoring
 *
 * Run with: npm run mine:loop
 */

import { PrismaClient } from '@prisma/client';
import { researchNiches } from './services/nicheResearcher';
import { mineYouTubeShorts, persistMinedVideos } from './services/youtubeMiner';

const COOLDOWN_MS = 15 * 60 * 1000; // 15 minutes

function elapsed(startMs: number): string {
  const seconds = ((Date.now() - startMs) / 1000).toFixed(1);
  return `${seconds}s`;
}

function formatTime(date: Date): string {
  return date.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function formatDuration(ms: number): string {
  const minutes = Math.floor(ms / 60000);
  const seconds = Math.floor((ms % 60000) / 1000);
  return `${minutes}m ${seconds}s`;
}

async function runSingleCycle(
  cycleNumber: number,
  prisma: PrismaClient
): Promise<{ niches: number; mined: number; created: number; updated: number }> {
  const cycleStart = Date.now();

  console.log('\n' + '╔' + '═'.repeat(58) + '╗');
  console.log('║' + `  🌙  NIGHT SHIFT CYCLE #${cycleNumber}`.padEnd(58) + '║');
  console.log('║' + `  🕐  Started at ${formatTime(new Date())}`.padEnd(58) + '║');
  console.log('╚' + '═'.repeat(58) + '╝\n');

  // ── Phase 1: Niche Research ────────────────────────────────
  console.log('─'.repeat(60));
  console.log('  🧠  Phase 1 — AI Niche Research');
  console.log('─'.repeat(60) + '\n');

  let stepStart = Date.now();
  const bestNiches = await researchNiches();

  console.log(`\n  ✅ Done in ${elapsed(stepStart)} — ${bestNiches.length} search queries generated\n`);

  // ── Phase 2: YouTube Mining ────────────────────────────────
  console.log('─'.repeat(60));
  console.log('  ⛏️  Phase 2 — YouTube Shorts Mining');
  console.log('─'.repeat(60) + '\n');

  stepStart = Date.now();
  const minedVideos = await mineYouTubeShorts(bestNiches);

  console.log(`\n  ✅ Done in ${elapsed(stepStart)} — ${minedVideos.length} videos passed validation\n`);

  // ── Phase 3: Database Persistence ──────────────────────────
  let created = 0;
  let updated = 0;

  if (minedVideos.length > 0) {
    console.log('─'.repeat(60));
    console.log('  💾  Phase 3 — Database Persistence');
    console.log('─'.repeat(60) + '\n');

    stepStart = Date.now();
    const persistence = await persistMinedVideos(minedVideos, prisma);
    created = persistence.created;
    updated = persistence.updated;

    console.log(`\n  ✅ Done in ${elapsed(stepStart)} — ${created} new, ${updated} updated\n`);
  }

  // ── Cycle Summary ──────────────────────────────────────────
  console.log('╔' + '═'.repeat(58) + '╗');
  console.log('║' + `  ✅ Cycle #${cycleNumber} complete!`.padEnd(58) + '║');
  console.log('╠' + '═'.repeat(58) + '╣');
  console.log('║' + `  🧠  Niches:  ${String(bestNiches.length).padStart(4)} queries`.padEnd(58) + '║');
  console.log('║' + `  ⛏️  Mined:   ${String(minedVideos.length).padStart(4)} videos`.padEnd(58) + '║');
  console.log('║' + `  💾  Saved:   ${String(created).padStart(4)} new / ${updated} updated`.padEnd(58) + '║');
  console.log('║' + `  ⏱️  Time:    ${elapsed(cycleStart)}`.padEnd(58) + '║');
  console.log('╚' + '═'.repeat(58) + '╝');

  return { niches: bestNiches.length, mined: minedVideos.length, created, updated };
}

async function startLoop(): Promise<void> {
  const prisma = new PrismaClient();
  const loopStart = Date.now();
  let cycleNumber = 0;

  let totalNiches = 0;
  let totalMined = 0;
  let totalCreated = 0;
  let totalUpdated = 0;
  let failedCycles = 0;

  console.log('\n' + '╔' + '═'.repeat(58) + '╗');
  console.log('║' + '  🐙  OCTOPUS MINER — Night Shift Mode'.padEnd(58) + '║');
  console.log('║' + '  ♾️   Continuous mining with 15-min cooldowns'.padEnd(58) + '║');
  console.log('║' + '  📅  Press Ctrl+C to stop gracefully'.padEnd(58) + '║');
  console.log('╚' + '═'.repeat(58) + '╝\n');

  while (true) {
    cycleNumber++;

    try {
      const result = await runSingleCycle(cycleNumber, prisma);

      totalNiches += result.niches;
      totalMined += result.mined;
      totalCreated += result.created;
      totalUpdated += result.updated;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      failedCycles++;

      console.error('\n' + '╔' + '═'.repeat(58) + '╗');
      console.error('║' + `  ❌ Cycle #${cycleNumber} FAILED`.padEnd(58) + '║');
      console.error('╠' + '═'.repeat(58) + '╣');
      console.error('║' + `  Error: ${msg.slice(0, 50)}`.padEnd(58) + '║');
      console.error('║' + '  Continuing to next cycle after cooldown...'.padEnd(58) + '║');
      console.error('╚' + '═'.repeat(58) + '╝');
    }

    // ── Cooldown ─────────────────────────────────────────────
    const nextCycleTime = new Date(Date.now() + COOLDOWN_MS);

    console.log('\n' + '┌' + '─'.repeat(58) + '┐');
    console.log('│' + `  ⏳ Cycle complete. Sleeping for 15 minutes...`.padEnd(58) + '│');
    console.log('│' + `  ⏰ Next cycle at: ${formatTime(nextCycleTime)}`.padEnd(58) + '│');
    console.log('│' + '─'.repeat(58) + '│');
    console.log('│' + `  📊 Session totals: ${totalMined} mined, ${totalCreated} new, ${failedCycles} failed`.padEnd(58) + '│');
    console.log('│' + `  ⏱️  Running for: ${formatDuration(Date.now() - loopStart)}`.padEnd(58) + '│');
    console.log('└' + '─'.repeat(58) + '┘\n');

    await new Promise((res) => setTimeout(res, COOLDOWN_MS));
  }
}

// Graceful shutdown handler
process.on('SIGINT', () => {
  console.log('\n\n' + '╔' + '═'.repeat(58) + '╗');
  console.log('║' + '  🛑  NIGHT SHIFT ENDED — Graceful shutdown'.padEnd(58) + '║');
  console.log('║' + '  👋  See you next time!'.padEnd(58) + '║');
  console.log('╚' + '═'.repeat(58) + '╝\n');
  process.exit(0);
});

startLoop();
