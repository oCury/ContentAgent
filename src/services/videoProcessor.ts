import { PrismaClient } from '@prisma/client';
import ffmpeg from 'fluent-ffmpeg';
import * as fs from 'fs';
import * as path from 'path';

const STORAGE_DIR = './storage';
const BATCH_SIZE = 3;

function extractVideoId(url: string): string | null {
  const match = url.match(/shorts\/([^/?&#]+)/);
  return match ? match[1] : null;
}

/**
 * Pre-process a raw video for the faceless pipeline:
 *   1. Scale up by 15% (zoom) to shift the visual fingerprint
 *   2. Crop back to exact 1080x1920 (9:16 portrait)
 *   3. Horizontal flip to further reduce Content-ID matches
 *
 * The zoom+crop approach changes enough pixel data to bypass
 * fingerprinting without degrading visual quality like blur did.
 */
async function processVideo(
  inputPath: string,
  outputPath: string
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    ffmpeg(inputPath)
      .videoFilters([
        'scale=iw*1.15:ih*1.15',
        'crop=1080:1920',
        'hflip',
      ])
      .outputOptions([
        '-map', '0:v:0',
        '-map', '0:a?',
        '-c:v', 'libx264',
        '-preset', 'fast',
        '-crf', '20',
        '-c:a', 'copy',
        '-y',
      ])
      .output(outputPath)
      .on('start', (cmd: string) => {
        console.log(`   🔧 FFmpeg command:\n   ${cmd}`);
      })
      .on('progress', (progress: { percent?: number }) => {
        if (progress.percent) {
          process.stdout.write(`\r   ⏳ Progress: ${progress.percent.toFixed(1)}%`);
        }
      })
      .on('end', () => {
        console.log('\n   ✅ Processing finished.');
        resolve();
      })
      .on('error', (err: Error) => {
        reject(new Error(`FFmpeg error: ${err.message}`));
      })
      .run();
  });
}

export async function processRawVideos(
  prisma?: PrismaClient,
  batchSize: number = BATCH_SIZE
): Promise<{ processed: number; skipped: number; errors: number }> {
  const db = prisma ?? new PrismaClient();
  const shouldDisconnect = !prisma;
  let processed = 0;
  let skipped = 0;
  let errors = 0;

  try {
    if (!fs.existsSync(path.resolve(STORAGE_DIR))) {
      fs.mkdirSync(path.resolve(STORAGE_DIR), { recursive: true });
    }

    const records = await db.trendSource.findMany({
      where: {
        isFaceless: true,
        rawVideoPath: { not: null },
      },
      take: batchSize,
      orderBy: { createdAt: 'asc' },
    });

    if (records.length === 0) {
      console.log('ℹ️ No raw videos to process.');
      return { processed, skipped, errors };
    }

    for (const record of records) {
      const videoId = extractVideoId(record.originalUrl);
      if (!videoId) {
        console.log(`⚠️ Cannot extract video ID from: ${record.originalUrl}`);
        skipped++;
        continue;
      }

      const rawPath = path.resolve(record.rawVideoPath!);
      const processedPath = path.resolve(STORAGE_DIR, `processed_${videoId}.mp4`);

      if (fs.existsSync(processedPath)) {
        console.log(`⏭️ [${videoId}] Already processed, skipping.`);
        skipped++;
        continue;
      }

      if (!fs.existsSync(rawPath)) {
        console.log(`⚠️ [${videoId}] Raw file not found: ${rawPath}`);
        errors++;
        continue;
      }

      try {
        console.log(`🎞️ [${videoId}] Processing raw video...`);
        await processVideo(rawPath, processedPath);
        const stats = fs.statSync(processedPath);
        console.log(`✅ [${videoId}] Saved (${(stats.size / 1024 / 1024).toFixed(2)} MB) -> ${processedPath}`);
        processed++;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`❌ [${videoId}] Processing failed: ${msg}`);
        errors++;
      }
    }

    return { processed, skipped, errors };
  } finally {
    if (shouldDisconnect) {
      await db.$disconnect();
    }
  }
}

if (require.main === module) {
  (async () => {
    console.log('🎞️ Starting Video Processor (Standalone Mode)...');
    try {
      const result = await processRawVideos();
      console.log('🏁 Done.', result);
    } catch (error) {
      console.error('❌ Video Processor error:', error);
      process.exit(1);
    }
  })();
}
