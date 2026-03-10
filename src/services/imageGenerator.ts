import { PrismaClient, Prisma } from '@prisma/client';
import { GoogleGenerativeAI } from '@google/generative-ai';
import * as fs from 'fs';
import * as path from 'path';

const IMAGEN_MODEL = 'imagen-3.0-generate-001';
const STORAGE_DIR = './storage';
const MAX_RETRIES = 3;
const DELAY_BETWEEN_CALLS_MS = 2000;
const RATE_LIMIT_COOLDOWN_MS = 15000;

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function isRateLimitError(msg: string): boolean {
  return msg.includes('429') || msg.toLowerCase().includes('rate limit') || msg.toLowerCase().includes('quota');
}

function extractProjectId(project: { id: string; trendSourceId?: string | null }): string {
  return project.id.slice(-8);
}

export async function generateImages(
  prisma?: PrismaClient
): Promise<{ success: boolean; imagePaths?: string[]; error?: string }> {
  const db = prisma ?? new PrismaClient();
  const shouldDisconnect = !prisma;

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured. Set it in .env before running the image generator.');
  }

  const genAI = new GoogleGenerativeAI(apiKey);

  try {
    const project = await db.videoProject.findFirst({
      where: {
        imagePrompts: { not: Prisma.JsonNullValueFilter.DbNull },
        OR: [
          { imagePaths: { equals: Prisma.JsonNullValueFilter.DbNull } },
          { imagePaths: { equals: Prisma.JsonNullValueFilter.JsonNull } },
        ],
        status: 'SCRIPTED',
      },
      orderBy: { createdAt: 'asc' },
    });

    if (!project) {
      console.log('ℹ️ No VideoProject with pending image generation found.');
      return { success: false, error: 'No eligible VideoProject' };
    }

    const projectId = extractProjectId(project);
    console.log(`🖼️ [${projectId}] Starting image generation for: "${project.title}"`);

    const prompts = project.imagePrompts as string[];
    if (!Array.isArray(prompts) || prompts.length === 0) {
      console.log(`⚠️ [${projectId}] No imagePrompts found in project.`);
      return { success: false, error: 'No imagePrompts in project' };
    }

    console.log(`   📝 ${prompts.length} image prompts to process`);

    if (!fs.existsSync(STORAGE_DIR)) {
      fs.mkdirSync(STORAGE_DIR, { recursive: true });
    }

    const generatedPaths: string[] = [];
    let hasModel = true;

    for (let i = 0; i < prompts.length; i++) {
      const prompt = prompts[i];
      const filename = `img_${projectId}_${i + 1}.png`;
      const outputPath = path.join(STORAGE_DIR, filename);

      if (fs.existsSync(outputPath)) {
        console.log(`   ⏭️ [${i + 1}/${prompts.length}] Already exists: ${filename}`);
        generatedPaths.push(outputPath);
        continue;
      }

      let generated = false;
      for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
        try {
          console.log(`   🎨 [${i + 1}/${prompts.length}] Generating (attempt ${attempt})...`);
          console.log(`      Prompt: "${prompt.substring(0, 60)}..."`);

          const model = genAI.getGenerativeModel({ model: IMAGEN_MODEL });
          const result = await model.generateContent({
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            generationConfig: {
              responseModalities: ['image', 'text'],
              responseMimeType: 'image/png',
            } as Record<string, unknown>,
          });

          const response = result.response;
          const candidates = response.candidates;

          if (!candidates || candidates.length === 0) {
            throw new Error('No candidates in response');
          }

          const parts = candidates[0].content?.parts;
          if (!parts || parts.length === 0) {
            throw new Error('No parts in candidate');
          }

          let imageData: string | undefined;
          for (const part of parts) {
            if ('inlineData' in part && part.inlineData?.data) {
              imageData = part.inlineData.data;
              break;
            }
          }

          if (!imageData) {
            throw new Error('No image data in response parts');
          }

          const buffer = Buffer.from(imageData, 'base64');
          fs.writeFileSync(outputPath, buffer);

          const sizeKB = (buffer.length / 1024).toFixed(1);
          console.log(`   ✅ [${i + 1}/${prompts.length}] Saved (${sizeKB} KB) -> ${filename}`);
          generatedPaths.push(outputPath);
          generated = true;
          break;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);

          if (msg.includes('not found') || msg.includes('not supported') || msg.includes('does not support')) {
            console.warn(`   ⚠️ Imagen model not available: ${msg}`);
            console.warn(`   ⚠️ Skipping image generation — model may require separate API access.`);
            hasModel = false;
            break;
          }

          if (isRateLimitError(msg) && attempt < MAX_RETRIES) {
            console.warn(`   ⏳ Rate limit hit — sleeping ${RATE_LIMIT_COOLDOWN_MS / 1000}s before retrying...`);
            await sleep(RATE_LIMIT_COOLDOWN_MS);
            continue;
          }

          if (attempt === MAX_RETRIES) {
            console.error(`   💥 [${i + 1}/${prompts.length}] Failed after ${MAX_RETRIES} attempts: ${msg}`);
          }
        }
      }

      if (!hasModel) break;

      if (generated) {
        await sleep(DELAY_BETWEEN_CALLS_MS);
      }
    }

    if (generatedPaths.length > 0) {
      await db.videoProject.update({
        where: { id: project.id },
        data: { imagePaths: generatedPaths as unknown as string[] },
      });

      console.log(`\n🏁 [${projectId}] Image generation complete: ${generatedPaths.length}/${prompts.length} images saved`);
      return { success: true, imagePaths: generatedPaths };
    } else if (!hasModel) {
      await db.videoProject.update({
        where: { id: project.id },
        data: { imagePaths: [] as unknown as string[] },
      });
      console.log(`\n⚠️ [${projectId}] Imagen model not available — marked as processed with empty imagePaths`);
      return { success: true, imagePaths: [] };
    } else {
      console.log(`\n⚠️ [${projectId}] No images were generated`);
      return { success: false, error: 'No images generated' };
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`💥 Image generation failed: ${msg}`);
    return { success: false, error: msg };
  } finally {
    if (shouldDisconnect) {
      await db.$disconnect();
    }
  }
}

if (require.main === module) {
  (async () => {
    console.log('🖼️ Starting Image Generator (Standalone Mode)...');
    try {
      const result = await generateImages();
      if (result.success) {
        console.log(`🏁 Done. Images: ${result.imagePaths?.length ?? 0}`);
      } else {
        console.log(`🏁 Done. No images generated: ${result.error}`);
      }
    } catch (error) {
      console.error('❌ Image Generator error:', error);
      process.exit(1);
    }
  })();
}
