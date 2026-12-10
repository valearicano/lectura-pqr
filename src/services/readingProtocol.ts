/**
 * PROTOCOLO DE LECTURA OBLIGATORIA – IRIS
 * Ejecutado en orden estricto antes de clasificar cualquier expediente:
 * 1. Limpieza y filtrado de ruido CRM (ignorar encabezados, perfiles sociales, contacto, UUIDs, firmas //asesor).
 * 2. Lectura de plantillas con casillas SI / NO / Productos (leer únicamente opciones marcadas con X/x; prohibido leer "( )" o "NO (X)").
 * 3. Validación de palabras completas y contexto (sin coincidencias por subcadenas, negaciones en FRAUDES, intención principal vs. migración, inconformidad con respuesta anterior/asesor).
 * 4. Extracción real de evidencia (1-2 frases textuales del núcleo) y normalización única de productos.
 * 5. Calibración de confianza (ALTO / MEDIO / BAJO) y revisión humana ante conflictos, anexos sin fondo u OTRAS.
 */

import { cleanTextForClassification } from './textNormalizer';

export interface PreprocessedCrmText {
  rawText: string;
  cleanedText: string;
  usefulCharCount: number;
  isInsufficientOrLiteralDescription: boolean;
  checkedOptions: string[];
  checkedProduct?: string;
  negatedOptions: string[];
  confirmedRecognitionByCheckbox: boolean;
  hadCrmNoise: boolean;
}

export interface PriorResponseContext {
  isPriorResponseOrAdvisorDissatisfaction: boolean;
  isAdvisorComplaint: boolean;
  isDelayOnly: boolean;
  parentheticalMotifs: string[];
}

export interface ConflictDetectionResult {
  hasConflict: boolean;
  conflictingCategories: string[];
  reason?: string;
}

