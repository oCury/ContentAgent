import { PrismaClient, VideoProjectStatus } from '@prisma/client';
import { GoogleGenerativeAI } from '@google/generative-ai';

const GEMINI_MODEL = 'gemini-2.5-flash';
const MAX_RETRIES = 3;
const DELAY_BETWEEN_CALLS_MS = 5000;
const RATE_LIMIT_COOLDOWN_MS = 65000;

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function isRateLimitError(msg: string): boolean {
  return msg.includes('429') || msg.toLowerCase().includes('rate limit') || msg.toLowerCase().includes('quota');
}

interface ScriptOutput {
  hook: string;
  body: string;
  cta: string;
  imagePrompts: string[];
}

function buildPrompt(title: string, classificationReason: string): string {
  return [
    'You are the world\'s most effective YouTube Shorts scriptwriter for Faceless/Dark channels that go viral in Brazil. You apply the "Octopus Method" — advanced psychological copywriting designed to maximize retention AND force comment engagement.',
    '',
    `Video title: "${title}"`,
    `Content analysis: "${classificationReason}"`,
    '',
    'Write an original, highly retentive 45-second script in Brazilian Portuguese based on the video\'s theme.',
    '',
    'You MUST follow these strict rules:',
    '',
    '## RULE 1 — The 3-Second Hook',
    'The "hook" MUST be explosive, extremely punchy, and MAXIMUM 15 words. It must stop the scroll instantly. Use shock, disbelief, or an impossible-sounding claim. Examples of good hooks: "Esse animal pode matar um leão e ninguém sabe." / "O Brasil esconde isso de você há 50 anos."',
    '',
    '## RULE 2 — Engagement Bait (CRUCIAL)',
    'Inside the "body", you MUST strategically insert ONE of the following engagement traps:',
    '  Option A — POLARIZING QUESTION: Ask a highly divisive question about the topic that forces viewers to pick a side and comment. Frame it as "E você, o que acha?" or "Concorda ou discorda?"',
    '  Option B — DELIBERATE HARMLESS MISTAKE: Intentionally misstate ONE minor secondary detail (e.g., call a leopard a cheetah, get a secondary date slightly wrong, swap a city name). The mistake must be obvious enough that viewers feel compelled to correct you in the comments, but harmless enough to not damage credibility on the core message.',
    'Choose whichever option fits the content better. The engagement bait must feel natural, not forced.',
    '',
    '## RULE 3 — Dynamic Pacing',
    'Adapt the tone of the "body" to the inferred niche:',
    '  - Funny clips / fails / memes → Fast, energetic, playful language with exclamations.',
    '  - Curiosity / facts / science → Suspenseful, building tension, "you won\'t believe" patterns.',
    '  - Motivational / emotional → Inspirational cadence, pauses for impact, empathy-driven.',
    '  - Gameplay / compilation → Rapid-fire narration, hype commentary.',
    'Use short punchy sentences (5-12 words each). Sound natural for TTS narration.',
    '',
    '## RULE 4 — Natural CTA',
    'The "cta" must seamlessly reference the engagement bait from the body. If you used a polarizing question, the CTA should invite the answer. If you planted a mistake, the CTA should dare viewers to find it. Examples: "Percebeu o erro? Comenta aí e se inscreve!" / "Conta nos comentários de que lado você tá!"',
    '',
    '## RULE 5 — Visual Image Prompts (CRUCIAL)',
    'Generate 3 to 5 highly descriptive IMAGE PROMPTS in ENGLISH designed for an AI image generator (like Imagen or DALL-E). Each prompt must:',
    '  - Be visually cinematic and match the story/theme of the script.',
    '  - Include lighting, mood, style descriptors (e.g., "Cinematic lighting, hyper-realistic, 4K, dramatic shadows...").',
    '  - Describe a specific scene or moment that could be used as B-roll or background imagery in CapCut.',
    '  - NEVER include text, watermarks, or human faces looking directly at the camera.',
    'Examples: "Cinematic aerial view of ancient Roman colosseum at sunset, golden hour lighting, hyper-realistic, 8K" / "Dark mysterious forest path with fog, moonlight filtering through trees, fantasy atmosphere, digital art style"',
    '',
    'Return ONLY a valid JSON object with exactly four keys:',
    '{',
    '  "hook": "Maximum 15 words — explosive scroll-stopper in Brazilian Portuguese",',
    '  "body": "Main narrative with engagement bait embedded — dynamic pacing matching the niche",',
    '  "cta": "Call to action that references the engagement bait and drives subscribe + comment",',
    '  "imagePrompts": ["Prompt 1 in English...", "Prompt 2 in English...", "Prompt 3 in English...", ...]',
    '}',
    '',
    'Do NOT include any text outside the JSON object. No markdown, no explanations.',
  ].join('\n');
}

