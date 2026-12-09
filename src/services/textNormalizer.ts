export function normalizeText(text: string | null | undefined): string {
  if (!text) return '';
  let str = String(text);

  // Normalize Unicode representation (NFC keeps combined accents nicely)
  str = str.normalize('NFC');

  // Replace carriage returns and multiple newlines
  str = str.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  str = str.replace(/\n{2,}/g, '\n');

  // Remove zero-width spaces, non-breaking spaces, control characters except standard punctuation & newlines
  str = str.replace(/[\u200B-\u200D\uFEFF]/g, '');
  str = str.replace(/\u00A0/g, ' ');

  // Condense multiple spaces into a single space
  str = str.replace(/[ \t]{2,}/g, ' ');

  // Trim lines
  str = str.split('\n').map(line => line.trim()).join(' ');

  // Final trim
  return str.trim();
}

/**
 * Generates a fast SHA-like hash or simple consistent hash code for caching and deduplication
 */
export function hashText(text: string): string {
  const norm = normalizeText(text).toLowerCase();
  let hash = 0;
  for (let i = 0; i < norm.length; i++) {
    const char = norm.charCodeAt(i);
    hash = (hash << 5) - hash + char;
    hash |= 0; // Convert to 32bit integer
  }
  return 'h_' + Math.abs(hash).toString(16) + '_' + norm.length;
}

/**
 * Cleans CRM template headers, unchecked checkbox options, bounded negative
 * security-question templates, full technical UUIDs, trailing advisor signatures,
 * and underscore separator lines exclusively for classification and clean evidence.
 * Does NOT mutate the original record text and preserves useful IDs (expedientes,
 * CUS codes, transaction references) as well as checked options like "(X)" / "(x)".
 */
