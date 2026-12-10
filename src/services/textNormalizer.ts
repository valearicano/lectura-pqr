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

export interface DeclaredCrmProduct {
  raw: string;
  kind: 'TARJETA' | 'CARTERA' | 'OTRO';
  normalized: string;
}

/**
 * Extracts a CRM-declared product formatted as "Producto: <nombre>" (distinct from
 * "Producto asociado a la radicación: ..."). When present, this declared product
 * takes precedence over loose product keywords in the body text.
 */
export function extractDeclaredCrmProduct(rawText: string): DeclaredCrmProduct | null {
  if (!rawText) return null;
  const text = String(rawText).replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  // Match "Producto: <nombre>" (negative lookahead excludes "Producto asociado a la radicación")
  const match = text.match(
    /(?:^|[\n|;])\s*Producto(?!\s+asociado\s+a\s+la\s+radicaci[oó]n)\s*[:\-]\s*([^\n|;]{2,80})/i
  );
  if (!match) return null;

  const rawValue = match[1].trim();
  if (!rawValue) return null;

  // If the line is a checkbox template ("Producto: Tarjeta de Crédito ( ) CDT (X)"), let checkbox logic handle it
  if (/[\(\[]\s*[xX]?\s*[\)\]]/.test(rawValue)) {
    return null;
  }

  const folded = rawValue
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  // Credit Card signals (tarjeta de crédito, Signature, Black, Platinum, Visa, Mastercard, etc.)
  if (
    /\btarjeta(?:s)?\s+(?:de\s+)?credito\b/i.test(folded) ||
    /\b(?:signature|black|platinum|infinite|gold|clasica|visa|mastercard|amex|american\s+express|diners|tc|tdc)\b/i.test(
      folded
    ) ||
    (/\btarjeta\b/i.test(folded) && !/\bdebito\b/i.test(folded))
  ) {
    return { raw: rawValue, kind: 'TARJETA', normalized: 'TARJETA DE CRÉDITO' };
  }

  // Cartera signals (leasing, crédito libre destino, crediservice, vivienda, vehículo, libranza, consumo)
  if (/\bleasing\b/i.test(folded)) {
    return { raw: rawValue, kind: 'CARTERA', normalized: 'LEASING' };
  }
  if (/\blibre\s+(?:destino|inversion)\b/i.test(folded)) {
    return { raw: rawValue, kind: 'CARTERA', normalized: 'CRÉDITO DE LIBRE INVERSIÓN' };
  }
  if (/\bcrediservice\b|\brotativo\b/i.test(folded)) {
    return { raw: rawValue, kind: 'CARTERA', normalized: 'CRÉDITO ROTATIVO' };
  }
  if (/\bvivienda\b|\bhipotecari/i.test(folded)) {
    return { raw: rawValue, kind: 'CARTERA', normalized: 'CRÉDITO DE VIVIENDA' };
  }
  if (/\bvehiculo\b|\bautomovil\b|\bautomotriz\b/i.test(folded)) {
    return { raw: rawValue, kind: 'CARTERA', normalized: 'CRÉDITO DE VEHÍCULO' };
  }
  if (/\blibranza\b/i.test(folded)) {
    return { raw: rawValue, kind: 'CARTERA', normalized: 'LIBRANZA' };
  }
  if (/\bconsumo\b/i.test(folded)) {
    return { raw: rawValue, kind: 'CARTERA', normalized: 'CRÉDITO DE CONSUMO' };
  }
  if (/\bcreditos?\b|\bcartera\b|\bprestamos?\b/i.test(folded)) {
    return { raw: rawValue, kind: 'CARTERA', normalized: 'CRÉDITO / CARTERA' };
  }

  // Other banking products
  if (/\bcdt\b|deposito\s+a\s+termino/.test(folded)) {
    return { raw: rawValue, kind: 'OTRO', normalized: 'CDT' };
  }
  if (/\b(?:cuenta|cta\.?)\s*(?:de\s+)?ahorros?\b/.test(folded)) {
    return { raw: rawValue, kind: 'OTRO', normalized: 'CUENTA DE AHORROS' };
  }
  if (/\b(?:cuenta|cta\.?)\s*(?:de\s+)?corriente\b/.test(folded)) {
    return { raw: rawValue, kind: 'OTRO', normalized: 'CUENTA CORRIENTE' };
  }
  if (/\btarjeta\s+(?:de\s+)?debito\b|\btd\b/.test(folded)) {
    return { raw: rawValue, kind: 'OTRO', normalized: 'TARJETA DÉBITO' };
  }

  return null;
}