function parseScriptResponse(text: string): ScriptOutput {
  let cleaned = text.trim();

  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fenceMatch) {
    cleaned = fenceMatch[1].trim();
  }

  const parsed = JSON.parse(cleaned);

  if (
    typeof parsed.hook !== 'string' ||
    typeof parsed.body !== 'string' ||
    typeof parsed.cta !== 'string'
  ) {
    throw new Error(`Invalid script shape — missing hook/body/cta: ${JSON.stringify(parsed)}`);
  }

  const imagePrompts: string[] = [];
  if (Array.isArray(parsed.imagePrompts)) {
    for (const p of parsed.imagePrompts) {
      if (typeof p === 'string' && p.trim().length > 0) {
        imagePrompts.push(p.trim());
      }
    }
  }

  if (imagePrompts.length < 3) {
    console.warn(`⚠️ Only ${imagePrompts.length} valid imagePrompts received (expected 3-5)`);
  }

  return { hook: parsed.hook, body: parsed.body, cta: parsed.cta, imagePrompts };
}

/**
 * Derive a short project title from the TrendSource URL and classification.
 */
function deriveTitle(originalUrl: string, classificationReason: string | null): string {
  const idMatch = originalUrl.match(/shorts\/([^/?&#]+)/);
  const videoId = idMatch ? idMatch[1] : 'unknown';

  if (classificationReason) {
    const first60 = classificationReason.substring(0, 60).replace(/[^\w\s-]/g, '').trim();
    if (first60.length > 10) return first60;
  }

  return `Short-${videoId}`;
}

/**
 * Fetch one eligible TrendSource, generate a script via Gemini, and save
 * the result as a new VideoProject with status SCRIPTED.
 *
 * Eligibility: isFaceless === true, rawVideoPath IS NOT NULL,
 * and no existing VideoProject linked to it.
 */
export async function generateScript(
  prisma?: PrismaClient
): Promise<{ success: boolean; videoProjectId?: string; error?: string }> {
  const db = prisma ?? new PrismaClient();
  const shouldDisconnect = !prisma;

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'sua_chave_real_aqui_depois') {
    throw new Error('GEMINI_API_KEY is not configured. Set it in .env before running the script generator.');
  }

  const genAI = new GoogleGenerativeAI(apiKey);
  const model = genAI.getGenerativeModel({ model: GEMINI_MODEL });

  try {
    const trendSource = await db.trendSource.findFirst({
      where: {
        isFaceless: true,
        rawVideoPath: { not: null },
        videoProjects: { none: {} },
      },
      orderBy: { viewCount: 'desc' },
    });

    if (!trendSource) {
      console.log(
        'ℹ️ No eligible TrendSource found.\n' +
        '   Requirements: isFaceless=true, rawVideoPath is set, no linked VideoProject.'
      );
      return { success: false, error: 'No eligible TrendSource' };
    }

    const videoId = trendSource.originalUrl.match(/shorts\/([^/?&#]+)/)?.[1] ?? 'unknown';
    console.log(`🎬 [${videoId}] Selected TrendSource (${trendSource.viewCount.toLocaleString()} views)`);

    const title = deriveTitle(trendSource.originalUrl, trendSource.classificationReason);
    const prompt = buildPrompt(title, trendSource.classificationReason ?? 'No classification available');

    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        console.log(`🤖 [${videoId}] Sending prompt to Gemini (attempt ${attempt}/${MAX_RETRIES})...`);
        const result = await model.generateContent(prompt);
        const responseText = result.response.text();

        const script = parseScriptResponse(responseText);
        console.log(`📝 [${videoId}] Script generated successfully.`);
        console.log(`   Hook: "${script.hook.substring(0, 80)}..."`);
        console.log(`   Body: ${script.body.length} chars`);
        console.log(`   CTA:  "${script.cta.substring(0, 80)}..."`);
        console.log(`   🖼️  Image prompts: ${script.imagePrompts.length}`);

        const videoProject = await db.videoProject.create({
          data: {
            title,
            script: { hook: script.hook, body: script.body, cta: script.cta } as unknown as Record<string, string>,
            imagePrompts: script.imagePrompts as unknown as string[],
            status: VideoProjectStatus.SCRIPTED,
            nicheId: trendSource.nicheId,
            trendSourceId: trendSource.id,
          },
        });

        console.log(`✅ [${videoId}] VideoProject created: ${videoProject.id} (status: SCRIPTED)`);
        await sleep(DELAY_BETWEEN_CALLS_MS);
        return { success: true, videoProjectId: videoProject.id };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);

        if (isRateLimitError(msg) && attempt < MAX_RETRIES) {
          console.warn(`⏳ [${videoId}] Rate limit hit — sleeping ${RATE_LIMIT_COOLDOWN_MS / 1000}s before retrying...`);
          await sleep(RATE_LIMIT_COOLDOWN_MS);
          continue;
        }

        if (attempt === MAX_RETRIES) {
          console.error(`💥 [${videoId}] Script generation failed after ${MAX_RETRIES} attempts: ${msg}`);
          return { success: false, error: msg };
        }
      }
    }

    return { success: false, error: 'Exhausted retries' };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`💥 Script generation failed: ${msg}`);
    return { success: false, error: msg };
  } finally {
    if (shouldDisconnect) {
      await db.$disconnect();
    }
  }
}

if (require.main === module) {
  (async () => {
    console.log('📜 Starting Script Generator (Standalone Mode)...');
    try {
      const result = await generateScript();
      if (result.success) {
        console.log(`🏁 Done. VideoProject ID: ${result.videoProjectId}`);
      } else {
        console.log(`🏁 Done. No script generated: ${result.error}`);
      }
    } catch (error) {
      console.error('❌ Script Generator error:', error);
      process.exit(1);
    }
  })();
}