export function cleanTextForClassification(text: string): string {
  if (!text) return '';
  let working = String(text)
    .normalize('NFC')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ');

  // 2.1 Remove technical CRM headers without deleting the client's request after them
  const nextFieldLookahead =
    '(?=\\n|\\||;|\\b(?:Detalle\\s+de\\s+tu\\s+solicitud|Detalle\\s+del\\s+caso|Descripci[oó]n(?:\\s+detallada)?|DESC_DETALLADA|Producto\\s+asociado\\s+a\\s+la\\s+radicaci[oó]n|Nombre\\s+(?:de\\s+)?perfil\\s+social|Perfil\\s+social|Seguidores|Impacto|Datos\\s+de\\s+contacto)\\b\\s*[:\\-]|$)';

  // "Producto asociado a la radicación: ...;" (or up to next header / newline / |)
  working = working.replace(
    new RegExp(
      `(?:^|[\\n|;\\s])Producto\\s+asociado\\s+a\\s+la\\s+radicaci[oó]n\\s*[:\\-]?\\s*[^\\n|;]*?(?:;|\\||${nextFieldLookahead})`,
      'gi'
    ),
    ' '
  );

  // "Nombre perfil social: ... Impacto: Alto (...) Bajo (...)" and standalone social/impact metadata
  working = working.replace(
    new RegExp(
      `(?:^|[\\n|;\\s])(?:Nombre\\s+(?:de\\s+)?)?perfil\\s+social\\s*[:\\-]?\\s*[^\\n|;]*?(?:;|\\||${nextFieldLookahead})`,
      'gi'
    ),
    ' '
  );
  working = working.replace(
    new RegExp(
      `(?:^|[\\n|;\\s])Seguidores\\s*[:\\-]?\\s*[\\d.,kKmM\\s]{0,20}(?:;|\\||${nextFieldLookahead})`,
      'gi'
    ),
    ' '
  );
  // Impacto with checkbox options like "Impacto: Alto ( ) Medio ( ) Bajo (X)" or "Impacto: Alto"
  working = working.replace(
    /(?:^|[\n|;\s])Impacto\s*[:\-]\s*(?:(?:Alto|Medio|Bajo|Cr[ií]tico)\s*(?:[\(\[]\s*[xX]?\s*[\)\]])?\s*){1,4}(?:[;|]|(?=\n|$|\s+(?:Detalle|Descripci[oó]n|El\s+cliente|La\s+cliente|Cliente|Solicito|Manifiesta)))/gi,
    ' '
  );
  working = working.replace(
    new RegExp(
      `(?:^|[\\n|;\\s])Datos\\s+de\\s+contacto\\s*[:\\-]?\\s*[^\\n|;]*?(?:;|\\||${nextFieldLookahead})`,
      'gi'
    ),
    ' '
  );

  // Strip ONLY the technical label "Detalle de tu solicitud:" (keep the petition that follows)
  working = working.replace(
    /(?:^|[\n|;\s])Detalle\s+de\s+tu\s+solicitud\s*[:\-]\s*/gi,
    ' '
  );

  // 2.3 Remove bounded negative security-question templates conservatively
  // Only delete when the template boundary is clearly identifiable (..., ., ;, |, newline, or narrative opener)
  const narrativeBoundary =
    '(?:\\.{2,3}|[.;|]|\\n|(?=\\s+(?:El\\s+cliente|La\\s+cliente|Cliente|El\\s+titular|La\\s+titular|El\\s+usuario|La\\s+usuaria|Solicit[oa]|Manifiest[ao]|Report[oa]|Inform[ao]|Reclam[oa]|Se\\s+comunica|Indica|Presenta)\\b)|$)';

  // Pattern A: "Titular informa que SI() NO(X)..." / "Titular informa que SI ( ) NO (X) ..."
  working = working.replace(
    new RegExp(
      `(?:^|[\\n|;\\s])Titular\\s+informa\\s+que\\s+[^\\n.;|]{0,80}?\\bSI\\s*[\\(\\[]\\s*[\\)\\]]\\s*(?:\\/|\\||-|,)?\\s*NO\\s*[\\(\\[]\\s*[xX]\\s*[\\)\\]][^\\n.;|]{0,120}?${narrativeBoundary}`,
      'gi'
    ),
    ' '
  );

  // Pattern B: "Si __No_x_..." / "Si ___ No _x_..." (bounded negative underscore checkboxes)
  working = working.replace(
    new RegExp(
      `(?:^|[\\n|;\\s])(?:[^\\n.;|]{0,60}?:\\s*)?\\bS[ií]\\s*_+[\\s\\/_-]*No\\s*_+[xX]_+[^\\n.;|]{0,120}?${narrativeBoundary}`,
      'gi'
    ),
    ' '
  );

  // 2.2 Remove ONLY explicitly unchecked product/form checkboxes: Label (   ) or Label [   ]
  // CRITICAL: Preserve checked options like "(X)", "( X)", "(x)", "[X]" verbatim!
  const knownUncheckedProductRx =
    /(?:^|[\s|;,•\-])(?:Tarjeta(?:s)?\s+(?:de\s+)?Cr[eé]dito|Tarjeta(?:s)?\s+(?:de\s+)?D[eé]bito|Cta\.?\s*(?:de\s+)?Ahorros?|Cuenta\s+(?:de\s+)?Ahorros?|Cta\.?\s*(?:de\s+)?Corriente|Cuenta\s+Corriente|Cr[eé]dito(?:\s+(?:de\s+)?(?:Vivienda|Veh[ií]culo|Consumo|Libre\s+Inversi[oó]n|Hipotecario|Rotativo))?|C\.?D\.?T\.?s?|Fiducia|TC|TDC|TD|Leasing|Libranza|Seguro|P[oó]liza|Otro(?:s)?)\s*[\(\[]\s*[\)\]]/gi;
  working = working.replace(knownUncheckedProductRx, ' ');

  // Secondary pass for any remaining short option labels directly followed by an empty checkbox "( )" / "[ ]"
  // (runs only if an empty checkbox still exists; never matches "(X)" or "(x)")
  if (/[\(\[]\s*[\)\]]/.test(working)) {
    working = working.replace(
      /(?:^|[\s|;,•\-])(?:[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]{2,20}(?:\.?\s+[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]{1,20}){0,3})\s*[\(\[]\s*[\)\]]/g,
      ' '
    );
  }

  // 2.4 Additional technical noise:
  // - Full technical UUIDs (8-4-4-4-12 hex format); preserves expedientes, CUS, and transaction refs
  working = working.replace(
    /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
    ' '
  );

  // - Trailing advisor signatures with format "//usuario" at end of line/text (never touches https://...)
  working = working.replace(/(?:^|\s)\/\/[a-zA-Z0-9._-]{2,30}(?=\s*(?:\n|$))/g, ' ');

  // - Long underscore separator sequences (4+ underscores, e.g. "___________")
  working = working.replace(/_{4,}/g, ' ');

  // Final cleanup reusing normalizeText while removing stray leading/trailing separators left by stripped headers
  const normalized = normalizeText(working)
    .replace(/^[\s;|:\-•]+/, '')
    .replace(/\s+([,.;:])/g, '$1')
    .trim();

  return normalized;
}

/**
 * Extracts clean, word-boundary-truncated textual evidence from rawText:
 * 1. Applies cleanTextForClassification
 * 2. Condenses whitespace/newlines
 * 3. Never splits words when truncating and includes "..." within maxLen
 * 4. Safely handles empty/null/undefined inputs without mutating the original text
 */
export function extractCleanEvidence(rawText: string, maxLen = 180): string {
  if (!rawText) return '';
  const cleaned = normalizeText(cleanTextForClassification(String(rawText)));
  if (!cleaned) return '';

  const limit = Number.isFinite(maxLen) ? Math.max(0, Math.floor(maxLen)) : 180;
  if (limit === 0) return '';
  if (cleaned.length <= limit) return cleaned;
  if (limit <= 3) return cleaned.slice(0, limit);

  const ellipsis = '...';
  const maxBodyLen = limit - ellipsis.length;
  const candidate = cleaned.slice(0, maxBodyLen + 1);
  const lastSpaceIdx = candidate.lastIndexOf(' ');

  let cut =
    lastSpaceIdx > 0
      ? candidate.slice(0, lastSpaceIdx)
      : cleaned.slice(0, maxBodyLen);

  // Avoid trailing dangling punctuation before ellipsis
  cut = cut.replace(/[\s,;:\-]+$/g, '');
  if (!cut) {
    cut = cleaned.slice(0, maxBodyLen).trim();
  }

  return `${cut}${ellipsis}`;
}

