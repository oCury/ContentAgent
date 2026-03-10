import { PrismaClient } from '@prisma/client';
import { researchNiches } from './services/nicheResearcher';
import { mineYouTubeShorts, persistMinedVideos } from './services/youtubeMiner';
import { classifyTrendSources } from './services/contentClassifier';
import { downloadPendingMedia } from './services/mediaDownloader';
import { generateScript } from './services/scriptGenerator';
import { generateVoice } from './services/voiceGenerator';
import { generateImages } from './services/imageGenerator';
import { processRawVideos } from './services/videoProcessor';
import { assembleVideo } from './services/videoAssembler';

function elapsed(startMs: number): string {
  const seconds = ((Date.now() - startMs) / 1000).toFixed(1);
  return `${seconds}s`;
}

function banner(step: number, total: number, emoji: string, label: string): void {
  console.log(`\n${'═'.repeat(60)}`);
  console.log(`  ${emoji}  STEP ${step}/${total} — ${label}`);
  console.log(`${'═'.repeat(60)}\n`);
}

function stepDone(emoji: string, summary: string, startMs: number): void {
  console.log(`\n  ${emoji}  Done in ${elapsed(startMs)} — ${summary}\n`);
}

async function drainBatch(
  label: string,
  fn: (prisma: PrismaClient) => Promise<{ processed?: number; downloaded?: number }>,
  prisma: PrismaClient
): Promise<number> {
  let total = 0;
  let round = 1;
  while (true) {
    console.log(`   🔄 ${label} — round ${round}`);
    const result = await fn(prisma);
    const count = result.processed ?? result.downloaded ?? 0;
    if (count === 0) break;
    total += count;
    round++;
  }
  return total;
}

async function drainSingle(
  label: string,
  fn: (prisma: PrismaClient) => Promise<{ success: boolean }>,
  prisma: PrismaClient
): Promise<number> {
  let total = 0;
  while (true) {
    const result = await fn(prisma);
    if (!result.success) break;
    total++;
    console.log(`   🔄 ${label} — ${total} processed so far`);
  }
  return total;
}

