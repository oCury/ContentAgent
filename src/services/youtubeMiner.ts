/**
 * Miner Module — "Octopus Method"
 *
 * Instead of blindly scrolling the generic /shorts feed, the miner searches
 * YouTube for targeted seed keywords, collects Shorts video IDs from the
 * search results, then batch-fetches engagement metrics (viewCount + likeCount)
 * from each video's watch page.
 *
 * Octopus Validation Rule:
 *   ACCEPT if (views >= 500k AND engagement >= 6%)
 *       OR (views >= 5M regardless of engagement — mega-viral pass)
 */

import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { PrismaClient, Platform } from '@prisma/client';

const DEFAULT_KEYWORDS = [
  'curiosidades shorts',
  'fatos desconhecidos shorts',
  'motivação shorts',
];

const MIN_VIEW_COUNT = 500_000;
const MEGA_VIRAL_VIEW_COUNT = 5_000_000;
const MIN_ENGAGEMENT_RATE = 0.06;
const MAX_RESULTS_PER_KEYWORD = 30;
const SCROLL_DELAY_MS = 1500;
const ELEMENT_WAIT_TIMEOUT_MS = 15000;
const NAVIGATION_TIMEOUT_MS = 60000;
const DEBUG_SCREENSHOT_DIR = './storage';

export interface MinedVideo {
  url: string;
  viewCount: number;
  likeCount: number;
}

function randomDelay(minMs: number, maxMs: number): Promise<void> {
  const delay = Math.floor(Math.random() * (maxMs - minMs + 1)) + minMs;
  return new Promise((resolve) => setTimeout(resolve, delay));
}

async function debugScreenshot(page: Page, label: string): Promise<void> {
  const safeName = label.replace(/[^a-zA-Z0-9_-]/g, '_');
  const filePath = `${DEBUG_SCREENSHOT_DIR}/debug_${safeName}.png`;
  try {
    await page.screenshot({ path: filePath, fullPage: true });
    console.log(`📸 Debug screenshot saved: ${filePath}`);
  } catch (err) {
    console.warn(`⚠️ Failed to save screenshot (${label}):`, err);
  }
}

async function dismissConsentDialog(page: Page): Promise<void> {
  const consentSelectors = [
    'tp-yt-paper-dialog button[aria-label*="Accept"]',
    'tp-yt-paper-dialog button[aria-label*="Reject"]',
    'ytd-consent-bump-v2-lightbox button[aria-label*="Accept"]',
    'ytd-consent-bump-v2-lightbox button[aria-label*="Reject"]',
    'button[aria-label="Accept all"]',
    'button[aria-label="Reject all"]',
    'button:has-text("Accept all")',
    'button:has-text("Reject all")',
    'button:has-text("Accept")',
    'button:has-text("I agree")',
    '[class*="consent"] button',
    'form[action*="consent"] button',
  ];

  for (const selector of consentSelectors) {
    try {
      const btn = page.locator(selector).first();
      if (await btn.isVisible({ timeout: 2000 }).catch(() => false)) {
        console.log(`✅ Consent dialog dismissed via: ${selector}`);
        await btn.click({ timeout: 5000 });
        await randomDelay(1000, 2000);
        await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
        return;
      }
    } catch { /* try next */ }
  }

  try {
    for (const frame of page.frames()) {
      if (!frame.url().includes('consent')) continue;
      for (const sel of ['button[aria-label="Accept all"]', 'button:has-text("Accept all")']) {
        const btn = frame.locator(sel).first();
        if (await btn.isVisible({ timeout: 1000 }).catch(() => false)) {
          await btn.click({ timeout: 5000 });
          await randomDelay(1000, 2000);
          return;
        }
      }
    }
  } catch { /* no iframe consent */ }
}

/**
 * Collect Shorts video IDs from YouTube search results for a single keyword.
 * Scrolls the search page to gather up to MAX_RESULTS_PER_KEYWORD unique IDs.
 */
