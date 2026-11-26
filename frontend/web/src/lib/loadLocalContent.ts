// Shared loader for Nuvos Radar's local-fixture editorial content
// (business/moat/risks, leadership, industry) — one mechanism for all 5
// dynamic [ticker] routes, replacing the per-route duplicated
// `import msftDraft from "./msft.json"` + `Record<string, ...>` wiring.
//
// Diego, 2026-11-18: refactor to eliminate the manual 5-file wiring that
// made adding a new ticker require editing every route by hand. A new
// ticker now only needs its 3 JSON files dropped into previewContent/
// (and its leadership/industry subfolders) — no page.tsx edit required.
//
// Uses a dynamic `import()` with a relative template-literal path
// (`./previewContent/${slug}.json`, never the `@/` alias) because
// webpack/Vite resolve this as a "context module" at BUILD time: they
// statically scan that exact directory for every `.json` file that
// exists when the app is built, and bundle only those. A ticker with no
// matching file simply isn't in that context, so the import throws and
// we return null — there is no way to traverse outside that directory
// via the `slug`, because the bundler never looks anywhere else no
// matter what string is passed at runtime. The ALLOWED_TICKER check
// below is still applied first, as defense-in-depth and to fail fast
// with a clear "invalid ticker" signal instead of relying solely on
// that bundling behavior.
//
// This file deliberately lives OUTSIDE previewContent/, one level up —
// both webpack and Vite's dynamic-import-vars refuse a variable import
// that targets its OWN directory ("Variable imports cannot import their
// own directory"), so previewContent/'s 3 content locations must all be
// subdirectories relative to wherever this loader sits.

export type LocalContentCategory = "business" | "leadership" | "industry";

// Real tickers in this codebase's universe are plain uppercase letters,
// optionally with digits or a single hyphen/dot (BRK-B, BRK.B-style
// classes) — never slashes, dots-dots, or other path-like characters.
const ALLOWED_TICKER = /^[A-Z][A-Z0-9]{0,8}([.-][A-Z0-9]{1,4})?$/;

function slugFor(ticker: string): string | null {
  const upper = ticker.toUpperCase();
  if (!ALLOWED_TICKER.test(upper)) return null;
  return upper.toLowerCase();
}

/**
 * Loads a ticker's local preview-content fixture for one category, or
 * returns null when the ticker is invalid, has no fixture for that
 * category, or the file fails to parse. Never throws.
 */
export async function loadLocalContent(ticker: string, category: LocalContentCategory): Promise<unknown | null> {
  const slug = slugFor(ticker);
  if (!slug) return null;

  try {
    switch (category) {
      case "business": {
        const mod = (await import(`./previewContent/${slug}.json`)) as { default: unknown };
        return mod.default;
      }
      case "leadership": {
        const mod = (await import(`./previewContent/leadership/${slug}.json`)) as { default: unknown };
        return mod.default;
      }
      case "industry": {
        const mod = (await import(`./previewContent/industry/${slug}.json`)) as { default: unknown };
        return mod.default;
      }
      default:
        return null;
    }
  } catch {
    // No fixture for this ticker/category — the real-world normal case
    // for any ticker that doesn't have local preview content yet. Never
    // a blocker, same resilience discipline as the real API read path.
    return null;
  }
}
