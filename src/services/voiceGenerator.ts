import { PrismaClient } from '@prisma/client';
import { EdgeTTS } from 'node-edge-tts';
import * as fs from 'fs';
import * as path from 'path';

const VOICE = 'pt-BR-AntonioNeural';
const OUTPUT_FORMAT = 'audio-24khz-96kbitrate-mono-mp3';
const STORAGE_DIR = './storage';
const MAX_WORDS_PER_CUE = 4;

interface ScriptJson {
  hook: string;
  body: string;
  cta: string;
}

interface WordTiming {
  part: string;
  start: number;
  end: number;
}

function parseScript(raw: unknown): ScriptJson {
  const obj = typeof raw === 'string' ? JSON.parse(raw) : raw;

  if (
    typeof obj?.hook !== 'string' ||
    typeof obj?.body !== 'string' ||
    typeof obj?.cta !== 'string'
  ) {
    throw new Error(`Invalid script shape: ${JSON.stringify(obj)}`);
  }

  return { hook: obj.hook, body: obj.body, cta: obj.cta };
}

function buildNarrationText(script: ScriptJson): string {
  const parts = [script.hook, script.body, script.cta];
  return parts
    .map((p) => p.trim().replace(/\.?\s*$/, '.'))
    .join(' ');
}

function deriveFileId(
  trendSourceUrl: string | null | undefined,
  projectId: string
): string {
  if (trendSourceUrl) {
    const match = trendSourceUrl.match(/shorts\/([^/?&#]+)/);
    if (match) return match[1];
  }
  return projectId;
}

/**
 * Format milliseconds into SRT timestamp: HH:MM:SS,mmm
 */
function msToSrtTime(ms: number): string {
  const hours = Math.floor(ms / 3600000);
  const minutes = Math.floor((ms % 3600000) / 60000);
  const seconds = Math.floor((ms % 60000) / 1000);
  const millis = ms % 1000;
  return (
    String(hours).padStart(2, '0') + ':' +
    String(minutes).padStart(2, '0') + ':' +
    String(seconds).padStart(2, '0') + ',' +
    String(millis).padStart(3, '0')
  );
}

/**
 * Group word-level timing data into readable subtitle cues.
 * Splits on sentence boundaries (period, !, ?) or when MAX_WORDS_PER_CUE
 * is reached, whichever comes first.
 */
function groupIntoCues(
  words: WordTiming[]
): { start: number; end: number; text: string }[] {
  const cues: { start: number; end: number; text: string }[] = [];
  let buffer: WordTiming[] = [];

  for (const word of words) {
    buffer.push(word);
    const trimmed = word.part.trim();
    const isSentenceEnd = /[.!?]$/.test(trimmed);
    const isFull = buffer.length >= MAX_WORDS_PER_CUE;

    if (isSentenceEnd || isFull) {
      const text = buffer.map((w) => w.part.trim()).join(' ');
      cues.push({
        start: buffer[0].start,
        end: buffer[buffer.length - 1].end,
        text,
      });
      buffer = [];
    }
  }

  if (buffer.length > 0) {
    const text = buffer.map((w) => w.part.trim()).join(' ');
    cues.push({
      start: buffer[0].start,
      end: buffer[buffer.length - 1].end,
      text,
    });
  }

  return cues;
}

/**
 * Convert Edge TTS word-timing JSON into a SubRip (.srt) subtitle file.
 */
function generateSrt(timingJsonPath: string, srtOutputPath: string): number {
  const raw = fs.readFileSync(timingJsonPath, 'utf-8');
  const words: WordTiming[] = JSON.parse(raw);
  const cues = groupIntoCues(words);

  const srtLines: string[] = [];
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i];
    srtLines.push(String(i + 1));
    srtLines.push(`${msToSrtTime(cue.start)} --> ${msToSrtTime(cue.end)}`);
    srtLines.push(cue.text);
    srtLines.push('');
  }

  fs.writeFileSync(srtOutputPath, srtLines.join('\n'), 'utf-8');
  return cues.length;
}

/**
 * Fetch one SCRIPTED VideoProject without audio, generate TTS narration
 * via Microsoft Edge TTS, produce an .srt subtitle file from the timing
 * data, save both files, and update the database.
 */
export async function generateVoice(
  prisma?: PrismaClient
): Promise<{ success: boolean; audioPath?: string; subtitlePath?: string; error?: string }> {
  const db = prisma ?? new PrismaClient();
  const shouldDisconnect = !prisma;

  try {
    const project = await db.videoProject.findFirst({
      where: {
        status: 'SCRIPTED',
        audioPath: null,
      },
      include: { trendSource: true },
      orderBy: { createdAt: 'asc' },
    });

    if (!project) {
      console.log('ℹ️ No SCRIPTED VideoProject without audio found.');
      return { success: false, error: 'No eligible VideoProject' };
    }

    const fileId = deriveFileId(project.trendSource?.originalUrl, project.id);
    console.log(`🎙️ [${fileId}] Processing: "${project.title}"`);

    const script = parseScript(project.script);
    const narrationText = buildNarrationText(script);
    console.log(`📝 [${fileId}] Narration text (${narrationText.length} chars):`);
    console.log(`   "${narrationText.substring(0, 120)}..."`);

    if (!fs.existsSync(STORAGE_DIR)) {
      fs.mkdirSync(STORAGE_DIR, { recursive: true });
    }

    const mp3Filename = `voice_${fileId}.mp3`;
    const mp3Path = path.join(STORAGE_DIR, mp3Filename);
    const srtFilename = `voice_${fileId}.srt`;
    const srtPath = path.join(STORAGE_DIR, srtFilename);

    console.log(`🔊 [${fileId}] Generating audio with ${VOICE}...`);

    const tts = new EdgeTTS({
      voice: VOICE,
      lang: 'pt-BR',
      outputFormat: OUTPUT_FORMAT,
      saveSubtitles: true,
      rate: '+5%',
      timeout: 30000,
    });

    await tts.ttsPromise(narrationText, mp3Path);

    if (!fs.existsSync(mp3Path)) {
      throw new Error('TTS completed but MP3 file not found');
    }

    const stats = fs.statSync(mp3Path);
    const sizeKB = (stats.size / 1024).toFixed(1);
    console.log(`✅ [${fileId}] Audio saved (${sizeKB} KB) -> ${mp3Path}`);

    // Edge TTS saves timing JSON as <mp3path>.json
    const timingJsonPath = mp3Path + '.json';
    let cueCount = 0;
    if (fs.existsSync(timingJsonPath)) {
      cueCount = generateSrt(timingJsonPath, srtPath);
      console.log(`📄 [${fileId}] SRT generated (${cueCount} cues) -> ${srtPath}`);
    } else {
      console.warn(`⚠️ [${fileId}] No timing JSON found — SRT not generated`);
    }

    await db.videoProject.update({
      where: { id: project.id },
      data: {
        audioPath: mp3Path,
        subtitlePath: cueCount > 0 ? srtPath : null,
      },
    });

    return { success: true, audioPath: mp3Path, subtitlePath: srtPath };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`💥 Voice generation failed: ${msg}`);
    return { success: false, error: msg };
  } finally {
    if (shouldDisconnect) {
      await db.$disconnect();
    }
  }
}

if (require.main === module) {
  (async () => {
    console.log('🎙️ Starting Voice Generator (Standalone Mode)...');
    try {
      const result = await generateVoice();
      if (result.success) {
        console.log(`🏁 Done. Audio: ${result.audioPath} | SRT: ${result.subtitlePath}`);
      } else {
        console.log(`🏁 Done. No audio generated: ${result.error}`);
      }
    } catch (error) {
      console.error('❌ Voice Generator error:', error);
      process.exit(1);
    }
  })();
}