const SIN_CONTENIDO_STOPWORDS = new Set([
  'el', 'la', 'los', 'las', 'un', 'una', 'unos', 'unas', 'de', 'del', 'al', 'en', 'con', 'por',
  'para', 'que', 'se', 'le', 'les', 'lo', 'su', 'sus', 'mi', 'mis', 'me', 'nos', 'te', 'es',
  'son', 'fue', 'era', 'esta', 'este', 'estos', 'estas', 'ese', 'esa', 'esos', 'esas', 'como',
  'mas', 'pero', 'sino', 'donde', 'cuando', 'cual', 'quien', 'todo', 'toda', 'todos', 'todas',
  'muy', 'sin', 'sobre', 'entre', 'hasta', 'desde', 'hacia', 'bajo', 'ante', 'tras', 'cada',
  'otro', 'otra', 'otros', 'otras', 'mismo', 'misma', 'asi', 'aqui', 'alli', 'favor', 'porfavor',
  'hola', 'buenos', 'buenas', 'dias', 'tardes', 'noches', 'gracias', 'cordial', 'saludo',
  'atentamente', 'cordialmente', 'senores', 'banco', 'bogota', 'cliente', 'usuario', 'titular',
  'caso', 'casos', 'radicado', 'radicacion', 'expediente', 'numero', 'nro', 'ref', 'referencia',
  'adjunto', 'adjunta', 'adjuntan', 'adjuntamos', 'adjuntando', 'anexo', 'anexa', 'anexan',
  'anexamos', 'remito', 'remite', 'remitimos', 'envio', 'envia', 'enviamos', 'ver', 'revisar',
  'revision', 'archivo', 'archivos', 'documento', 'documentos', 'soporte', 'soportes', 'imagen',
  'imagenes', 'foto', 'fotos', 'correo', 'correos', 'email', 'mail', 'anterior', 'siguiente',
  'presente', 'medio', 'tramite', 'gestion', 'atencion', 'solicitud', 'solicitudes', 'peticion',
  'derecho', 'respectivo', 'respectiva', 'correspondiente', 'comprobante', 'comprobantes',
  'descripcion', 'detalle', 'segun', 'damos', 'respuesta', 'atendiendo', 'conforme', 'solicito',
  'solicitamos', 'agradezco', 'agradecemos', 'quedo', 'atento', 'atenta', 'pdf', 'jpg', 'jpeg',
  'png', 'doc', 'docx', 'xls', 'xlsx', 'msg', 'eml', 'ant', 'exp'
]);

/**
 * Determines whether a description is "Sin contenido" (no actionable text left after
 * stripping CRM/email/attachment references and boilerplate: fewer than 4 meaningful words).
 */
