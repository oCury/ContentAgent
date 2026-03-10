import { PrismaClient } from '@prisma/client';
import youtubedl from 'youtube-dl-exec';
import * as fs from 'fs';
import * as path from 'path';

const BATCH_SIZE = 3;
const STORAGE_DIR = './storage';

/**
 * Extract the YouTube video ID from a Shorts URL.
 */
function extractVideoId(shortsUrl: string): string | null {
  const match = shortsUrl.match(/shorts\/([^/?&#]+)/);
  return match ? match[1] : null;
}

/**
 * Download a YouTube Shorts video using yt-dlp.
 * Saves as MP4 in the best available quality without watermark.
 */
async function downloadVideo(videoUrl: string, outputPath: string): Promise<void> {
  await youtubedl(videoUrl, {
    output: outputPath,
    format: 'bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best',
    mergeOutputFormat: 'mp4',
    noCheckCertificates: true,
    noWarnings: true,
    preferFreeFormats: true,
    addHeader: ['referer:youtube.com', 'user-agent:Mozilla/5.0'],
  });
}

/**
 * Fetch TrendSource records that are classified as faceless but haven't
 * been downloaded yet, download each video, and update rawVideoPath.
 */
export async function downloadPendingMedia(
  prisma?: PrismaClient,
  batchSize: number = BATCH_SIZE
): Promise<{ downloaded: number; errors: number }> {
  const db = prisma ?? new PrismaClient();
  const shouldDisconnect = !prisma;

  let downloaded = 0;
  let errors = 0;

  try {
    if (!fs.existsSync(STORAGE_DIR)) {
      fs.mkdirSync(STORAGE_DIR, { recursive: true });
      console.log(`📁 Created storage directory: ${STORAGE_DIR}`);
    }

    const records = await db.trendSource.findMany({
      where: {
        isFaceless: true,
        rawVideoPath: null,
      },
      take: batchSize,
      orderBy: { viewCount: 'desc' },
    });

    if (records.length === 0) {
      console.log('ℹ️ No pending downloads. All faceless TrendSources already have rawVideoPath set.');
      return { downloaded, errors };
    }

    console.log(`📥 Found ${records.length} videos to download.`);

    for (const record of records) {
      const videoId = extractVideoId(record.originalUrl);
      if (!videoId) {
        console.warn(`⚠️ Could not extract video ID from: ${record.originalUrl}`);
        errors++;
        continue;
      }

      const filename = `raw_${videoId}.mp4`;
      const outputPath = path.join(STORAGE_DIR, filename);

      if (fs.existsSync(outputPath)) {
        console.log(`⏭️ [${videoId}] File already exists, updating DB record.`);
        await db.trendSource.update({
          where: { id: record.id },
          data: { rawVideoPath: outputPath },
        });
        downloaded++;
        continue;
      }

      console.log(`⬇️ [${videoId}] Downloading...`);

      try {
        await downloadVideo(record.originalUrl, outputPath);

        if (!fs.existsSync(outputPath)) {
          throw new Error('yt-dlp completed but output file not found');
        }

        const stats = fs.statSync(outputPath);
        const sizeMB = (stats.size / (1024 * 1024)).toFixed(2);

        await db.trendSource.update({
          where: { id: record.id },
          data: { rawVideoPath: outputPath },
        });

        downloaded++;
        console.log(`✅ [${videoId}] Downloaded (${sizeMB} MB) -> ${outputPath}`);
      } catch (err) {
        errors++;
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`💥 [${videoId}] Download failed: ${msg}`);
      }
    }

    console.log(
      `\n📊 Download summary: ${downloaded} downloaded | ${errors} errors (${records.length} total)`
    );

    return { downloaded, errors };
  } finally {
    if (shouldDisconnect) {
      await db.$disconnect();
    }
  }
}

if (require.main === module) {
  (async () => {
    console.log('📦 Starting Media Downloader (Standalone Mode)...');
    try {
      const summary = await downloadPendingMedia();
      console.log('🏁 Done.', summary);
    } catch (error) {
      console.error('❌ Media Downloader error:', error);
      process.exit(1);
    }
  })();
}
