import { PrismaClient } from '@prisma/client';
import { GoogleGenerativeAI } from '@google/generative-ai';

const GEMINI_MODEL = 'gemini-2.5-flash';
const BATCH_SIZE = 10;
const MAX_RETRIES = 3;
const DELAY_BETWEEN_CALLS_MS = 2000;
const RATE_LIMIT_COOLDOWN_MS = 15000;

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function isRateLimitError(msg: string): boolean {
  return msg.includes('429') || msg.toLowerCase().includes('rate limit') || msg.toLowerCase().includes('quota');
}

const CLASSIFICATION_PROMPT =
  'Analyze this YouTube video thumbnail. Decide if the video is suitable for a ' +
  'Faceless/Dark channel. REJECT (isFaceless: false) if the image features a vlogger, ' +
  'creator, or talking head directly addressing the camera as the host. ACCEPT ' +
  '(isFaceless: true) if it is a meme, compilation, funny fail, gameplay, animation, ' +
  'or storytelling where the humans shown are just the subjects of the clip, not the ' +
  'creator hosting it. Return a valid JSON object matching this structure: ' +
  '{ "isFaceless": boolean, "reasoning": "string" }.';

interface ClassificationResult {
  isFaceless: boolean;
  reasoning: string;
}

function extractVideoId(shortsUrl: string): string | null {
  const match = shortsUrl.match(/shorts\/([^/?&#]+)/);
  return match ? match[1] : null;
}

function getThumbnailUrl(videoId: string): string {
  return `https://img.youtube.com/vi/${videoId}/maxresdefault.jpg`;
}

async function fetchImageBuffer(url: string): Promise<Buffer> {
  const res = await fetch(url);
  if (!res.ok) {
    const fallback = url.replace('maxresdefault', 'hqdefault');
    const fallbackRes = await fetch(fallback);
    if (!fallbackRes.ok) {
      throw new Error(`Failed to fetch thumbnail: ${fallbackRes.status} ${fallbackRes.statusText}`);
    }
    return Buffer.from(await fallbackRes.arrayBuffer());
  }
  return Buffer.from(await res.arrayBuffer());
}

function parseClassificationResponse(text: string): ClassificationResult {
  let cleaned = text.trim();

  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fenceMatch) {
    cleaned = fenceMatch[1].trim();
  }

  const parsed = JSON.parse(cleaned);

  if (typeof parsed.isFaceless !== 'boolean' || typeof parsed.reasoning !== 'string') {
    throw new Error(`Invalid classification shape: ${JSON.stringify(parsed)}`);
  }

  return { isFaceless: parsed.isFaceless, reasoning: parsed.reasoning };
}

export async function classifyTrendSources(
  prisma?: PrismaClient,
  batchSize: number = BATCH_SIZE
): Promise<{ processed: number; accepted: number; rejected: number; errors: number }> {
  const db = prisma ?? new PrismaClient();
  const shouldDisconnect = !prisma;

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'sua_chave_real_aqui_depois') {
    throw new Error('GEMINI_API_KEY is not configured. Set it in .env before running the classifier.');
  }

  const genAI = new GoogleGenerativeAI(apiKey);
  const model = genAI.getGenerativeModel({ model: GEMINI_MODEL });

  let processed = 0;
  let accepted = 0;
  let rejected = 0;
  let errors = 0;

  try {
    const records = await db.trendSource.findMany({
      where: { isFaceless: null },
      take: batchSize,
      orderBy: { viewCount: 'desc' },
    });

    if (records.length === 0) {
      console.log('ℹ️ No unclassified TrendSource records found.');
      return { processed, accepted, rejected, errors };
    }

    console.log(`🎯 Found ${records.length} unclassified records to process.`);

    for (const record of records) {
      const videoId = extractVideoId(record.originalUrl);
      if (!videoId) {
        console.warn(`⚠️ Could not extract video ID from: ${record.originalUrl}`);
        errors++;
        continue;
      }

      const thumbnailUrl = getThumbnailUrl(videoId);
      console.log(`🖼️ [${videoId}] Fetching thumbnail...`);

      let imageBuffer: Buffer;
      try {
        imageBuffer = await fetchImageBuffer(thumbnailUrl);
      } catch (fetchErr) {
        const msg = fetchErr instanceof Error ? fetchErr.message : String(fetchErr);
        console.error(`💥 [${videoId}] Thumbnail fetch failed: ${msg}`);
        errors++;
        continue;
      }

      const imagePart = {
        inlineData: {
          data: imageBuffer.toString('base64'),
          mimeType: 'image/jpeg',
        },
      };

      let classified = false;
      for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
        try {
          console.log(`🤖 [${videoId}] Gemini Vision analysis (attempt ${attempt}/${MAX_RETRIES})...`);
          const result = await model.generateContent([CLASSIFICATION_PROMPT, imagePart]);
          const responseText = result.response.text();
          const classification = parseClassificationResponse(responseText);

          await db.trendSource.update({
            where: { id: record.id },
            data: {
              isFaceless: classification.isFaceless,
              classificationReason: classification.reasoning,
            },
          });

          await db.videoProject.updateMany({
            where: { trendSourceId: record.id },
            data: { compliancePassed: classification.isFaceless },
          });

          processed++;
          classified = true;
          if (classification.isFaceless) {
            accepted++;
            console.log(`✅ [${videoId}] ACCEPTED — ${classification.reasoning}`);
          } else {
            rejected++;
            console.log(`❌ [${videoId}] REJECTED — ${classification.reasoning}`);
          }
          break;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);

          if (isRateLimitError(msg) && attempt < MAX_RETRIES) {
            console.warn(`⏳ [${videoId}] Rate limit hit — sleeping ${RATE_LIMIT_COOLDOWN_MS / 1000}s before retrying...`);
            await sleep(RATE_LIMIT_COOLDOWN_MS);
            continue;
          }

          if (attempt === MAX_RETRIES) {
            console.error(`💥 [${videoId}] Classification failed after ${MAX_RETRIES} attempts: ${msg}`);
            errors++;
            await db.trendSource.update({
              where: { id: record.id },
              data: {
                isFaceless: null,
                classificationReason: `ERROR (${MAX_RETRIES} attempts): ${msg}`,
              },
            });
          }
        }
      }

      if (!classified) {
        await sleep(DELAY_BETWEEN_CALLS_MS);
      }

      await sleep(DELAY_BETWEEN_CALLS_MS);
    }

    console.log(
      `\n📊 Classification summary: ${processed} processed | ` +
      `${accepted} accepted | ${rejected} rejected | ${errors} errors`
    );

    return { processed, accepted, rejected, errors };
  } finally {
    if (shouldDisconnect) {
      await db.$disconnect();
    }
  }
}

if (require.main === module) {
  (async () => {
    console.log('🔬 Starting Content Classifier (Standalone Mode)...');
    try {
      const summary = await classifyTrendSources();
      console.log(`🏁 Done.`, summary);
    } catch (error) {
      console.error('❌ Classifier error:', error);
      process.exit(1);
    }
  })();
}