async function collectIdsFromSearch(
  page: Page,
  keyword: string
): Promise<string[]> {
  const searchUrl =
    `https://www.youtube.com/results?search_query=${encodeURIComponent(keyword)}&sp=EgIYAQ%253D%253D`;
  //                                                              sp param = Shorts filter

  console.log(`🔎 Searching: "${keyword}"`);
  await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: NAVIGATION_TIMEOUT_MS });
  await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {});
  await randomDelay(2000, 3000);

  const collected = new Set<string>();
  let scrollAttempts = 0;
  const maxScrollAttempts = 10;

  while (collected.size < MAX_RESULTS_PER_KEYWORD && scrollAttempts < maxScrollAttempts) {
    const ids: string[] = await page.evaluate(`
      (() => {
        const AD_TAGS = ['ytd-ad-slot-renderer', 'ytd-promoted-sparkles-web-renderer',
                         'ytd-promoted-video-renderer', 'ytd-display-ad-renderer',
                         'ytd-in-feed-ad-layout-renderer'];
        const AD_LABELS = ['patrocinado', 'sponsored', 'anúncio', 'ad'];

        function isInsideAd(el) {
          let node = el;
          while (node && node !== document.body) {
            const tag = node.tagName ? node.tagName.toLowerCase() : '';
            if (AD_TAGS.includes(tag)) return true;
            const text = (node.getAttribute && (
              node.getAttribute('aria-label') ||
              node.getAttribute('data-style') || '')) || '';
            if (AD_LABELS.some(l => text.toLowerCase().includes(l))) return true;
            const badge = node.querySelector && node.querySelector(
              '[class*="badge"], [class*="ad-badge"], span.ytd-badge-supported-renderer');
            if (badge) {
              const badgeText = (badge.textContent || '').trim().toLowerCase();
              if (AD_LABELS.some(l => badgeText.includes(l))) return true;
            }
            node = node.parentElement;
          }
          return false;
        }

        const ids = [];
        const links = document.querySelectorAll('a[href*="/shorts/"]');
        for (const link of links) {
          if (isInsideAd(link)) continue;
          const match = link.href.match(/shorts\\/([^/?&#]+)/);
          if (match) ids.push(match[1]);
        }
        return [...new Set(ids)];
      })()
    `);

    const before = collected.size;
    for (const id of ids) collected.add(id);

    if (collected.size === before) scrollAttempts++;
    else scrollAttempts = 0;

    await page.evaluate('window.scrollBy(0, window.innerHeight * 2)');
    await randomDelay(SCROLL_DELAY_MS, SCROLL_DELAY_MS + 800);
  }

  console.log(`   ↳ Collected ${collected.size} Shorts IDs for "${keyword}"`);
  return Array.from(collected);
}

interface VideoMetrics {
  viewCount: number;
  likeCount: number;
}

/**
 * Fetch viewCount and likeCount from a video's regular watch page HTML.
 * YouTube embeds this data in ytInitialPlayerResponse / ytInitialData.
 */
async function fetchVideoMetrics(
  context: BrowserContext,
  videoId: string
): Promise<VideoMetrics> {
  try {
    const url = `https://www.youtube.com/watch?v=${videoId}`;
    const response = await context.request.get(url, { timeout: 10000 });
    const html = await response.text();

    let viewCount = 0;
    let likeCount = 0;

    const paidPromotion = /"paidContentOverlay"|"paid promotion"|"includedPaidPromotion"\s*:\s*true/i.test(html);
    if (paidPromotion) {
      console.log(`🚫 [${videoId}] Paid promotion / sponsored — skipping`);
      return { viewCount: 0, likeCount: 0 };
    }

    const vcMatch = html.match(/"viewCount"\s*:\s*"(\d+)"/);
    if (vcMatch) viewCount = parseInt(vcMatch[1], 10) || 0;

    // likeCount appears in the accessibility text or in the engagement data
    // "accessibilityData":{"label":"123,456 likes"}
    const likeAccessibility = html.match(/accessibilityData[^}]*label[^"]*"([\d,]+)\s*likes?"/i);
    if (likeAccessibility) {
      likeCount = parseInt(likeAccessibility[1].replace(/,/g, ''), 10) || 0;
    }

    // Fallback: "likeCount" in JSON (some page variants)
    if (likeCount === 0) {
      const lcMatch = html.match(/"likeCount"\s*:\s*"?(\d+)"?/);
      if (lcMatch) likeCount = parseInt(lcMatch[1], 10) || 0;
    }

    // Fallback: "likesCount" or factoid text like "1.2M"
    if (likeCount === 0) {
      const factoidMatch = html.match(
        /"factoid[^"]*"[^}]*"value"\s*:\s*"([\d.]+[KMB]?)"/i
      );
      if (factoidMatch) {
        likeCount = parseCompactNumber(factoidMatch[1]);
      }
    }

    return { viewCount, likeCount };
  } catch {
    return { viewCount: 0, likeCount: 0 };
  }
}