export function isSinContenidoParaClasificar(rawText: string): boolean {
  if (!rawText || !String(rawText).trim()) return true;

  let working = cleanTextForClassification(String(rawText));
  if (!working) return true;

  const beforeNoiseStrip = working;

  // Strip email reply/forward prefixes (RE:, RV:, FW:, FWD:)
  working = working.replace(/\b(?:RE|RV|FW|FWD)\s*:\s*/gi, ' ');

  // Strip standard boilerplate reply openers ("Damos respuesta a su...")
  working = working.replace(
    /\bdamos\s+respuesta\s+a\s+su(?:\s+(?:solicitud|requerimiento|comunicaci[oó]n|radicado|petici[oó]n|correo|caso|reclamaci[oó]n|queja|pqr))?(?:\s+(?:con\s+)?(?:radicado|expediente|no\.?|n[úu]mero)?\s*[a-z0-9\-/.]*)?/gi,
    ' '
  );

  // Strip EXP ANT ..., Radicado ..., Expediente ..., No. SS ..., SAC ...
  working = working.replace(
    /\b(?:exp\.?\s*ant\.?|expediente\s+anterior|radicado(?:\s+anterior)?|no\.?\s*ss|no_ss|sac|pqr)\s*[:#\-]?\s*[a-z0-9\-/.]{2,}/gi,
    ' '
  );

  // Strip "Documentos: archivo.pdf, foto.jpg ..." and standalone attachment filenames
  working = working.replace(
    /\bdocumentos?\s*[:\-]\s*(?:[^\n.;|]*?\.(?:pdf|jpe?g|png|gif|bmp|tiff?|docx?|xlsx?|csv|msg|eml|zip|rar)\b[\s,;]*)+/gi,
    ' '
  );
  working = working.replace(
    /\b[\w\-./]+\.(?:pdf|jpe?g|png|gif|bmp|tiff?|docx?|xlsx?|csv|msg|eml|zip|rar)\b/gi,
    ' '
  );

  // Strip explicit attachment-only phrases
  working = working.replace(
    /\b(?:se\s+)?(?:adjunt[ao]n?|anex[ao]n?|remit[eo]n?|envi[ao]n?)\s+(?:el\s+|la\s+|los\s+|las\s+|un\s+|una\s+)?(?:derecho\s+de\s+petici[oó]n|soporte(?:s)?|documento(?:s)?|archivo(?:s)?|correo|comprobante(?:s)?|anexo(?:s)?|pdf|imagen(?:es)?|carta|oficio|solicitud)\b/gi,
    ' '
  );

  const hadReferenceOrAttachmentNoise =
    working !== beforeNoiseStrip ||
    /\b(?:adjunt|anex|documentos?:|\.pdf|\.jpe?g|\.png|exp\s*ant|damos\s+respuesta|producto\s+asociado|detalle\s+de\s+tu\s+solicitud|\bre:|\brv:)\b/i.test(
      String(rawText)
    );

  // Fold accents and tokenize meaningful words (excluding grammatical "sin embargo" in local eval copy only)
  const folded = working
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\b(?:(?:pero|y)\s+)?sin[\s,;:\-]+embargo(?:\s+que)?\b/gi, ' ')
    .replace(/[^a-z0-9\s]/g, ' ');

  const tokens = folded
    .split(/\s+/)
    .filter(t => t.length >= 2 && /[a-z]/.test(t) && !/^\d+$/.test(t));

  const meaningful = tokens.filter(t => t.length >= 3 && !SIN_CONTENIDO_STOPWORDS.has(t));

  if (meaningful.length === 0) return true;

  // Preserve ultra-concise genuine banking requests without attachment/reference noise
  // (e.g., "Quiero cancelar mi tarjeta", "No puedo ver mi CDT", "Paz y salvo crédito")
  if (!hadReferenceOrAttachmentNoise && meaningful.length >= 2) {
    const hasConcreteBankingAction =
      /\b(?:cancel\w*|bloqu\w*|desbloqu\w*|revers\w*|devol\w*|reaplic\w*|difer\w*|redifer\w*|embarg\w*|desembarg\w*|fraud\w*|suplant\w*|clon\w*|rob[ao]\w*|hurt\w*|extract\w*|estract\w*|certific\w*|paz\s+y\s+salvo|constanci\w*|cupos?|millas?|puntos?|cuotas?|manejo|interes\w*|comision\w*|honorarios?|cobranzas?|seguros?|polizas?|endosos?|frech|gmf|4x1000|pse|gt5|cdts?|transfer\w*|claves?|tokens?|app|sms|notific\w*|asesor\w*|gerent\w*|demor\w*|pagos?|abonos?|compras?|consumos?|saldos?|movimientos?|rechaz\w*|no\s+reconozc\w*|no\s+reconoc\w*|desconoc\w*|puedo\s+ver|visualiz\w*|entreg\w*|reexped\w*|perdi\w*|tasas?|plazos?|condicion\w*|creditos?|carteras?|leasing|libranzas?|obligacion\w*|acuerdos?|refinanci\w*|reestructur\w*|renov\w*|rendimient\w*|pignor\w*|prendas?|retiros?|cajeros?|debitos?|descuentos?|nomina|pagares?|contratos?|fechas?|actualiz\w*|telefonos?|direcciones?|mora)\b/i.test(
        folded
      );
    if (hasConcreteBankingAction) {
      return false;
    }
  }

  return meaningful.length < 4;
}

/**
 * Normalizes text for Priority 9 rules: lowercase, no accents, and tolerates common
 * typos/abbreviations (estractos, solcita, soilcita, trx, tc).
 */
export function normalizeForPriority9(rawText: string): string {
  if (!rawText) return '';
  let s = String(rawText)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  s = s
    .replace(/\bestractos?\b/g, m => (m.endsWith('s') ? 'extractos' : 'extracto'))
    .replace(/\b(?:solcita|soilcita|solicta|solicto|solcito|soilcito)\b/g, 'solicita')
    .replace(/\btrxs?\b/g, 'transaccion')
    .replace(/\bre-?expedir\b/g, 'reexpedir')
    .replace(/\bre-?asignacion\b/g, 'reasignacion')
    .replace(/\s+/g, ' ')
    .trim();

  return s;
}


