import { GoogleGenerativeAI } from '@google/generative-ai';

const GEMINI_MODEL = 'gemini-2.5-flash';
const MAX_RETRIES = 3;
const DELAY_BETWEEN_CALLS_MS = 2000;
const RATE_LIMIT_COOLDOWN_MS = 15000;

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function isRateLimitError(msg: string): boolean {
  return msg.includes('429') || msg.toLowerCase().includes('rate limit') || msg.toLowerCase().includes('quota');
}

const NICHE_RESEARCH_PROMPT = `You are an elite YouTube Shorts strategist specializing in Faceless/Dark channels that generate millions of views with minimal production effort.

Your task: Analyze current viral trends and generate exactly 3 highly optimized YouTube search queries that will surface Shorts with MASSIVE viral potential.

## REQUIREMENTS FOR EACH QUERY:
1. HIGH RETENTION — Topics that hook viewers in the first 2 seconds and keep them watching.
2. FACELESS-FRIENDLY — Content that can be repurposed or recreated without showing a face (compilations, facts, stories, memes, fails, mysteries, historical content, nature, animals, space, motivation).
3. LOW PRODUCTION EFFORT — Easily scriptable with stock footage, AI images, or existing clips.
4. EVERGREEN + TRENDING — Mix of timeless topics and current viral themes.
5. COMMENT BAIT POTENTIAL — Topics that spark debate, curiosity, or "correction comments".

## FORMAT:
- Each query MUST end with "shorts" to filter YouTube results properly.
- Use English queries (they surface more diverse global content).
- Be specific but not too niche (balance virality with volume).

## EXAMPLES OF GOOD QUERIES:
- "stoic quotes shorts"
- "deep ocean creatures shorts"
- "historical ironies shorts"
- "psychology facts shorts"
- "space mysteries shorts"
- "animal fails shorts"
- "creepy facts shorts"

Return ONLY a valid JSON object with exactly one key:
{
  "queries": ["query1 shorts", "query2 shorts", "query3 shorts"]
}

Do NOT include any text outside the JSON object. No markdown, no explanations.`;

interface NicheResearchResult {
  queries: string[];
}

function parseNicheResponse(text: string): NicheResearchResult {
  let cleaned = text.trim();

  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fenceMatch) {
    cleaned = fenceMatch[1].trim();
  }

  const parsed = JSON.parse(cleaned);

  if (!Array.isArray(parsed.queries) || parsed.queries.length === 0) {
    throw new Error(`Invalid niche research shape — missing queries array: ${JSON.stringify(parsed)}`);
  }

  const validQueries: string[] = [];
  for (const q of parsed.queries) {
    if (typeof q === 'string' && q.trim().length > 0) {
      validQueries.push(q.trim());
    }
  }

  if (validQueries.length === 0) {
    throw new Error('No valid queries found in response');
  }

  return { queries: validQueries };
}

export async function researchNiches(): Promise<string[]> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured. Set it in .env before running the niche researcher.');
  }

  const genAI = new GoogleGenerativeAI(apiKey);
  const model = genAI.getGenerativeModel({ model: GEMINI_MODEL });

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      console.log(`🧠 Consulting Gemini for viral niches (attempt ${attempt}/${MAX_RETRIES})...`);
      const result = await model.generateContent(NICHE_RESEARCH_PROMPT);
      const responseText = result.response.text();
      const parsed = parseNicheResponse(responseText);

      console.log(`✅ AI recommended ${parsed.queries.length} search queries:`);
      for (let i = 0; i < parsed.queries.length; i++) {
        console.log(`   ${i + 1}. "${parsed.queries[i]}"`);
      }

      await sleep(DELAY_BETWEEN_CALLS_MS);
      return parsed.queries;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);

      if (isRateLimitError(msg) && attempt < MAX_RETRIES) {
        console.warn(`⏳ Rate limit hit — sleeping ${RATE_LIMIT_COOLDOWN_MS / 1000}s before retrying...`);
        await sleep(RATE_LIMIT_COOLDOWN_MS);
        continue;
      }

      if (attempt === MAX_RETRIES) {
        console.error(`💥 Niche research failed after ${MAX_RETRIES} attempts: ${msg}`);
        console.log('⚠️ Falling back to default queries...');
        return [
          'curiosidades shorts',
          'fatos desconhecidos shorts',
          'motivação shorts',
        ];
      }
    }
  }

  return [
    'curiosidades shorts',
    'fatos desconhecidos shorts',
    'motivação shorts',
  ];
}

if (require.main === module) {
  (async () => {
    console.log('🧠 Starting Niche Researcher (Standalone Mode)...');
    try {
      const queries = await researchNiches();
      console.log(`\n🏁 Done. Generated queries:`);
      console.dir(queries, { depth: null });
    } catch (error) {
      console.error('❌ Niche Researcher error:', error);
      process.exit(1);
    }
  })();
}