/**
 * Parse compact number strings like "1.2M", "150K", "3B" into integers.
 */
function parseCompactNumber(text: string): number {
  if (!text) return 0;
  const cleaned = text.trim();
  const match = cleaned.match(/([\d.]+)\s*([KMB])?/i);
  if (!match) return 0;
  const num = parseFloat(match[1]);
  if (isNaN(num)) return 0;
  const suffix = (match[2] || '').toUpperCase();
  if (suffix === 'K') return Math.floor(num * 1_000);
  if (suffix === 'M') return Math.floor(num * 1_000_000);
  if (suffix === 'B') return Math.floor(num * 1_000_000_000);
  return Math.floor(num);
}

/**
 * Batch-fetch engagement metrics for a list of video IDs.
 */
async function batchFetchMetrics(
  context: BrowserContext,
  videoIds: string[]
): Promise<Map<string, VideoMetrics>> {
  const results = new Map<string, VideoMetrics>();
  console.log(`📡 Fetching engagement metrics for ${videoIds.length} videos...`);

  for (let i = 0; i < videoIds.length; i++) {
    const id = videoIds[i];
    const metrics = await fetchVideoMetrics(context, id);
    results.set(id, metrics);

    if ((i + 1) % 10 === 0) {
      console.log(`   ...fetched ${i + 1}/${videoIds.length}`);
    }

    await randomDelay(300, 700);
  }

  console.log(`✅ Metrics fetched for ${results.size} videos`);
  return results;
}

/**
 * Apply the Octopus Validation Rule:
 *   ACCEPT if (views >= 500k AND engagement >= 6%)
 *       OR (views >= 5M regardless of engagement — mega-viral pass)
 */
function applyOctopusRule(
  videoId: string,
  metrics: VideoMetrics
): MinedVideo | null {
  const { viewCount, likeCount } = metrics;
  const url = `https://www.youtube.com/shorts/${videoId}`;

  if (viewCount === 0) {
    console.log(`🔎 [${videoId}] Views: 0 — SKIPPED (no data)`);
    return null;
  }

  const engagementRate = likeCount / viewCount;
  const engagementPct = (engagementRate * 100).toFixed(1);
  const viewsLabel = formatNumber(viewCount);
  const likesLabel = formatNumber(likeCount);

  const isMegaViral = viewCount >= MEGA_VIRAL_VIEW_COUNT;
  const passesStandardRule = viewCount >= MIN_VIEW_COUNT && engagementRate >= MIN_ENGAGEMENT_RATE;

  if (isMegaViral) {
    console.log(
      `🔎 [${videoId}] Views: ${viewsLabel}, Likes: ${likesLabel} (${engagementPct}%) — ACCEPTED ✅ (mega-viral)`
    );
    return { url, viewCount, likeCount };
  }

  if (passesStandardRule) {
    console.log(
      `🔎 [${videoId}] Views: ${viewsLabel}, Likes: ${likesLabel} (${engagementPct}%) — ACCEPTED ✅`
    );
    return { url, viewCount, likeCount };
  }

  const reasons: string[] = [];
  if (viewCount < MIN_VIEW_COUNT) reasons.push(`views < 500k`);
  if (engagementRate < MIN_ENGAGEMENT_RATE) reasons.push(`engagement ${engagementPct}% < 6%`);

  console.log(
    `🔎 [${videoId}] Views: ${viewsLabel}, Likes: ${likesLabel} (${engagementPct}%) — REJECTED ❌ (${reasons.join(', ')})`
  );
  return null;
}

function formatNumber(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toString();
}

/**
 * Octopus Method entry point.
 * Searches YouTube for each seed keyword, collects Shorts IDs, fetches
 * engagement metrics, and filters through the Octopus Validation Rule.
 */
