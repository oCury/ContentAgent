import { PrismaClient } from '@prisma/client';
import ffmpeg from 'fluent-ffmpeg';
import * as fs from 'fs';
import * as path from 'path';

const STORAGE_DIR = './storage';

export async function assembleVideo(
  prisma?: PrismaClient
): Promise<{ success: boolean; outputPath?: string; error?: string }> {
  const db = prisma ?? new PrismaClient();
  const shouldDisconnect = !prisma;

  try {
    const project = await db.videoProject.findFirst({
      where: {
        status: 'SCRIPTED',
        audioPath: { not: null },
        outputPath: null,
      },
      include: { trendSource: true },
      orderBy: { createdAt: 'asc' },
    });

    if (!project) {
      console.log('ℹ️ No eligible VideoProject for assembly.');
      return { success: false, error: 'No eligible VideoProject' };
    }

    if (!project.trendSource?.rawVideoPath) {
      console.log(`⚠️ VideoProject ${project.id} has no raw video to assemble.`);
      return { success: false, error: 'No raw video path on linked TrendSource' };
    }

    const rawVideoPath = path.resolve(project.trendSource.rawVideoPath);
    const audioPath = path.resolve(project.audioPath!);

    const videoId =
      project.trendSource.originalUrl.match(/shorts\/([^/?&#]+)/)?.[1] ??
      project.id;
    const processedPath = path.resolve(STORAGE_DIR, `processed_${videoId}.mp4`);
    const videoPath = fs.existsSync(processedPath) ? processedPath : rawVideoPath;
    if (videoPath === processedPath) {
      console.log(`   🎞️ Using pre-processed video (blur + hflip applied)`);
    } else {
      console.log(`   ⚠️ No processed video found — using raw source`);
    }

    for (const [label, filePath] of [
      ['Video', videoPath],
      ['Audio', audioPath],
    ] as const) {
      if (!fs.existsSync(filePath)) {
        throw new Error(`${label} file not found: ${filePath}`);
      }
    }

    const outputFilename = `final_${videoId}.mp4`;
    const outputPath = path.resolve(STORAGE_DIR, outputFilename);

    if (!fs.existsSync(path.resolve(STORAGE_DIR))) {
      fs.mkdirSync(path.resolve(STORAGE_DIR), { recursive: true });
    }

    console.log(`🎬 [${videoId}] Assembling video...`);
    console.log(`   📹 Video: ${videoPath}`);
    console.log(`   🔊 Audio: ${audioPath}`);
    console.log(`   📦 Output: ${outputPath}`);

    await new Promise<void>((resolve, reject) => {
      ffmpeg()
        .input(videoPath)
        .inputOptions(['-stream_loop', '-1'])
        .input(audioPath)
        .outputOptions([
          '-shortest',
          '-map', '0:v:0',
          '-map', '1:a:0',
          '-c:v', 'libx264',
          '-preset', 'fast',
          '-crf', '23',
          '-c:a', 'aac',
          '-b:a', '128k',
          '-movflags', '+faststart',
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
          console.log('\n   ✅ FFmpeg finished.');
          resolve();
        })
        .on('error', (err: Error) => {
          reject(new Error(`FFmpeg error: ${err.message}`));
        })
        .run();
    });

    if (!fs.existsSync(outputPath)) {
      throw new Error('FFmpeg completed but output file not found');
    }

    const stats = fs.statSync(outputPath);
    const sizeMB = (stats.size / (1024 * 1024)).toFixed(2);

    await db.videoProject.update({
      where: { id: project.id },
      data: {
        outputPath,
        status: 'ASSETS_READY',
      },
    });

    console.log(`🏁 [${videoId}] Final video saved (${sizeMB} MB) -> ${outputPath}`);
    return { success: true, outputPath };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`💥 Assembly failed: ${msg}`);
    return { success: false, error: msg };
  } finally {
    if (shouldDisconnect) {
      await db.$disconnect();
    }
  }
}

if (require.main === module) {
  (async () => {
    console.log('🎬 Starting Video Assembler (Standalone Mode)...');
    try {
      const result = await assembleVideo();
      if (result.success) {
        console.log(`🏁 Done. Output: ${result.outputPath}`);
      } else {
        console.log(`🏁 Done. No video assembled: ${result.error}`);
      }
    } catch (error) {
      console.error('❌ Video Assembler error:', error);
      process.exit(1);
    }
  })();
}