function foldAccents(text: string): string {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

/**
 * Rule 3a: Whole-word, context-aware vehicle credit detector.
 * NEVER matches substrings like "autorizado", "autorización", "automático", "autopago", or "auto judicial".
 */
export function hasVehicleCreditMention(text: string): boolean {
  const lower = foldAccents(text);
  if (!lower) return false;

  // Exclude legal/judicial "auto" (e.g. "auto judicial", "auto de embargo", "auto admisorio")
  const hasLegalAutoOnly =
    /\bauto\s+(?:judicial|de\s+embargo|de\s+desembargo|admisorio|interlocutorio|de\s+mandamiento|que\s+ordena|de\s+archivo|de\s+sustanciacion)\b/i.test(
      lower
    );

  if (
    /\bvehiculos?\b/i.test(lower) ||
    /\bautomotriz\b/i.test(lower) ||
    /\bautomovil(?:es)?\b/i.test(lower) ||
    (!hasLegalAutoOnly && /\bauto\b/i.test(lower)) ||
    /\b(?:credito|prestamo|financiacion|leasing|cuota|compra|obligacion|prenda)\s+(?:de\s+|del\s+|para\s+)?(?:un\s+|mi\s+|el\s+)?(?:auto|carro|moto|motocicleta)\b/i.test(lower) ||
    /\b(?:auto|carro)\s+(?:financiado|en\s+prenda|leasing)\b/i.test(lower)
  ) {
    return true;
  }

  return false;
}

/**
 * Rule 4b: Normalizes product names strictly to the unique catalog.
 * - Always uses "CRÉDITO / CARTERA", NEVER "CRÉDITOS / CARTERA".
 * - Recognizes common abbreviations like "TC" (TARJETA DE CRÉDITO) and "CTA AHORROS" (CUENTA DE AHORROS).
 */
export function normalizeProductName(rawProduct?: string): string {
  const raw = String(rawProduct || '').trim();
  if (!raw) return 'NO ESPECIFICADO';

  const clean = raw
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (
    !clean ||
    clean === 'NO ESPECIFICADO' ||
    clean === 'NO IDENTIFICADO' ||
    clean === 'DESCONOCIDO' ||
    clean === 'NINGUNO' ||
    clean === 'N/A' ||
    clean === 'NA' ||
    clean === 'NULL' ||
    clean === 'NONE' ||
    clean === 'NO PROVISTO'
  ) {
    return 'NO ESPECIFICADO';
  }

  if (clean === 'VARIOS') {
    return 'VARIOS';
  }

  // CDT
  if (
    clean === 'CDT' ||
    clean === 'CDTS' ||
    clean === 'C.D.T' ||
    clean === 'C.D.T.' ||
    /\bCDT\b/.test(clean) ||
    clean.includes('DEPOSITO A TERMINO') ||
    clean.includes('CERTIFICADO DE DEPOSITO')
  ) {
    return 'CDT';
  }

  // Tarjeta Débito (check before credit card so TD isn't confused with TC)
  if (
    clean === 'TD' ||
    clean === 'T.D' ||
    clean === 'T.D.' ||
    clean === 'TARJETA DEBITO' ||
    clean === 'TARJETA DE DEBITO' ||
    clean === 'T. DEBITO'
  ) {
    return 'TARJETA DÉBITO';
  }

  // Tarjeta de Crédito (TC, TDC, T.C., VISA, MASTERCARD, Signature, Black, Platinum, etc.)
  if (
    clean === 'TC' ||
    clean === 'TDC' ||
    clean === 'T.C' ||
    clean === 'T.C.' ||
    clean === 'T/C' ||
    clean === 'TARJETA CREDITO' ||
    clean === 'TARJETA DE CREDITO' ||
    clean === 'TARJETAS DE CREDITO' ||
    clean === 'TARJETA' ||
    /\bTARJETA(?:S)?\s+(?:DE\s+)?CREDITO\b/.test(clean) ||
    /\b(?:TC|TDC|SIGNATURE|BLACK|PLATINUM|VISA|MASTERCARD|AMEX|AMERICAN EXPRESS|DINERS)\b/.test(clean)
  ) {
    return 'TARJETA DE CRÉDITO';
  }

  // Cuenta de Ahorros (CTA AHORROS, CTA. AHORROS, etc.)
  if (
    clean === 'CTA AHORROS' ||
    clean === 'CTA. AHORROS' ||
    clean === 'CTA DE AHORROS' ||
    clean === 'CTA. DE AHORROS' ||
    clean === 'CTA AHORRO' ||
    clean === 'CTA. AHORRO' ||
    clean === 'CUENTA AHORROS' ||
    clean === 'CUENTA DE AHORRO' ||
    clean === 'CUENTA DE AHORROS' ||
    clean === 'AHORROS' ||
    /\b(?:CTA\.?|CUENTA)\s*(?:DE\s+)?AHORROS?\b/.test(clean)
  ) {
    return 'CUENTA DE AHORROS';
  }

  // Cuenta Corriente (CTA CORRIENTE, CTA. CORRIENTE, etc.)
  if (
    clean === 'CTA CORRIENTE' ||
    clean === 'CTA. CORRIENTE' ||
    clean === 'CTA DE CORRIENTE' ||
    clean === 'CUENTA CORRIENTE' ||
    /\b(?:CTA\.?|CUENTA)\s*(?:DE\s+)?CORRIENTE\b/.test(clean)
  ) {
    return 'CUENTA CORRIENTE';
  }

  // Specific Cartera / Credit sub-products
  if (clean.includes('VIVIENDA') || clean.includes('HIPOTECAR')) {
    return 'CRÉDITO DE VIVIENDA';
  }
  if (clean.includes('LEASING')) {
    return 'LEASING';
  }
  if (clean.includes('LIBRE INVERSION') || clean.includes('LIBRE DESTINO')) {
    return 'CRÉDITO DE LIBRE INVERSIÓN';
  }
  if (clean.includes('ROTATIVO') || clean.includes('CREDISERVICE')) {
    return 'CRÉDITO ROTATIVO';
  }
  if (hasVehicleCreditMention(clean)) {
    return 'CRÉDITO DE VEHÍCULO';
  }
  if (clean.includes('CONSUMO')) {
    return 'CRÉDITO DE CONSUMO';
  }
  if (clean.includes('LIBRANZA')) {
    return 'LIBRANZA';
  }

  // Singular canonical product name: ALWAYS "CRÉDITO / CARTERA" (NEVER "CRÉDITOS / CARTERA")
  if (
    clean === 'CREDITOS / CARTERA' ||
    clean === 'CREDITO / CARTERA' ||
    clean === 'CREDITOS/CARTERA' ||
    clean === 'CREDITO/CARTERA' ||
    clean === 'CARTERA / CREDITOS' ||
    clean === 'CARTERA / CREDITO' ||
    clean === 'CARTERA' ||
    clean === 'CREDITO' ||
    clean === 'CREDITOS' ||
    clean === 'PRESTAMO' ||
    clean === 'PRESTAMOS' ||
    clean === 'OBLIGACION CREDITICIA'
  ) {
    return 'CRÉDITO / CARTERA';
  }

  if (clean.includes('SEGURO') || clean.includes('POLIZA')) {
    return 'SEGURO';
  }

  if (clean.includes('CANAL') && clean.includes('DIGITAL')) {
    return 'CANALES DIGITALES';
  }

  return raw.toUpperCase();
}

/**
 * Infers a normalized product name from a single checked option label, if that label represents a product.
 */
function inferProductFromOptionLabel(label: string): string | undefined {
  const lower = foldAccents(label).trim();
  if (!lower || lower === 'si' || lower === 'no' || lower === 'otro' || lower === 'otros') {
    return undefined;
  }

  if (/\bcdt\b|\bc\.d\.t\b|deposito a termino/.test(lower)) return 'CDT';
  if (/\btarjeta\s+(?:de\s+)?debito\b|\btd\b/.test(lower)) return 'TARJETA DÉBITO';
  if (/\btarjeta(?:\s+de)?\s+credito\b|\btc\b|\btdc\b|\bt\.c\.?\b|\bvisa\b|\bmastercard\b/.test(lower)) {
    return 'TARJETA DE CRÉDITO';
  }
  if (/\b(?:cta\.?|cuenta)\s*(?:de\s+)?ahorros?\b/.test(lower)) return 'CUENTA DE AHORROS';
  if (/\b(?:cta\.?|cuenta)\s*(?:de\s+)?corriente\b/.test(lower)) return 'CUENTA CORRIENTE';
  if (/\bvivienda\b|\bhipotecari/.test(lower)) return 'CRÉDITO DE VIVIENDA';
  if (/\bleasing\b/.test(lower)) return 'LEASING';
  if (/\blibre\s+inversion\b/.test(lower)) return 'CRÉDITO DE LIBRE INVERSIÓN';
  if (/\brotativo\b/.test(lower)) return 'CRÉDITO ROTATIVO';
  if (hasVehicleCreditMention(lower)) return 'CRÉDITO DE VEHÍCULO';
  if (/\bconsumo\b/.test(lower)) return 'CRÉDITO DE CONSUMO';
  if (/\blibranza\b/.test(lower)) return 'LIBRANZA';
  if (/\bcreditos?\b|\bcartera\b|\bprestamos?\b/.test(lower)) return 'CRÉDITO / CARTERA';
  if (/\bseguros?\b|\bpolizas?\b/.test(lower)) return 'SEGURO';

  return undefined;
}

/**
 * Rule 2: Parses checkbox/option templates such as:
 * - "Tarjeta de Crédito ( X) Cta. Ahorros ( ) CDT ( )"
 * - "[X] Tarjeta de Crédito [ ] Cuenta de Ahorros [ ] CDT"
 * - "¿Reconoce la operación? SI (X) NO ( )"
 * - "Fraude: NO (X)"
 * Strips ALL unchecked "( )" options and "NO (X)" negated options so they can NEVER trigger a product or category.
 */
function processTemplateCheckboxes(text: string): {
  text: string;
  checkedOptions: string[];
  checkedProduct?: string;
  negatedOptions: string[];
  confirmedRecognitionByCheckbox: boolean;
  modified: boolean;
} {
  let working = text;
  const checkedOptions: string[] = [];
  const negatedOptions: string[] = [];
  let checkedProduct: string | undefined;
  let confirmedRecognitionByCheckbox = false;
  let modified = false;

  // 2A. Handle explicit SI ( ) / NO (X) or SI (X) / NO ( ) question blocks
  // e.g. "¿Reconoce la transacción? SI (X) NO ( )" or "Reconoce compra: SI ( ) NO (X)"
  const yesNoQuestionRx =
    /([^\n.;!?]{2,90}?[:?]?)\s*\bSI\s*[\(\[]\s*([xX]?)\s*[\)\]]\s*(?:\/|\||-|,)?\s*\bNO\s*[\(\[]\s*([xX]?)\s*[\)\]]/gi;
  working = working.replace(yesNoQuestionRx, (fullMatch, questionRaw, siMark, noMark) => {
    const siChecked = Boolean(siMark && siMark.trim());
    const noChecked = Boolean(noMark && noMark.trim());
    if (!siChecked && !noChecked) {
      // Neither checked -> remove empty template noise
      modified = true;
      return ' ';
    }
    modified = true;
    const questionClean = String(questionRaw || '').replace(/[:?\-\s]+$/g, '').trim();
    const qLower = foldAccents(questionClean);

    const isRecognitionQuestion =
      qLower.includes('reconoce') ||
      qLower.includes('autoriz') ||
      qLower.includes('realizo la transaccion') ||
      qLower.includes('realizo la operacion') ||
      qLower.includes('realizo la compra');

    if (siChecked && !noChecked) {
      checkedOptions.push(`${questionClean}: SI`);
      if (isRecognitionQuestion) {
        confirmedRecognitionByCheckbox = true;
        return ` Titular confirma que SÍ reconoce la operación. `;
      }
      const prod = inferProductFromOptionLabel(questionClean);
      if (prod && !checkedProduct) checkedProduct = prod;
      return ` ${questionClean}. `;
    }

    if (noChecked && !siChecked) {
      negatedOptions.push(questionClean);
      if (isRecognitionQuestion) {
        return ` Cliente no reconoce la operación. `;
      }
      // Marked NO (X) -> FORBIDDEN to assign product or category from this label!
      return ' ';
    }

    return fullMatch;
  });

  // 2B. Handle explicit "Label: NO (X)" or "Label NO (X)" standalone negations
  const explicitNoRx =
    /(?:^|[\n|;,•\-])\s*([A-Za-zÁÉÍÓÚÜÑáéíóúüñ0-9 .\/]{2,55}?)\s*[:\-]?\s*\bNO\s*[\(\[]\s*[xX]\s*[\)\]]/gi;
  working = working.replace(explicitNoRx, (_m, labelRaw) => {
    const label = String(labelRaw || '').trim();
    if (label) {
      negatedOptions.push(label);
    }
    modified = true;
    return ' ';
  });

  // 2C. Handle prefix and suffix checkbox lists per line without colliding:
  // - Prefix style: "[X] Tarjeta de Crédito [ ] Cta. Ahorros [ ] CDT"
  // - Suffix style: "Tarjeta de Crédito ( X) Cta. Ahorros ( ) CDT ( )"
  if (/[\(\[]\s*[xX]?\s*[\)\]]/.test(working)) {
    const lines = working.split('\n');
    const processedLines = lines.map(line => {
      if (!/[\(\[]\s*[xX]?\s*[\)\]]/.test(line)) return line;

      // Preserve any non-template leading prefix before a colon (e.g. "Producto: Tarjeta de Crédito (X) CDT ( )")
      let prefixText = '';
      let target = line;
      const colonIdx = line.indexOf(':');
      if (colonIdx > 0 && colonIdx < 48) {
        const beforeColon = line.slice(0, colonIdx);
        const afterColon = line.slice(colonIdx + 1);
        if (!/[\(\[]\s*[xX]?\s*[\)\]]/.test(beforeColon) && /[\(\[]\s*[xX]?\s*[\)\]]/.test(afterColon)) {
          const beforeFold = foldAccents(beforeColon);
          if (
            beforeFold.includes('producto') ||
            beforeFold.includes('seleccione') ||
            beforeFold.includes('marque') ||
            beforeFold.includes('aplica') ||
            beforeFold.includes('canal')
          ) {
            prefixText = '';
          } else {
            prefixText = `${beforeColon.trim()}: `;
          }
          target = afterColon;
        }
      }

      // Determine style by checking whether the option list starts with a checkbox (prefix) or a label (suffix)
      const isPrefixStyle = /^\s*(?:[-•*]\s*)?[\(\[]\s*[xX]?\s*[\)\]]/.test(target);

      if (isPrefixStyle) {
        const prefixBoxPattern =
          /[\(\[]\s*([xX]?)\s*[\)\]]\s*([A-Za-zÁÉÍÓÚÜÑáéíóúüñ][A-Za-zÁÉÍÓÚÜÑáéíóúüñ0-9 .\/]{1,42}?)(?=\s*(?:[\(\[]\s*[xX]?\s*[\)\]]|[\n|;,]|\s+-\s+|$))/g;
        let lineHadBox = false;
        const rebuilt = target.replace(prefixBoxPattern, (_m, mark, labelRaw) => {
          const isChecked = Boolean(mark && mark.trim());
          const label = String(labelRaw || '').replace(/^[\s\-•:]+|[\s\-•:]+$/g, '').trim();
          lineHadBox = true;
          modified = true;
          if (!label) return ' ';
          const labelFold = foldAccents(label);
          if (isChecked) {
            if (labelFold === 'no') return ' ';
            if (labelFold === 'si') return ' SI ';
            checkedOptions.push(label);
            const prod = inferProductFromOptionLabel(label);
            if (prod && !checkedProduct) checkedProduct = prod;
            return ` ${label}. `;
          }
          negatedOptions.push(label);
          return ' ';
        });
        return lineHadBox ? `${prefixText}${rebuilt}` : line;
      }

      const suffixBoxRx =
        /(?:^|[\s|;,•\-]+)([A-Za-zÁÉÍÓÚÜÑáéíóúüñ][A-Za-zÁÉÍÓÚÜÑáéíóúüñ0-9 .\/]{0,42}?)\s*[\(\[]\s*([xX]?)\s*[\)\]]/g;

      let lineHadBox = false;
      const rebuilt = target.replace(suffixBoxRx, (_full, labelRaw, mark) => {
        const label = String(labelRaw || '').replace(/^[\s\-•:]+|[\s\-•:]+$/g, '').trim();
        const isChecked = Boolean(mark && mark.trim());
        lineHadBox = true;
        modified = true;

        if (!label) return ' ';
        const labelFold = foldAccents(label);
        if (isChecked) {
          if (labelFold === 'no') return ' ';
          if (labelFold === 'si') return ' SI ';
          checkedOptions.push(label);
          const prod = inferProductFromOptionLabel(label);
          if (prod && !checkedProduct) checkedProduct = prod;
          return ` ${label}. `;
        }
        negatedOptions.push(label);
        return ' ';
      });

      return lineHadBox ? `${prefixText}${rebuilt}` : line;
    });

    working = processedLines.join('\n');
  }

  return {
    text: working,
    checkedOptions,
    checkedProduct,
    negatedOptions,
    confirmedRecognitionByCheckbox,
    modified
  };
}

/**
 * Rules 1 & 2 combined: Strips CRM noise/metadata, emails, phones, addresses, UUIDs, advisor signatures,
 * and unchecked/negated checkbox options BEFORE classification.
 */
export function preprocessCrmDescription(rawText: string): PreprocessedCrmText {
  const original = String(rawText || '');
  // Preserve newlines while also applying targeted CRM header / negative security template / separator cleanup
  let working = original.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  let hadCrmNoise = false;

  const markStrip = (rx: RegExp, replacement = ' ') => {
    const next = working.replace(rx, replacement);
    if (next !== working) {
      hadCrmNoise = true;
      working = next;
    }
  };

  // Strip "Detalle de tu solicitud:" label (keep request text after it)
  markStrip(/(?:^|[\n|;\s])Detalle\s+de\s+tu\s+solicitud\s*[:\-]\s*/gi, '\n');

  // Strip bounded negative security-question templates ("Titular informa que SI() NO(X)...", "Si __No_x_...")
  const narrativeBoundary =
    '(?:\\.{2,3}|[.;|]|\\n|(?=\\s+(?:El\\s+cliente|La\\s+cliente|Cliente|El\\s+titular|La\\s+titular|El\\s+usuario|La\\s+usuaria|Solicit[oa]|Manifiest[ao]|Report[oa]|Inform[ao]|Reclam[oa]|Se\\s+comunica|Indica|Presenta)\\b)|$)';
  markStrip(
    new RegExp(
      `(?:^|[\\n|;\\s])Titular\\s+informa\\s+que\\s+[^\\n.;|]{0,80}?\\bSI\\s*[\\(\\[]\\s*[\\)\\]]\\s*(?:\\/|\\||-|,)?\\s*NO\\s*[\\(\\[]\\s*[xX]\\s*[\\)\\]][^\\n.;|]{0,120}?${narrativeBoundary}`,
      'gi'
    ),
    '\n'
  );
  markStrip(
    new RegExp(
      `(?:^|[\\n|;\\s])(?:[^\\n.;|]{0,60}?:\\s*)?\\bS[ií]\\s*_+[\\s\\/_-]*No\\s*_+[xX]_+[^\\n.;|]{0,120}?${narrativeBoundary}`,
      'gi'
    ),
    '\n'
  );
  markStrip(/_{4,}/g, ' ');

  // Reference cleanTextForClassification check to flag any additional CRM noise
  if (cleanTextForClassification(original) !== original.replace(/\s+/g, ' ').trim()) {
    hadCrmNoise = true;
  }

  // Step 1A: Strip labeled CRM metadata segments (both multiline and inline delimited by | or ; or next CRM label)
  const crmStopLookahead =
    '(?=\\n|\\||;|\\b(?:Producto\\s+asociado|Nombre\\s+(?:de\\s+)?perfil\\s+social|Perfil\\s+social|Seguidores|Impacto|Datos\\s+de\\s+contacto|Detalle\\s+de\\s+tu\\s+solicitud|Descripci[oó]n|DESC_DETALLADA|Detalle(?:\\s+del\\s+caso)?|Observaciones|Correo|Email|E-mail|Tel[eé]fono|Celular|Direcci[oó]n)\\b\\s*[:\\-]|$)';

  markStrip(
    new RegExp(
      `(?:^|[\\n|;\\s])Producto\\s+asociado\\s+a\\s+la\\s+radicaci[oó]n\\s*[:\\-]?\\s*[^\\n|;]*?${crmStopLookahead}`,
      'gi'
    ),
    '\n'
  );
  markStrip(
    new RegExp(
      `(?:^|[\\n|;\\s])(?:Nombre\\s+(?:de\\s+)?)?perfil\\s+social\\s*[:\\-]?\\s*[^\\n|;]*?${crmStopLookahead}`,
      'gi'
    ),
    '\n'
  );
  markStrip(
    new RegExp(
      `(?:^|[\\n|;\\s])Seguidores\\s*[:\\-]?\\s*[\\d.,kKmM\\s]{0,20}${crmStopLookahead}`,
      'gi'
    ),
    '\n'
  );
  markStrip(
    new RegExp(
      `(?:^|[\\n|;\\s])Impacto\\s*[:\\-]?\\s*(?:alto|medio|bajo|cr[ií]tico|n\\/a|ninguno|\\d+)?[^\\n|;]{0,30}?${crmStopLookahead}`,
      'gi'
    ),
    '\n'
  );
  markStrip(
    new RegExp(
      `(?:^|[\\n|;\\s])Datos\\s+de\\s+contacto\\s*[:\\-]?\\s*[^\\n|;]*?${crmStopLookahead}`,
      'gi'
    ),
    '\n'
  );

  // Labeled contact lines (Correo:, Email:, Teléfono:, Celular:, Dirección:, Canal de respuesta:, Red social:)
  markStrip(
    /(?:^|[\n|;])\s*(?:correo(?:\s+electr[oó]nico)?|e-?mail|tel[eé]fono|tel\.?|celular|cel\.?|m[oó]vil|direcci[oó]n(?:\s+de\s+correspondencia|\s+f[ií]sica)?|dir\.?|whatsapp|red\s+social|usuario\s+red\s+social|canal\s+de\s+respuesta|ciudad\s+de\s+correspondencia)\s*[:\-]\s*[^\n|;]+/gi,
    '\n'
  );

  // Inline contact segments like "Tel: 3001234567", "Cel. 310 555 1234", "Dir: Calle 10 # 20-30"
  markStrip(/\b(?:tel[eé]fono|tel\.?|celular|cel\.?|correo(?:\s+electr[oó]nico)?|e-?mail|direcci[oó]n|dir\.?)\s*[:\-]\s*(?:[^\n|;,]{1,65})/gi, ' ');

  // Step 1B: Strip UUIDs (full 8-4-4-4-12 and truncated hex-UUIDs like 6927196c-4a1b-...)
  markStrip(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, ' ');
  markStrip(/\b[0-9a-f]{8}-[0-9a-f]{4}(?:-[0-9a-f]{4}){1,3}\b/gi, ' ');

  // Step 1C: Strip advisor signatures (e.g. //aflor19, //jperez01, // asesora12)
  markStrip(/\/\/\s*[a-zA-Z0-9._-]{2,30}\b/g, ' ');

  // Step 1D: Strip email addresses
  markStrip(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, ' ');

  // Step 1E: Strip URLs
  markStrip(/https?:\/\/\S+/gi, ' ');

  // Step 1F: Strip formatted phone numbers (international +57, parenthesized area codes, spaced mobile)
  markStrip(/\+?\s*57[\s.-]*\(?\d{1,3}\)?[\s.-]*\d{3}[\s.-]*\d{4}\b/g, ' ');
  markStrip(/\(\s*60\d\s*\)[\s.-]*\d{3}[\s.-]*\d{4}\b/g, ' ');
  markStrip(/\b3\d{2}[\s.-]\d{3}[\s.-]\d{4}\b/g, ' ');

  // Step 1G: Strip physical street addresses (Colombian address notation)
  markStrip(
    /\b(?:calle|cl\.?|carrera|cra\.?|kr\.?|avenida|av\.?|diagonal|diag\.?|transversal|transv\.?|tv\.?)\s+\d{1,3}[a-z]?(?:\s*(?:bis|sur|norte|este|oeste))?\s*(?:#|no\.?|n[úu]mero|n°)\s*\d{1,3}[a-z]?\s*[-–]\s*\d{1,3}(?:\s*(?:apto|apartamento|of\.?|oficina|torre|int\.?|interior|casa|piso|local|barrio)\s*[a-z0-9-]+)*/gi,
    ' '
  );

  // Step 2: Process checkbox templates (SI / NO / Products)
  const checkboxRes = processTemplateCheckboxes(working);
  working = checkboxRes.text;
  if (checkboxRes.modified) {
    hadCrmNoise = true;
  }

  // Strip bare template label prefixes like "Descripción:" or "DESC_DETALLADA:" (preserving content after them)
  markStrip(
    /(?:^|\n)\s*(?:descripci[oó]n(?:\s+detallada|\s+del\s+caso)?|desc_detallada|detalle\s+del\s+caso|observaciones|comentario\s+del\s+cliente)\s*[:\-]\s*/gi,
    '\n'
  );

  // Clean residual separator punctuation and whitespace
  const cleanedLines = working
    .split('\n')
    .map(l => l.replace(/^[\s|;•\-:]+|[\s|;•\-]+$/g, '').replace(/[ \t]{2,}/g, ' ').trim())
    .filter(l => l.length > 0);

  const cleanedText = cleanedLines.join('\n').replace(/\s+\./g, '.').replace(/\.{2,}/g, '.').trim();
  const foldedCleaned = foldAccents(cleanedText);
  const alphaOnly = foldedCleaned.replace(/[^a-z0-9]/g, '');

  // Calculate useful character count (excluding punctuation-only noise and literal "descripción")
  const normalizedSpaces = cleanedText.replace(/\s+/g, ' ').trim();
  const isLiteralDescripcion =
    alphaOnly === '' ||
    alphaOnly === 'descripcion' ||
    alphaOnly === 'descrip' ||
    alphaOnly === 'sindescripcion' ||
    alphaOnly === 'descripciondetallada';

  const usefulCharCount = isLiteralDescripcion ? 0 : normalizedSpaces.length;
  const isInsufficientOrLiteralDescription = isLiteralDescripcion || usefulCharCount < 20;

  return {
    rawText: original,
    cleanedText: normalizedSpaces,
    usefulCharCount,
    isInsufficientOrLiteralDescription,
    checkedOptions: checkboxRes.checkedOptions,
    checkedProduct: checkboxRes.checkedProduct,
    negatedOptions: checkboxRes.negatedOptions,
    confirmedRecognitionByCheckbox: checkboxRes.confirmedRecognitionByCheckbox,
    hadCrmNoise
  };
}

/**
 * Rule 3b: Respects negations and context in FRAUDES.
 * Returns TRUE when the text must NOT be classified as FRAUDES because:
 * 1) The customer requests unblocking because the holder CONFIRMED recognizing the transaction, OR
 * 2) "desconoce"/"desconozco" refers to a mora status, administrative charge, or previous response
 *    (without an express claim of an unauthorized transaction, debit, purchase, cloning, or impersonation).
 */
export function hasNonFraudDesconoceOrConfirmedUnblock(
  cleanedText: string,
  confirmedByCheckbox = false
): boolean {
  if (confirmedByCheckbox) return true;

  const lower = foldAccents(cleanedText);
  if (!lower) return false;

  // 1. Unblock / confirmed recognition by holder ("SÍ fue reconocida", "titular confirmó que sí realizó")
  const hasConfirmedRecognition =
    /\b(?:operacion|transaccion|compra|movimiento|consumo)\s+(?:si\s+)?(?:fue\s+)?(?:reconocid[oa]|autorizad[oa]|realizad[oa]\s+por\s+el\s+titular)\b/i.test(lower) ||
    /\bsi\s+(?:la\s+|lo\s+|las\s+|los\s+)?(?:reconoce|reconozco|reconocio|fue\s+reconocid[oa]|realice|realizo|autorice|autorizo)\b/i.test(lower) ||
    /\b(?:titular|cliente)\s+(?:confirmo|confirma|indica|manifiesta|ratifica)\s+que\s+(?:si\s+)?(?:la\s+|lo\s+)?(?:reconoce|reconocio|realizo|autorizo|fue\s+(?:el|ella|suya))\b/i.test(lower) ||
    /\bconfirm(?:a|o|ando|e)\s+que\s+(?:la\s+|el\s+)?(?:operacion|transaccion|compra|movimiento)\s+(?:si\s+)?(?:fue\s+)?(?:reconocid[oa]|autorizad[oa]|realizada|legitim[oa]|autentic[oa])\b/i.test(lower) ||
    (/\b(?:desbloqueo|desbloquear|levantar\s+(?:el\s+)?bloqueo|quitar\s+(?:el\s+)?bloqueo|habilitar\s+(?:la\s+|mi\s+)?tarjeta)\b/i.test(lower) &&
      (/\b(?:si\s+fue\s+reconocid[oa]|fue\s+reconocid[oa]|operacion\s+reconocid[oa]|transaccion\s+reconocid[oa]|compra\s+reconocid[oa]|si\s+la\s+realic|si\s+la\s+autoriz|si\s+reconoce|si\s+reconozco|confirma(?:da)?\s+por\s+el\s+titular)\b/i.test(lower) ||
        /\bconfirma\s+transaccion\b/i.test(lower)));

  if (hasConfirmedRecognition) {
    return true;
  }

  // 2. "desconoce"/"desconozco" referring to mora, administrative charge, or prior response
  const hasDesconoceForNonFraudTopic =
    /\bdesconoc(?:e|o|emos)\b[^.;\n]{0,65}\b(?:estado\s+de\s+mora|mora|reporte\s+(?:en|de)\s+mora|dias\s+de\s+mora|cobro\s+administrativo|gasto\s+administrativo|cargo\s+administrativo|comision\s+administrativa|respuesta\s+(?:previa|anterior|entregada|recibida|del\s+banco|dada)|radicado\s+anterior|expediente\s+sac|argumentos?\s+de\s+la\s+respuesta)\b/i.test(lower);

  const hasExplicitUnauthorizedTransaction =
    /\bno\s+(?:reconozco|reconoce|autorice|autorizo|realice|hice|fui\s+yo)\s+(?:esta\s+|esa\s+|la\s+|una\s+|un\s+)?(?:compra|transaccion|operacion|retiro|transferencia|debito|consumo|avance|cargo\s+en\s+comercio|tarjeta|credito|producto)\b/i.test(lower) ||
    /\b(?:compra|transaccion|operacion|retiro|transferencia|debito|consumo)\s+(?:no\s+reconocid[oa]|no\s+autorizad[oa]|fraudulent[oa])\b/i.test(lower) ||
    /\b(?:suplantacion|suplantaron|clonacion|clonada|clonaron|me\s+robaron|me\s+hurtaron|\bhurto\b|\brobo\b)\b/i.test(lower);

  if (hasDesconoceForNonFraudTopic && !hasExplicitUnauthorizedTransaction) {
    return true;
  }

  return false;
}

/**
 * Rule 3c: Distinguishes main intention from historical background ("migración" / "integración").
 * Returns TRUE when migration/integration is mentioned ONLY as historical context while the client's
 * concrete request is documents/extracts/certificates, payments, card delivery/blocking, digital access, or contact update.
 */
export function isMigrationHistoricalBackgroundOnly(cleanedText: string): boolean {
  const lower = foldAccents(cleanedText);
  if (!lower.includes('migrac') && !lower.includes('integrac')) {
    return false;
  }

  // Does the client actually complain about changed credit conditions (rate/term/quota/conditions)?
  const complainsAboutConditionsChange =
    /\b(?:cambiaron|modificaron|aumentaron|subieron|incrementaron|variaron|alteraron)\s+(?:las?\s+|mis?\s+|los?\s+)?(?:condiciones|tasa|tasas|cuota|cuotas|plazo)\b/i.test(lower) ||
    /\b(?:tasa|cuota|plazo|condiciones)\s+(?:cambio|cambiaron|aumento|aumentaron|subio|subieron|no\s+corresponde|es\s+diferente|es\s+distinta|no\s+es\s+la\s+pactada|no\s+es\s+la\s+acordada)\b/i.test(lower) ||
    /\b(?:cambio\s+de\s+condiciones|cambio\s+de\s+tasa|condiciones\s+despues\s+de\s+(?:la\s+)?migracion|inconform(?:e|idad)\s+con\s+(?:las\s+)?condiciones|no\s+respetaron\s+(?:las\s+)?condiciones)\b/i.test(lower);

  if (complainsAboutConditionsChange) {
    return false;
  }

  // Concrete non-condition requests where migration/integration is merely historical context
  const hasConcreteNonConditionRequest =
    /\b(?:extracto|extractos|certificado|certificados|certificacion|paz\s+y\s+salvo|constancia|copia\s+de(?:l)?\s+(?:contrato|pagare|escritura)|estado\s+de\s+cuenta|detalle\s+de\s+(?:movimientos|transacciones))\b/i.test(lower) ||
    /\b(?:aplicacion\s+de(?:l)?\s+pago|pago\s+no\s+aplicado|no\s+se\s+refleja\s+(?:el|mi)\s+pago|no\s+aparece\s+(?:el|mi)\s+pago|realice\s+un\s+pago|pague\s+y\s+no|reaplicar|reaplicacion|abono\s+no\s+aplicado)\b/i.test(lower) ||
    /\b(?:no\s+fue\s+migrada|no\s+migrada|no\s+expedida|no\s+me\s+ha\s+llegado\s+(?:la|mi)\s+tarjeta|desbloquear|desbloqueo|cancelar\s+(?:la|mi)\s+tarjeta|cancelacion\s+de\s+(?:la|mi)\s+tarjeta)\b/i.test(lower) ||
    /\b(?:no\s+puedo\s+ingresar|no\s+me\s+deja\s+ingresar|restablecer\s+clave|token|actualizar\s+(?:mis\s+)?datos)\b/i.test(lower);

  return hasConcreteNonConditionRequest;
}

/**
 * Rule 3d: Detects dissatisfaction with a previous response ("no está de acuerdo", "radicado anterior",
 * "expediente SAC") or complaint against an advisor, and extracts any substantive underlying motif
 * placed inside parentheses.
 */
export function extractPriorResponseOrAdvisorContext(cleanedText: string): PriorResponseContext {
  const lower = foldAccents(cleanedText);

  const isDelayOnly =
    /\b(?:demora|sin\s+respuesta|no\s+me\s+responden|no\s+responden|esperando\s+respuesta|nadie\s+me\s+contesta|no\s+me\s+han\s+contestado|no\s+han\s+respondido|no\s+he\s+recibido\s+respuesta|no\s+me\s+han\s+dado\s+respuesta|tiempo\s+de\s+respuesta|plazo\s+vencido|vencido\s+el\s+plazo|dias\s+esperando)\b/i.test(lower);

  const isAdvisorComplaint =
    /\b(?:queja\s+(?:contra|por|sobre)\s+(?:un\s+|el\s+|la\s+)?(?:asesor|asesora|funcionario|funcionaria|ejecutivo|ejecutiva)|mal\s+trato|mal\s+servicio|mala\s+atencion|pesima\s+atencion|pesimo\s+servicio|groser[oa]?|groseria|mala\s+orientacion|actitud\s+del\s+asesor|trato\s+del\s+asesor)\b/i.test(lower) ||
    (/\b(?:asesor|asesora|funcionario|funcionaria|ejecutivo|ejecutiva)\b/i.test(lower) &&
      /\b(?:queja|inconform|reclamo|desacuerdo|mal|pesim|groser|irrespet|desinform|atencion|trato|orientacion|colgo|colgaron)\b/i.test(lower));

  const hasPriorResponseCue =
    /\b(?:respuesta|radicado|expediente\s+sac|sac\b|solucion|decision|gestion|atencion|contestacion|oficio|lo\s+que\s+(?:me\s+|le\s+)?dijeron|lo\s+indicado|lo\s+informado|lo\s+resuelto|caso\s+anterior|pqr\s+anterior|reclamo\s+anterior|tramite\s+anterior|por\s+telefono|en\s+llamada)\b/i.test(
      lower
    );

  const isPriorResponseDissatisfaction =
    /\b(?:inconformidad\s+con\s+(?:la\s+)?respuesta|inconforme\s+con\s+(?:la\s+)?respuesta|desacuerdo\s+con\s+(?:la\s+)?respuesta|desacuerdo\s+con\s+(?:la\s+)?solucion|no\s+esta\s+de\s+acuerdo\s+con\s+(?:la\s+)?respuesta|objecion\s+a\s+(?:la\s+)?respuesta|reconsideracion\s+de\s+(?:la\s+)?respuesta|radicado\s+anterior|expediente\s+sac|respuesta\s+anterior|respuesta\s+previa|caso\s+anterior|pqr\s+anterior)\b/i.test(
      lower
    ) ||
    (hasPriorResponseCue &&
      /\b(?:no\s+esta\s+de\s+acuerdo|no\s+estoy\s+de\s+acuerdo|no\s+se\s+encuentra\s+de\s+acuerdo|no\s+esta\s+conforme|no\s+estoy\s+conforme|inconforme|inconformidad|desacuerdo)\b/i.test(
        lower
      ));

  const parentheticalMotifs: string[] = [];
  const parenRx = /\(([^()]{3,160})\)/g;
  let m: RegExpExecArray | null;
  while ((m = parenRx.exec(cleanedText)) !== null) {
    const inner = m[1].trim();
    const innerFold = foldAccents(inner);
    // Skip empty/checkbox parens, pure IDs/radicado numbers, or pure dates/amounts
    if (
      !inner ||
      /^[xX\s]+$/.test(inner) ||
      /^(?:sac|exp|rad|pqr|no\.?|#)?[\s\-:#]*\d[\d\-\/.]*$/i.test(inner) ||
      innerFold.length < 4
    ) {
      continue;
    }
    parentheticalMotifs.push(inner);
  }

  return {
    isPriorResponseOrAdvisorDissatisfaction: isAdvisorComplaint || isPriorResponseDissatisfaction,
    isAdvisorComplaint,
    isDelayOnly,
    parentheticalMotifs
  };
}

/**
 * Rule 4a: Extracts 1 or 2 verbatim core sentences from the cleaned client request
 * (where the client states what happened and what they request).
 * NEVER copies the raw first 100 characters containing CRM template headers.
 */
export function extractCoreEvidence(rawText: string, preCleaned?: string): string {
  const prep = preCleaned !== undefined ? { cleanedText: preCleaned, hadCrmNoise: preCleaned !== rawText } : preprocessCrmDescription(rawText);
  const source = (prep.cleanedText || '').replace(/\s+/g, ' ').trim();
  if (!source) {
    return String(rawText || '').trim().slice(0, 160);
  }

  // Protect decimal/thousands dots and common abbreviations before splitting sentences
  const protectedText = source
    .replace(/\b(Sr|Sra|Dr|Dra|No|Nro|Cta|Tel|Cel|Dir|Ref|Art|Inc|Pág|Pag|S\.A|Ltda)\./gi, '$1__DOT__')
    .replace(/(\d)\.(\d{3})\b/g, '$1__DOT__$2')
    .replace(/(\d)\.(\d{1,2})\b/g, '$1__DOT__$2');

  const rawSentences = protectedText
    .split(/(?<=[.!?])\s+|\s*;\s+|\n+/)
    .map(s => s.replace(/__DOT__/g, '.').trim())
    .filter(s => s.length >= 6);

  if (rawSentences.length <= 1) {
    return source.length <= 280 ? source : `${source.slice(0, 277).replace(/\s+\S*$/, '')}...`;
  }

  const greetingRx = /^(?:buenos?\s+dias?|buenas?\s+tardes?|buenas?\s+noches?|cordial\s+saludo|respetados?\s+senores?|estimados?\s+senores?|hola|senores?\s+banco)[,!.\s]*$/i;
  const closingRx = /^(?:quedo\s+atent[oa]|muchas?\s+gracias|gracias\s+por\s+su\s+atencion|atentamente|cordialmente|saludos)[,!.\s]*$/i;
  const actionRx = /\b(?:solicito|solicita|pido|pide|requiero|requiere|reclamo|reclama|exijo|necesito|necesita|quiero|quiere|manifiesta|manifiesto|reporto|reporta|indica|informa|agradezco|por\s+favor|favor\s+(?:de\s+)?(?:revisar|devolver|reversar|aplicar|enviar|expedir|cancelar|desbloquear|activar|ajustar|aclarar))\b/i;
  const coreBankingEventRx = /\b(?:pago|pague|abono|cobro|cobraron|compra|transferencia|bloqueo|desbloqueo|cuota|tasa|interes(?:es)?|extracto|certificado|paz\s+y\s+salvo|cancelacion|cancelar|devolucion|reversion|reversar|reintegro|reaplic|no\s+reconoce|no\s+reconozco|fraude|robo|hurto|suplant|mora|cdt|pse|gmf|4x1000|embargo|desembargo|seguro|poliza|asesor|respuesta\s+anterior|radicado|expediente\s+sac|no\s+est[ao]y?\s+de\s+acuerdo|falla|error|app|portal|cupo|millas|diferir|redifer|acuerdo\s+de\s+pago|refinanci|saldo|movimiento|honorarios|cobranza|endoso|frech)\b/i;
  const productOrAmountRx = /\b(?:tarjeta|tc|credito|cartera|cuenta|cta|ahorros|corriente|cdt|leasing|libranza|vivienda|hipotecario|vehiculo|consumo)\b|\$\s?\d/i;

  const scored = rawSentences.map((sentence, idx) => {
    const f = foldAccents(sentence);
    const fForEvent = f.replace(/\b(?:(?:pero|y)\s+)?sin[\s,;:\-]+embargo(?:\s+que)?\b/gi, ' ');
    let score = 0;
    if (greetingRx.test(f) || closingRx.test(f)) score -= 6;
    if (actionRx.test(f)) score += 3;
    if (coreBankingEventRx.test(fForEvent)) score += 4;
    if (productOrAmountRx.test(f)) score += 1;
    if (sentence.length >= 25 && sentence.length <= 220) score += 1;
    if (sentence.length < 15) score -= 2;
    return { sentence, idx, score };
  });

  // Sort by score descending, pick top 1-2 sentences, then restore chronological order
  const ranked = [...scored].sort((a, b) => b.score - a.score || a.idx - b.idx);
  const picked: typeof scored = [];

  if (ranked.length > 0) {
    picked.push(ranked[0]);
    if (ranked.length > 1 && ranked[1].score >= 3) {
      const combinedLen = ranked[0].sentence.length + ranked[1].sentence.length + 1;
      if (combinedLen <= 320) {
        picked.push(ranked[1]);
      }
    }
  }

  picked.sort((a, b) => a.idx - b.idx);
  const result = picked.map(p => p.sentence).join(' ').trim();
  if (!result) {
    return source.length <= 280 ? source : `${source.slice(0, 277).replace(/\s+\S*$/, '')}...`;
  }
  return result.length <= 320 ? result : `${result.slice(0, 317).replace(/\s+\S*$/, '')}...`;
}

/**
 * Rule 5: Detects genuine multi-category conflicts (e.g., FRAUDE + ACUERDO DE PAGO)
 * so that confidence is calibrated to BAJO and REQUIERE REVISIÓN = SI.
 */
export function detectConflictingCategories(
  cleanedText: string,
  chosenCategory: string,
  chosenSubcategory: string,
  confirmedRecognitionByCheckbox = false
): ConflictDetectionResult {
  const lower = foldAccents(cleanedText);
  if (!lower || lower.length < 20) {
    return { hasConflict: false, conflictingCategories: [] };
  }

  const nonFraudContext = hasNonFraudDesconoceOrConfirmedUnblock(cleanedText, confirmedRecognitionByCheckbox);

  const hasStrongFraud =
    !nonFraudContext &&
    (/\b(?:fraude|fraudulent[oa]|suplantacion|suplantaron|clonacion|clonada|clonaron|me\s+robaron|me\s+hurtaron)\b/i.test(lower) ||
      /\b(?:no\s+reconozco|no\s+reconoce|no\s+autorice|no\s+autorizo|yo\s+no\s+hice)\s+(?:una\s+|la\s+|esta\s+|esa\s+|un\s+)?(?:compra|transaccion|operacion|retiro|transferencia|debito|credito|tarjeta|producto)\b/i.test(lower) ||
      /\b(?:operacion|compra|transaccion)\s+no\s+reconocid[oa]\b/i.test(lower));

  const hasStrongAcuerdoPago =
    /\b(?:acuerdo\s+de\s+pago|refinanciacion|refinanciar|reestructuracion|reestructurar|alivio\s+financiero|negociacion\s+de\s+deuda|plan\s+de\s+pago\s+para\s+ponerse\s+al\s+dia)\b/i.test(lower);

  const hasStrongCancelacionVoluntaria =
    /\b(?:solicito\s+(?:la\s+)?cancelacion|deseo\s+cancelar|quiero\s+cancelar|cancelar\s+(?:mi|la)\s+(?:tarjeta|cuenta|producto))\b/i.test(lower);

  const hasStrongCupoOActivacion =
    /\b(?:aumento\s+de\s+cupo|aumentar\s+(?:el\s+)?cupo|activar\s+(?:mi|la)\s+(?:tarjeta|cuenta)|activacion\s+de\s+(?:tarjeta|producto))\b/i.test(lower);

  const hasStrongEmbargo =
    /\b(?:embargo\s+judicial|medida\s+cautelar|cuenta\s+embargada|orden\s+judicial\s+de\s+embargo|desembargo|levantamiento\s+de\s+embargo)\b/i.test(lower);

  const hasStrongDiferidos =
    /\b(?:rediferir|diferir\s+(?:a\s+\d+\s+cuotas|mi\s+compra|la\s+compra|el\s+saldo)|pasar\s+a\s+\d+\s+cuotas)\b/i.test(lower);

  const hasStrongReversionPago =
    /\b(?:reversar\s+(?:el|un|mi)\s+pago|devolucion\s+de(?:l)?\s+pago\s+aplicado|anular\s+(?:el|mi)\s+pago)\b/i.test(lower);

  // Pair 1: FRAUDES + ACUERDO DE PAGO / REFINANCIACIÓN (explicit example in protocol)
  if (hasStrongFraud && hasStrongAcuerdoPago) {
    return {
      hasConflict: true,
      conflictingCategories: ['FRAUDES', 'CRÉDITOS / CARTERA (REFINANCIACIÓN Y ACUERDOS)'],
      reason: 'Conflicto entre categorías detectadas: el cliente reporta fraude/operación no reconocida y al mismo tiempo solicita acuerdo de pago o refinanciación.'
    };
  }

  // Pair 2: FRAUDES + DIFERIDOS / FINANCIACIÓN
  if (hasStrongFraud && hasStrongDiferidos) {
    return {
      hasConflict: true,
      conflictingCategories: ['FRAUDES', 'TARJETAS (DIFERIDOS Y FINANCIACIÓN)'],
      reason: 'Conflicto entre categorías detectadas: el cliente reporta fraude/operación no reconocida y simultáneamente solicita diferir o financiar compras.'
    };
  }

  // Pair 3: FRAUDES + EMBARGOS
  if (hasStrongFraud && hasStrongEmbargo) {
    return {
      hasConflict: true,
      conflictingCategories: ['FRAUDES', 'EMBARGOS'],
      reason: 'Conflicto entre categorías detectadas: concurren señales de fraude y de embargo judicial en el mismo expediente.'
    };
  }

  // Pair 4: CANCELACIÓN DE PRODUCTO + AUMENTO DE CUPO / ACTIVACIÓN / ACUERDO DE PAGO
  if (hasStrongCancelacionVoluntaria && hasStrongCupoOActivacion) {
    return {
      hasConflict: true,
      conflictingCategories: ['PRODUCTOS (CANCELACIÓN)', 'TARJETAS / PRODUCTOS (CUPO O ACTIVACIÓN)'],
      reason: 'Conflicto entre solicitudes contradictorias: el cliente pide cancelar el producto y al mismo tiempo activarlo o aumentar su cupo.'
    };
  }

  // Pair 5: REVERSIÓN DE PAGO + ACUERDO DE PAGO
  if (hasStrongReversionPago && hasStrongAcuerdoPago) {
    return {
      hasConflict: true,
      conflictingCategories: ['REVERSIÓN DE PAGO', 'REFINANCIACIÓN Y ACUERDOS'],
      reason: 'Conflicto entre categorías detectadas: concurren solicitud de reversión de pago y acuerdo de pago/refinanciación.'
    };
  }

  // Suppress unused params warnings while keeping signature extensible
  void chosenCategory;
  void chosenSubcategory;

  return { hasConflict: false, conflictingCategories: [] };
}