export async function mineYouTubeShorts(
  queries: string[] = DEFAULT_KEYWORDS
): Promise<MinedVideo[]> {
  console.log(`🔍 Mining with ${queries.length} search queries:`);
  for (let i = 0; i < queries.length; i++) {
    console.log(`   ${i + 1}. "${queries[i]}"`);
  }
  const headless = process.env.HEADLESS !== 'false';
  let browser: Browser | null = null;
  let context: BrowserContext | null = null;

  try {
    browser = await chromium.launch({
      headless,
      args: [
        '--disable-blink-features=AutomationControlled',
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-accelerated-2d-canvas',
      ],
    });

    context = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      locale: 'en-US',
      timezoneId: 'America/New_York',
    });

    const page = await context.newPage();
    page.setDefaultTimeout(ELEMENT_WAIT_TIMEOUT_MS);
    page.setDefaultNavigationTimeout(NAVIGATION_TIMEOUT_MS);

    // Initial navigation to dismiss consent
    await page.goto('https://www.youtube.com', {
      waitUntil: 'domcontentloaded',
      timeout: NAVIGATION_TIMEOUT_MS,
    });
    await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {});
    await dismissConsentDialog(page);
    await debugScreenshot(page, 'after_consent');

    // Phase 1: Collect video IDs across all keywords
    const allVideoIds = new Set<string>();

    for (const query of queries) {
      const ids = await collectIdsFromSearch(page, query);
      for (const id of ids) allVideoIds.add(id);
      await randomDelay(2000, 4000);
    }

    console.log(`\n🐙 Octopus Phase 1 complete: ${allVideoIds.size} unique Shorts IDs collected`);
    await debugScreenshot(page, 'after_collection');

    if (allVideoIds.size === 0) {
      console.log('⚠️ No Shorts found for any keyword.');
      return [];
    }

    // Phase 2: Batch-fetch engagement metrics
    const metrics = await batchFetchMetrics(context, Array.from(allVideoIds));

    // Phase 3: Apply Octopus Validation Rule
    console.log(`\n🐙 Octopus Phase 3: Applying validation rule...`);
    console.log(`   Standard: ≥${MIN_VIEW_COUNT.toLocaleString()} views AND ≥${(MIN_ENGAGEMENT_RATE * 100)}% engagement`);
    console.log(`   Mega-viral: ≥${MEGA_VIRAL_VIEW_COUNT.toLocaleString()} views (any engagement)\n`);

    const validVideos: MinedVideo[] = [];
    for (const [videoId, m] of metrics) {
      const result = applyOctopusRule(videoId, m);
      if (result) validVideos.push(result);
    }

    await debugScreenshot(page, 'after_validation');
    return validVideos;
  } finally {
    if (context) await context.close();
    if (browser) await browser.close();
  }
}

const DEFAULT_NICHE_NAME = 'Uncategorized';

/**
 * Persists mined videos to the TrendSource table via Prisma.
 * Uses upsert on originalUrl to handle duplicates gracefully.
 * Saves both viewCount and likeCount.
 */
export async function persistMinedVideos(
  videos: MinedVideo[],
  prisma?: PrismaClient
): Promise<{ created: number; updated: number; skipped: number }> {
  const db = prisma ?? new PrismaClient();
  const shouldDisconnect = !prisma;

  let created = 0;
  let updated = 0;
  let skipped = 0;

  try {
    const niche = await db.niche.upsert({
      where: { name: DEFAULT_NICHE_NAME },
      update: { lastAnalyzed: new Date() },
      create: { name: DEFAULT_NICHE_NAME },
    });

    for (const video of videos) {
      const result = await db.trendSource.upsert({
        where: { originalUrl: video.url },
        update: {
          viewCount: BigInt(video.viewCount),
          likeCount: video.likeCount,
        },
        create: {
          originalUrl: video.url,
          viewCount: BigInt(video.viewCount),
          likeCount: video.likeCount,
          publishDate: new Date(),
          platform: Platform.YOUTUBE_SHORTS,
          nicheId: niche.id,
        },
      });

      const isNew = result.createdAt.getTime() >= Date.now() - 5000;
      if (isNew) created++;
      else updated++;
    }

    skipped = videos.length - created - updated;
    if (skipped < 0) skipped = 0;

    console.log(
      `📊 Persistence summary: ${created} new, ${updated} updated (${videos.length} total processed)`
    );

    return { created, updated, skipped };
  } finally {
    if (shouldDisconnect) {
      await db.$disconnect();
    }
  }
}

if (require.main === module) {
  (async () => {
    console.log('🐙 Iniciando o Octopus Miner (Modo Teste)...');
    try {
      const results = await mineYouTubeShorts();
      console.log(`\n✅ Mining complete! ${results.length} videos passed the Octopus Rule.`);
      console.dir(results, { depth: null });

      if (results.length > 0) {
        console.log('\n💾 Saving to database...');
        const summary = await persistMinedVideos(results);
        console.log(`🏁 Done: ${summary.created} new, ${summary.updated} updated.`);
      } else {
        console.log('⚠️ No videos passed validation. Nothing to save.');
      }
    } catch (error) {
      console.error('❌ Mining error:', error);
    }
  })();
}
