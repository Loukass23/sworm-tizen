/**
 * Language-code → display-name mapping shared by the audio-track reader
 * (`MediaSurface`) and the stream picker's language hints.
 *
 * AVPlay and release metadata report ISO-639 codes (`eng`, `fre`, …); the OSD
 * shows the English name when one is known and falls back to the raw code.
 */

const LANGUAGE_NAMES: Record<string, string> = {
  eng: "English",
  en: "English",
  fre: "French",
  fra: "French",
  fr: "French",
  ger: "German",
  deu: "German",
  de: "German",
  spa: "Spanish",
  es: "Spanish",
  ita: "Italian",
  it: "Italian",
  por: "Portuguese",
  pt: "Portuguese",
  rus: "Russian",
  ru: "Russian",
  jpn: "Japanese",
  ja: "Japanese",
  kor: "Korean",
  ko: "Korean",
  chi: "Chinese",
  zho: "Chinese",
  zh: "Chinese",
  ara: "Arabic",
  ar: "Arabic",
  hin: "Hindi",
  hi: "Hindi",
  nld: "Dutch",
  dut: "Dutch",
  pol: "Polish",
  swe: "Swedish",
  dan: "Danish",
  nor: "Norwegian",
  fin: "Finnish",
  tur: "Turkish",
  cze: "Czech",
  ces: "Czech",
  hun: "Hungarian",
  ell: "Greek",
  gre: "Greek",
  heb: "Hebrew",
  tha: "Thai",
  ukr: "Ukrainian",
  mul: "Multiple",
  und: "",
}

/** Best-effort display name for a language code (`eng` → `English`). */
export function languageDisplayName(code: string): string {
  const key = code.trim().toLowerCase()
  if (key in LANGUAGE_NAMES) return LANGUAGE_NAMES[key]
  return code.trim().toUpperCase()
}