async function startPipeline(): Promise<void> {
  const prisma = new PrismaClient();
  const pipelineStart = Date.now();
  const TOTAL_STEPS = 9;

  console.log('\n' + '╔' + '═'.repeat(58) + '╗');
  console.log('║' + '  🐙  OCTOPUS CONTENT FACTORY — Full Pipeline Run'.padEnd(58) + '║');
  console.log('╚' + '═'.repeat(58) + '╝\n');

  try {
    // ── Step 0: Niche Researcher ───────────────────────────────
    banner(0, TOTAL_STEPS, '🧠', 'NICHE RESEARCHER — AI brainstorming viral trends');
    let stepStart = Date.now();

    const bestNiches = await researchNiches();

    stepDone('🧠', `${bestNiches.length} viral search queries generated`, stepStart);

    // ── Step 1: Miner ──────────────────────────────────────────
    banner(1, TOTAL_STEPS, '⛏️', 'MINER — Searching niches & applying engagement rule');
    stepStart = Date.now();

    const minedVideos = await mineYouTubeShorts(bestNiches);

    if (minedVideos.length > 0) {
      const persistence = await persistMinedVideos(minedVideos, prisma);
      stepDone('⛏️', `${minedVideos.length} videos mined, ${persistence.created} new, ${persistence.updated} updated`, stepStart);
    } else {
      stepDone('⛏️', '0 videos passed the Octopus Rule', stepStart);
    }

    // ── Step 2: Classifier ─────────────────────────────────────
    banner(2, TOTAL_STEPS, '🔬', 'CLASSIFIER — Filtering faceless content via Gemini Vision');
    stepStart = Date.now();

    let classifiedTotal = 0;
    let acceptedTotal = 0;
    while (true) {
      const batch = await classifyTrendSources(prisma);
      if (batch.processed === 0) break;
      classifiedTotal += batch.processed;
      acceptedTotal += batch.accepted;
    }

    stepDone('🔬', `${classifiedTotal} classified, ${acceptedTotal} accepted as faceless`, stepStart);

    // ── Step 3: Downloader ─────────────────────────────────────
    banner(3, TOTAL_STEPS, '📦', 'DOWNLOADER — Fetching raw MP4s via yt-dlp');
    stepStart = Date.now();

    const downloadedTotal = await drainBatch(
      'Downloading',
      (db) => downloadPendingMedia(db),
      prisma
    );

    stepDone('📦', `${downloadedTotal} videos downloaded`, stepStart);

    // ── Step 4: Script Generator ───────────────────────────────
    banner(4, TOTAL_STEPS, '📜', 'SCRIPT GENERATOR — Writing viral scripts with Octopus Method');
    stepStart = Date.now();

    const scriptsTotal = await drainSingle(
      'Generating scripts',
      (db) => generateScript(db),
      prisma
    );

    stepDone('📜', `${scriptsTotal} scripts generated`, stepStart);

    // ── Step 5: Voice Generator ────────────────────────────────
    banner(5, TOTAL_STEPS, '🎙️', 'VOICE GENERATOR — Edge TTS narration + SRT subtitles');
    stepStart = Date.now();

    const voicesTotal = await drainSingle(
      'Generating voices',
      (db) => generateVoice(db),
      prisma
    );

    stepDone('🎙️', `${voicesTotal} audio files generated`, stepStart);

    // ── Step 6: Image Generator ────────────────────────────────
    banner(6, TOTAL_STEPS, '🖼️', 'IMAGE GENERATOR — Creating visual assets via Imagen');
    stepStart = Date.now();

    const imagesTotal = await drainSingle(
      'Generating images',
      (db) => generateImages(db),
      prisma
    );

    stepDone('🖼️', `${imagesTotal} projects with images generated`, stepStart);

    // ── Step 7: Video Processor ────────────────────────────────
    banner(7, TOTAL_STEPS, '🎞️', 'VIDEO PROCESSOR — Zoom + hflip (copyright shield)');
    stepStart = Date.now();

    const processedTotal = await drainBatch(
      'Processing videos',
      (db) => processRawVideos(db),
      prisma
    );

    stepDone('🎞️', `${processedTotal} videos processed`, stepStart);

    // ── Step 8: Video Assembler ────────────────────────────────
    banner(8, TOTAL_STEPS, '🎬', 'VIDEO ASSEMBLER — Merging processed video + TTS audio');
    stepStart = Date.now();

    const assembledTotal = await drainSingle(
      'Assembling videos',
      (db) => assembleVideo(db),
      prisma
    );

    stepDone('🎬', `${assembledTotal} final videos assembled`, stepStart);

    // ── Pipeline Summary ───────────────────────────────────────
    console.log('\n' + '╔' + '═'.repeat(58) + '╗');
    console.log('║' + '  🏁  PIPELINE COMPLETE'.padEnd(58) + '║');
    console.log('╠' + '═'.repeat(58) + '╣');
    console.log('║' + `  🧠  Niches:     ${String(bestNiches.length).padStart(4)} AI-generated queries`.padEnd(58) + '║');
    console.log('║' + `  ⛏️  Mined:      ${String(minedVideos.length).padStart(4)} videos`.padEnd(58) + '║');
    console.log('║' + `  🔬  Classified: ${String(classifiedTotal).padStart(4)} (${acceptedTotal} faceless)`.padEnd(58) + '║');
    console.log('║' + `  📦  Downloaded: ${String(downloadedTotal).padStart(4)} raw MP4s`.padEnd(58) + '║');
    console.log('║' + `  📜  Scripts:    ${String(scriptsTotal).padStart(4)} generated`.padEnd(58) + '║');
    console.log('║' + `  🎙️  Voices:     ${String(voicesTotal).padStart(4)} audio files`.padEnd(58) + '║');
    console.log('║' + `  🖼️  Images:     ${String(imagesTotal).padStart(4)} projects with visuals`.padEnd(58) + '║');
    console.log('║' + `  🎞️  Processed:  ${String(processedTotal).padStart(4)} zoom+hflip`.padEnd(58) + '║');
    console.log('║' + `  🎬  Assembled:  ${String(assembledTotal).padStart(4)} final videos`.padEnd(58) + '║');
    console.log('╠' + '═'.repeat(58) + '╣');
    console.log('║' + `  ⏱️  Total time: ${elapsed(pipelineStart)}`.padEnd(58) + '║');
    console.log('╠' + '═'.repeat(58) + '╣');
    console.log('║' + '  ✅ Check /storage for .mp3 audio and .png images.'.padEnd(58) + '║');
    console.log('║' + '  🎬 Your CapCut kit is ready!'.padEnd(58) + '║');
    console.log('╚' + '═'.repeat(58) + '╝\n');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`\n💥 PIPELINE FAILED: ${msg}\n`);
    process.exit(1);
  } finally {
    await prisma.$disconnect();
  }
}

startPipeline();
