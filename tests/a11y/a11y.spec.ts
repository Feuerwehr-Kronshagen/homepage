import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import fs from 'node:fs';
import path from 'node:path';

// Alle Seiten aus der von Hugo erzeugten Sitemap. Die Seite muss vorher mit
// baseURL http://localhost:4173/ gebaut werden (siehe makefile: 50-a11y-build).
const sitemapFile = path.resolve(__dirname, '../../public/sitemap.xml');
const pages = [
  ...new Set(
    [...fs.readFileSync(sitemapFile, 'utf8').matchAll(/<loc>([^<]+)<\/loc>/g)].map(
      (m) => new URL(m[1]).pathname,
    ),
  ),
].sort();

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

function formatViolations(violations: { id: string; impact?: string | null; help: string; nodes: { target: unknown }[] }[]) {
  return violations
    .map((v) => `- ${v.id} (${v.impact}): ${v.help}\n${v.nodes.map((n) => `    ${JSON.stringify(n.target)}`).join('\n')}`)
    .join('\n');
}

async function open(page: Page, url: string) {
  const response = await page.goto(url);
  expect(response?.status(), `HTTP-Status von ${url}`).toBeLessThan(400);
}

for (const url of pages) {
  test.describe(url, () => {
    test('axe: WCAG 2.2 A/AA ohne Verstöße', async ({ page }, testInfo) => {
      await open(page, url);
      const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
      await testInfo.attach('axe-wcag.json', { body: JSON.stringify(results.violations, null, 2), contentType: 'application/json' });

      // Nur zur Info (blockiert nicht): Best Practices und AAA-Kontrast (7:1),
      // weil die Erklärung zur Barrierefreiheit 7:1 verspricht.
      const extra = await new AxeBuilder({ page }).withTags(['best-practice', 'wcag2aaa']).analyze();
      for (const v of extra.violations) {
        testInfo.annotations.push({ type: 'hinweis', description: `${v.id}: ${v.help} (${v.nodes.length}x)` });
        if (testInfo.project.name.startsWith('chromium')) {
          console.log(`[hinweis][${testInfo.project.name}] ${url} ${v.id}: ${v.help}`);
          for (const n of v.nodes) console.log(`    ${JSON.stringify(n.target)} ${n.failureSummary?.split('\n')[1] ?? ''}`);
        }
      }
      await testInfo.attach('axe-hinweise.json', { body: JSON.stringify(extra.violations, null, 2), contentType: 'application/json' });

      expect(results.violations, formatViolations(results.violations)).toEqual([]);
    });

    test('Struktur: Sprache, Titel, eine h1, Überschriften ohne Sprünge, main', async ({ page }) => {
      await open(page, url);
      expect(await page.locator('html').getAttribute('lang')).toMatch(/^de/);
      expect((await page.title()).trim()).not.toBe('');
      await expect(page.locator('main')).toHaveCount(1);
      await expect(page.locator('h1'), 'genau eine h1 pro Seite').toHaveCount(1);

      const levels = await page.$$eval('h1, h2, h3, h4, h5, h6', (hs) =>
        hs.filter((h) => (h as HTMLElement).offsetParent !== null).map((h) => Number(h.tagName[1])),
      );
      const jumps = levels.flatMap((l, i) => (i > 0 && l > levels[i - 1] + 1 ? [`h${levels[i - 1]} → h${l}`] : []));
      expect(jumps, 'Überschriftenebenen dürfen nicht übersprungen werden').toEqual([]);
    });

    test('Reflow: kein Text abgeschnitten bei 320 px Breite (= 400 % Zoom)', async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 256 });
      await open(page, url);
      const outside = await page.evaluate(() => {
        const vw = document.documentElement.clientWidth;
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        const hits: string[] = [];
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const text = n.textContent?.trim();
          if (!text) continue;
          const range = document.createRange();
          range.selectNodeContents(n);
          for (const r of range.getClientRects()) {
            if (r.width > 0 && (r.right > vw + 1 || r.left < -1)) {
              hits.push(`"${text.slice(0, 40)}" (${Math.round(r.left)}–${Math.round(r.right)} px)`);
              break;
            }
          }
        }
        return hits;
      });
      expect(outside, 'Text außerhalb des sichtbaren Bereichs').toEqual([]);
    });

    test('reduced-motion: keine laufenden Animationen', async ({ page }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await open(page, url);
      const running = await page.evaluate(() =>
        document
          .getAnimations()
          .filter((a) => a.playState === 'running')
          .map((a) => (a as CSSAnimation).animationName ?? a.constructor.name),
      );
      expect(running).toEqual([]);
    });

    test('Tastatur: alles erreichbar, Fokus sichtbar, keine Fokusfalle', async ({ page, browserName }, testInfo) => {
      // WebKit überspringt Links bei Tab (macOS-Verhalten), daher nur Chromium/Firefox.
      test.skip(browserName === 'webkit', 'Tab-Navigation in WebKit nicht vergleichbar');
      await open(page, url);

      const focusable = await page.$$eval(
        'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])',
        (els) => els.filter((e) => (e as HTMLElement).offsetParent !== null && !(e as HTMLInputElement).disabled).length,
      );

      const reached: string[] = [];
      const noFocusStyle: string[] = [];
      for (let i = 0; i < focusable + 1; i++) {
        await page.keyboard.press('Tab');
        const info = await page.evaluate(() => {
          const el = document.activeElement as HTMLElement | null;
          if (!el || el === document.body) return null;
          el.scrollIntoView({ block: 'center' });
          const r = el.getBoundingClientRect();
          return {
            id: `${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 30)}"`,
            clip: { x: Math.max(0, r.x - 6), y: Math.max(0, r.y - 6), width: r.width + 12, height: r.height + 12 },
          };
        });
        if (!info) break; // Fokus hat die Seite verlassen → kein Fokus-Trap
        if (reached.includes(info.id) && reached[0] === info.id) break;
        reached.push(info.id);

        // Sichtbarer Fokus: Ausschnitt mit und ohne Fokus vergleichen.
        const focused = await page.screenshot({ clip: info.clip, animations: 'disabled' });
        await page.evaluate(() => {
          const el = document.activeElement as HTMLElement;
          el.dataset.a11yRefocus = '1';
          el.blur();
        });
        const blurred = await page.screenshot({ clip: info.clip, animations: 'disabled' });
        await page.evaluate(() => {
          const el = document.querySelector<HTMLElement>('[data-a11y-refocus]')!;
          delete el.dataset.a11yRefocus;
          el.focus({ focusVisible: true } as FocusOptions);
        });
        if (focused.equals(blurred)) noFocusStyle.push(info.id);
      }

      const first = reached[0] ?? '';
      if (!/^a "(zum inhalt|inhalt|springe)/i.test(first)) {
        testInfo.annotations.push({ type: 'hinweis', description: `Kein Skip-Link als erstes Fokusziel (erstes: ${first})` });
        console.log(`[hinweis][${testInfo.project.name}] ${url} kein Skip-Link (erstes Fokusziel: ${first})`);
      }
      expect(reached.length, 'alle fokussierbaren Elemente per Tab erreichbar').toBeGreaterThanOrEqual(focusable);
      expect(noFocusStyle, 'Elemente ohne sichtbaren Fokus').toEqual([]);
    });
  });
}
