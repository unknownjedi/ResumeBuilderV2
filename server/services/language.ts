/**
 * Lightweight, deterministic language detection for job postings.
 *
 * We only need coarse confidence: is this posting English (or another Latin
 * language we can filter out), or is it written in a script we can identify?
 * No network calls and no model downloads, so discovery stays fast and offline.
 */

export const SUPPORTED_LANGUAGE_CODES = [
  "en",
  "de",
  "fr",
  "es",
  "pt",
  "nl",
  "it",
  "ja",
  "ko",
  "zh",
  "hi",
  "ar",
  "ru",
  "he",
  "th",
  "unknown",
] as const;
export type DetectedLanguage = (typeof SUPPORTED_LANGUAGE_CODES)[number];

type LatinLanguage = "en" | "de" | "fr" | "es" | "pt" | "nl" | "it";

const STOPWORDS: Record<LatinLanguage, Set<string>> = {
  en: new Set([
    "the", "and", "for", "with", "you", "your", "will", "are", "have", "this",
    "that", "from", "our", "team", "work", "experience", "role", "about", "who",
    "build", "using", "across", "their", "what", "not", "but", "can", "all",
  ]),
  de: new Set([
    "der", "die", "das", "und", "mit", "für", "fur", "sie", "wir", "ist",
    "nicht", "auf", "ein", "eine", "einen", "als", "bei", "aus", "auch",
    "werden", "wird", "haben", "hat", "oder", "sich", "dem", "den", "des",
    "zur", "zum", "über", "uber", "unser", "unsere", "deine", "dein",
  ]),
  fr: new Set([
    "le", "la", "les", "et", "pour", "avec", "vous", "nous", "est", "pas",
    "sur", "un", "une", "des", "du", "dans", "au", "aux", "ce", "cette",
    "qui", "que", "votre", "notre", "être", "etre", "avoir", "plus",
  ]),
  es: new Set([
    "el", "la", "los", "las", "y", "para", "con", "usted", "nosotros", "es",
    "no", "en", "un", "una", "del", "por", "que", "su", "sus", "nuestro",
    "nuestra", "ser", "tener", "más", "mas", "como", "sobre",
  ]),
  pt: new Set([
    "o", "a", "os", "as", "e", "para", "com", "você", "voce", "nós", "nos",
    "é", "nao", "não", "em", "um", "uma", "do", "da", "por", "que", "seu",
    "sua", "nosso", "nossa", "ser", "ter", "mais", "como", "sobre",
  ]),
  nl: new Set([
    "de", "het", "een", "en", "voor", "met", "je", "wij", "is", "niet",
    "op", "van", "dat", "die", "als", "bij", "uit", "ook", "worden", "wordt",
    "hebben", "heeft", "of", "zich", "onze", "jouw", "over",
  ]),
  it: new Set([
    "il", "lo", "la", "gli", "le", "e", "per", "con", "tu", "noi", "è", "non",
    "in", "un", "una", "del", "della", "che", "suo", "sua", "nostro", "nostra",
    "essere", "avere", "più", "piu", "come", "sopra",
  ]),
};

const SCRIPT_PATTERNS: Array<{ code: DetectedLanguage; pattern: RegExp }> = [
  { code: "ja", pattern: /[\u3040-\u30ff]/ },
  { code: "ko", pattern: /[\uac00-\ud7af]/ },
  { code: "zh", pattern: /[\u4e00-\u9fff]/ },
  { code: "hi", pattern: /[\u0900-\u097f]/ },
  { code: "ar", pattern: /[\u0600-\u06ff]/ },
  { code: "ru", pattern: /[\u0400-\u04ff]/ },
  { code: "he", pattern: /[\u0590-\u05ff]/ },
  { code: "th", pattern: /[\u0e00-\u0e7f]/ },
];

function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[’']/g, "'")
    .split(/[^a-zà-ÿ\u00df]+/u)
    .filter((word) => word.length > 1);
}

/**
 * Returns an ISO-639-1-ish code when confident, otherwise `"unknown"`.
 * Short strings (under 25 words) intentionally return `"unknown"` so we never
 * hide a job because of a title alone.
 */
export function detectLanguage(text: string | null | undefined): DetectedLanguage {
  const input = (text ?? "").trim();
  if (!input) return "unknown";

  for (const { code, pattern } of SCRIPT_PATTERNS) {
    if (pattern.test(input.slice(0, 4000))) return code;
  }

  const tokens = words(input);
  if (tokens.length < 25) return "unknown";

  const scores: Record<string, number> = {};
  for (const [code, stopwords] of Object.entries(STOPWORDS)) {
    scores[code] = 0;
  }
  for (const token of tokens) {
    for (const [code, stopwords] of Object.entries(STOPWORDS)) {
      if (stopwords.has(token)) scores[code] += 1;
    }
  }

  // German-specific orthography is a strong signal even in short snippets.
  if (/[äöüß]/i.test(input)) scores.de += 3;

  let best = "unknown";
  let bestScore = 0;
  let total = 0;
  for (const [code, score] of Object.entries(scores)) {
    total += score;
    if (score > bestScore) {
      best = code;
      bestScore = score;
    }
  }

  if (bestScore < 6) return "unknown";
  // Require a clear winner so mixed postings are not misclassified.
  if (total > 0 && bestScore / total < 0.42) return "unknown";
  return best as DetectedLanguage;
}

export function isEnglishLanguage(language: string | null | undefined): boolean {
  return !language || language === "en" || language === "unknown";
}
