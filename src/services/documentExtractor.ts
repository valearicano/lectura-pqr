import {
  ContextualAmount,
  ContextualDate,
  ContextualReference,
  DocumentEvidenceRef,
  DocumentPageContent,
  DocumentProcessingStatus,
  ExpedienteSource,
  ExtractedDocumentFields,
  ExtractionQuality
} from './documentTypes';
import { buildStructuredDescription } from './structuredDescriptionBuilder';

export interface ExtractionEvaluation {
  fields: ExtractedDocumentFields;
  structuredDescription: string;
  evidences: DocumentEvidenceRef[];
  alerts: string[];
  extractionQuality: ExtractionQuality;
  status: DocumentProcessingStatus;
  needsGeminiBackup: boolean;
  geminiBackupReason?: string;
}

type SectionKey =
  | 'HECHOS'
  | 'ANTECEDENTES'
  | 'DESCRIPCION_HECHOS'
  | 'SOLICITO'
  | 'SOLICITUD'
  | 'PETICIONES'
  | 'PRETENSIONES'
  | 'FUNDAMENTOS'
  | 'CONSIDERACIONES'
  | 'DATOS_PRODUCTO'
  | 'ANEXOS'
  | 'CUERPO';

interface ParsedSection {
  key: SectionKey;
  title: string;
  content: string;
  startPage: number;
  endPage: number;
  isAnnex: boolean;
}

const SECTION_HEADING_PATTERNS: Array<{ key: SectionKey; label: string; regex: RegExp; isAnnex?: boolean }> = [
  {
    key: 'DESCRIPCION_HECHOS',
    label: 'DESCRIPCIÓN DE LOS HECHOS',
    regex: /^(?:[IVX\d]+[.)\-]\s*)?(?:DESCRIPCI[OÓ]N\s+DE\s+LOS\s+HECHOS|RELATO\s+DE\s+LOS\s+HECHOS|EXPOSICI[OÓ]N\s+DE\s+HECHOS)\s*[:.\-–]?\s*(.*)$/i
  },
  {
    key: 'HECHOS',
    label: 'HECHOS',
    regex: /^(?:[IVX\d]+[.)\-]\s*)?(?:HECHOS|HECHOS\s+RELEVANTES|SITUACI[OÓ]N\s+F[AÁ]CTICA)\s*[:.\-–]?\s*(.*)$/i
  },
  {
    key: 'ANTECEDENTES',
    label: 'ANTECEDENTES',
    regex: /^(?:[IVX\d]+[.)\-]\s*)?(?:ANTECEDENTES|CONTEXTO)\s*[:.\-–]?\s*(.*)$/i
  },
  {
    key: 'DATOS_PRODUCTO',
    label: 'DATOS DEL PRODUCTO',
    regex: /^(?:[IVX\d]+[.)\-]\s*)?(?:DATOS\s+DEL\s+PRODUCTO|INFORMACI[OÓ]N\s+DEL\s+PRODUCTO|PRODUCTO\s+FINANCIERO|IDENTIFICACI[OÓ]N\s+DEL\s+PRODUCTO)\s*[:.\-–]?\s*(.*)$/i
  },
  {
    key: 'PRETENSIONES',
    label: 'PRETENSIONES',
    regex: /^(?:[IVX\d]+[.)\-]\s*)?(?:PRETENSIONES|PRETENSI[OÓ]N)\s*[:.\-–]?\s*(.*)$/i
  },
  {
    key: 'PETICIONES',
    label: 'PETICIONES',
    regex: /^(?:[IVX\d]+[.)\-]\s*)?(?:PETICIONES|PETICI[OÓ]N|REQUERIMIENTO|REQUERIMIENTOS)\s*[:.\-–]?\s*(.*)$/i
  },
  {
    key: 'SOLICITO',
    label: 'SOLICITO',
    regex: /^(?:[IVX\d]+[.)\-]\s*)?(?:SOLICITO|SOLICITAMOS)\s*[:.\-–]\s*(.*)$/i
  },
  {
    key: 'SOLICITUD',
    label: 'SOLICITUD',
    regex: /^(?:[IVX\d]+[.)\-]\s*)?(?:SOLICITUD|SOLICITUDES|OBJETO\s+DE\s+LA\s+SOLICITUD|LO\s+QUE\s+SOLICITO)\s*[:.\-–]?\s*(.*)$/i
  },
  {
    key: 'FUNDAMENTOS',
    label: 'FUNDAMENTOS',
    regex: /^(?:[IVX\d]+[.)\-]\s*)?(?:FUNDAMENTOS(?:\s+DE\s+DERECHO)?|MARCO\s+LEGAL|NORMATIVIDAD)\s*[:.\-–]?\s*(.*)$/i
  },
  {
    key: 'CONSIDERACIONES',
    label: 'CONSIDERACIONES',
    regex: /^(?:[IVX\d]+[.)\-]\s*)?(?:CONSIDERACIONES|ARGUMENTOS|RAZONES)\s*[:.\-–]?\s*(.*)$/i
  },
  {
    key: 'ANEXOS',
    label: 'ANEXOS',
    regex: /^(?:[IVX\d]+[.)\-]\s*)?(?:ANEXOS|PRUEBAS\s+Y\s+ANEXOS|DOCUMENTOS\s+ADJUNTOS|SOPORTES\s+ADJUNTOS|ADJUNTOS)\s*[:.\-–]?\s*(.*)$/i,
    isAnnex: true
  }
];

function cleanSpaces(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

function getContextWindow(text: string, matchIndex: number, matchLength: number, radius = 55): string {
  const start = Math.max(0, matchIndex - radius);
  const end = Math.min(text.length, matchIndex + matchLength + radius);
  return text
    .slice(start, end)
    .replace(/\s+/g, ' ')
    .trim();
}

function detectDocumentType(fullText: string): { tipo: string; evidence?: { page: number; excerpt: string } } {
  const candidates: Array<{ label: string; regex: RegExp }> = [
    {
      label: 'Comunicación Defensor del Consumidor Financiero',
      regex: /\bdefensor[íi]a?\s+del\s+consumidor\s+financiero\b|\bdefensor\s+del\s+consumidor\b/i
    },
    {
      label: 'Remisión de entidad de control',
      regex: /\bsuperintendencia\s+financiera\b|\bsuperintendencia\s+de\s+industria\s+y\s+comercio\b|\bprocuradur[íi]a\b|\bcontralor[íi]a\b|\bfiscal[íi]a\s+general\b|\bentidad\s+de\s+control\b/i
    },
    {
      label: 'Derecho de petición',
      regex: /\bderecho\s+de\s+petici[oó]n\b|\bart[íi]culo\s+23\s+de\s+la\s+constituci[oó]n\b|\bley\s+1755\s+de\s+2015\b/i
    },
    {
      label: 'Recurso',
      regex: /\brecurso\s+de\s+(?:reposici[oó]n|apelaci[oó]n|queja|reconsideraci[oó]n)\b/i
    },
    {
      label: 'Queja',
      regex: /\b(?:asunto|referencia|ref\.?|tipo)\s*[:\-]\s*[^\n]{0,40}\bqueja\b|\bpresento\s+(?:formal\s+)?queja\b|\binterpongo\s+queja\b/i
    },
    {
      label: 'Reclamo',
      regex: /\b(?:asunto|referencia|ref\.?|tipo)\s*[:\-]\s*[^\n]{0,40}\breclam(?:o|aci[oó]n)\b|\bpresento\s+(?:formal\s+)?reclam(?:o|aci[oó]n)\b|\bformulo\s+reclamo\b/i
    },
    {
      label: 'Solicitud',
      regex: /\b(?:asunto|referencia|ref\.?|tipo)\s*[:\-]\s*[^\n]{0,40}\bsolicitud\b|\bmediante\s+la\s+presente\s+solicito\b/i
    },
    {
      label: 'Comunicación de cliente',
      regex: /\b(?:respetados\s+se[ñn]ores|cordial\s+saludo|estimados\s+se[ñn]ores|se[ñn]ores\s+banco)\b/i
    }
  ];

  for (const cand of candidates) {
    const match = fullText.match(cand.regex);
    if (match && match.index !== undefined) {
      return {
        tipo: cand.label,
        evidence: {
          page: 1,
          excerpt: getContextWindow(fullText, match.index, match[0].length, 40)
        }
      };
    }
  }

  if (/\bpqrs?f?\b|\bexpediente\b|\bradicado\b|\bbanco\b|\bproducto\s+financiero\b/i.test(fullText)) {
    return { tipo: 'Trámite PQRS' };
  }

  return { tipo: 'No identificado' };
}

function extractExpedienteNumber(
  pages: DocumentPageContent[],
  fileName: string
): { value: string; source: ExpedienteSource; evidence?: DocumentEvidenceRef } {
  const contentPatterns: RegExp[] = [
    /\b(?:n[uú]mero\s+de\s+expediente|expediente(?:\s+no\.?|\s+n[uú]mero|\s+#)?|no[_\s-]?ss|radicado(?:\s+no\.?|\s+#)?|caso\s+(?:no\.?|n[uú]mero|#)?|pqr[sf]?\s*(?:no\.?|#)?)\s*[:#\-]?\s*([A-Z0-9][A-Z0-9\-_/.]{3,28})\b/i,
    /\b((?:EXP|PQR|PQRS|SS|RAD|CASO|SOL|REQ)[-_]\d{3,14}(?:[-_]\d{1,14})*)\b/i
  ];

  const ignoredValues = new Set(['NUMERO', 'EXPEDIENTE', 'RADICADO', 'CASO', 'BANCO', 'FECHA', 'CLIENTE', 'CEDULA']);

  for (const page of pages) {
    for (const pattern of contentPatterns) {
      const match = page.text.match(pattern);
      if (match && match[1]) {
        const candidate = match[1].replace(/[.,;:\)]+$/, '').trim();
        if (
          candidate.length >= 4 &&
          /\d/.test(candidate) &&
          !ignoredValues.has(candidate.toUpperCase())
        ) {
          return {
            value: candidate,
            source: 'DOCUMENTO',
            evidence: {
              field: 'Número de expediente',
              page: page.pageNumber,
              excerpt: getContextWindow(page.text, match.index || 0, match[0].length, 35)
            }
          };
        }
      }
    }
  }

  // Fallback: extract from filename (explicitly marked as NOMBRE_ARCHIVO)
  const baseName = fileName.replace(/\.[^.]+$/, '');
  const filePatterns: RegExp[] = [
    /(?:^|[^A-Za-z0-9])((?:EXP|PQR|PQRS|SS|RAD|CASO|SOL|REQ)[-_]?\d{3,14}(?:[-_]\d{1,14})*)(?=$|[^A-Za-z0-9]|_)/i,
    /(?:^|[^0-9])(\d{6,14})(?=$|[^0-9])/
  ];
  for (const fp of filePatterns) {
    const match = baseName.match(fp);
    if (match && match[1]) {
      return {
        value: match[1].trim(),
        source: 'NOMBRE_ARCHIVO'
      };
    }
  }

  return { value: '', source: 'NO_IDENTIFICADO' };
}

/**
 * Extracts banking product ONLY when expressly mentioned with product-level specificity.
 * Never infers a product from generic standalone words ("cuenta", "crédito", "tarjeta").
 */
function extractExpressProduct(
  pages: DocumentPageContent[],
  sections: ParsedSection[]
): { producto: string; evidence?: DocumentEvidenceRef } {
  const nonAnnexTextByPage = pages.map(p => ({
    page: p.pageNumber,
    text: stripAnnexFromPageText(p.text)
  }));

  // Prioritize DATOS DEL PRODUCTO section if present
  const productSection = sections.find(s => s.key === 'DATOS_PRODUCTO');
  const searchTargets: Array<{ text: string; page: number; section?: string }> = [];
  if (productSection && productSection.content.trim()) {
    searchTargets.push({
      text: productSection.content,
      page: productSection.startPage,
      section: productSection.title
    });
  }
  for (const p of nonAnnexTextByPage) {
    searchTargets.push({ text: p.text, page: p.page });
  }

  const expressProducts: Array<{ label: string; regex: RegExp }> = [
    {
      label: 'Tarjeta de crédito',
      regex: /\btarjeta(?:s)?\s+de\s+cr[eé]dito\b|\btarjeta\s+(?:visa|mastercard|american\s+express|amex|diners)\b|\b(?:visa|mastercard|amex|diners)\s+(?:cl[aá]sica|oro|gold|platinum|black|signature|infinite|terminada)\b/i
    },
    {
      label: 'Tarjeta débito',
      regex: /\btarjeta(?:s)?\s+d[eé]bito\b/i
    },
    {
      label: 'Crédito de vivienda / Hipotecario',
      regex: /\bcr[eé]dito\s+(?:de\s+vivienda|hipotecario)\b|\bpr[eé]stamo\s+hipotecario\b|\bhipoteca\s+de\s+vivienda\b/i
    },
    {
      label: 'Leasing habitacional / financiero',
      regex: /\bleasing\s+(?:habitacional|financiero|vehicular|de\s+veh[ií]culo|inmobiliario)\b|\bcontrato\s+de\s+leasing\b/i
    },
    {
      label: 'Crédito de libranza',
      regex: /\bcr[eé]dito\s+de\s+libranza\b|\bobligaci[oó]n\s+de\s+libranza\b|\blibranza\s+(?:n[uú]mero|no\.?|#|bancaria|de\s+n[oó]mina)\b|\bdescuento\s+por\s+libranza\b|\bcr[eé]dito\s+por\s+libranza\b/i
    },
    {
      label: 'Crédito de vehículo',
      regex: /\bcr[eé]dito\s+de\s+veh[ií]culo\b|\bcr[eé]dito\s+vehicular\b|\bpr[eé]stamo\s+de\s+veh[ií]culo\b/i
    },
    {
      label: 'Crédito de libre inversión',
      regex: /\bcr[eé]dito\s+de\s+libre\s+inversi[oó]n\b|\bpr[eé]stamo\s+de\s+libre\s+inversi[oó]n\b/i
    },
    {
      label: 'Crédito rotativo',
      regex: /\bcr[eé]dito\s+rotativo\b|\bcupo\s+rotativo\b|\bcredicheque\b/i
    },
    {
      label: 'Crédito de consumo',
      regex: /\bcr[eé]dito\s+de\s+consumo\b|\bpr[eé]stamo\s+de\s+consumo\b|\bcr[eé]dito\s+personal\b/i
    },
    {
      label: 'CDT (Certificado de Depósito a Término)',
      regex: /\bcdt\b|\bcertificado\s+de\s+dep[oó]sito\s+a\s+t[eé]rmino\b/i
    },
    {
      label: 'Cuenta de ahorros',
      regex: /\bcuenta\s+de\s+ahorros?\b|\bcuenta\s+ahorros?\b/i
    },
    {
      label: 'Cuenta corriente',
      regex: /\bcuenta\s+corriente\b/i
    },
    {
      label: 'Cuenta de nómina',
      regex: /\bcuenta\s+de\s+n[oó]mina\b|\bcuenta\s+n[oó]mina\b/i
    },
    {
      label: 'Seguro bancario / Póliza',
      regex: /\bseguro\s+(?:de\s+vida|de\s+desempleo|de\s+fraude|de\s+protecci[oó]n|de\s+hogar|de\s+deudores|obligatorio|exequial|accidentes)\b|\bp[oó]liza\s+(?:de\s+seguro|n[uú]mero|no\.?)\b/i
    },
    {
      label: 'Banca digital / App móvil',
      regex: /\b(?:banca\s+m[oó]vil|banca\s+virtual|portal\s+transaccional|aplicaci[oó]n\s+m[oó]vil\s+del\s+banco|app\s+del\s+banco)\b/i
    }
  ];

  // Collect all expressly mentioned products (to support multi-product documents)
  const detected: Array<{ label: string; evidence: DocumentEvidenceRef }> = [];
  const seenLabels = new Set<string>();

  for (const target of searchTargets) {
    for (const prod of expressProducts) {
      if (seenLabels.has(prod.label)) continue;
      const match = target.text.match(prod.regex);
      if (match && match.index !== undefined) {
        seenLabels.add(prod.label);
        detected.push({
          label: prod.label,
          evidence: {
            field: 'Producto',
            page: target.page,
            section: target.section,
            excerpt: getContextWindow(target.text, match.index, match[0].length, 40)
          }
        });
      }
    }
  }

  if (detected.length === 0) {
    return { producto: 'No especificado expresamente' };
  }

  // If destination credit product + source account both appear, put destination product first
  const isCreditProduct = (lbl: string) => /cr[eé]dito|leasing|libranza|tarjeta\s+de\s+cr[eé]dito|cdt/i.test(lbl);
  detected.sort((a, b) => Number(isCreditProduct(b.label)) - Number(isCreditProduct(a.label)));

  return {
    producto: detected.slice(0, 2).map(d => d.label).join(' / '),
    evidence: detected[0].evidence
  };
}

function stripAnnexFromPageText(text: string): string {
  const lines = text.split('\n');
  const kept: string[] = [];
  let inAnnex = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^(?:[IVX\d]+[.)\-]\s*)?(?:ANEXOS|PRUEBAS\s+Y\s+ANEXOS|DOCUMENTOS\s+ADJUNTOS|SOPORTES\s+ADJUNTOS|ADJUNTOS)\s*[:.\-–]?/i.test(trimmed)) {
      inAnnex = true;
      continue;
    }
    if (!inAnnex) {
      kept.push(line);
    }
  }
  return kept.join('\n');
}

function parseDocumentSections(pages: DocumentPageContent[]): ParsedSection[] {
  const sections: ParsedSection[] = [];
  let current: ParsedSection | null = null;
  let inAnnexBlock = false;

  const pushCurrent = () => {
    if (current && current.content.trim()) {
      current.content = cleanSpaces(current.content);
      sections.push(current);
    }
  };

  for (const page of pages) {
    const lines = page.text.replace(/\r\n/g, '\n').split('\n');
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) {
        if (current) current.content += '\n';
        continue;
      }

      let matchedHeading: { key: SectionKey; label: string; rest: string; isAnnex: boolean } | null = null;
      // Only test heading patterns on reasonably short lines or lines with explicit colon separator
      if (line.length <= 160) {
        for (const pat of SECTION_HEADING_PATTERNS) {
          const m = line.match(pat.regex);
          if (m) {
            // Avoid matching normal prose starting with "Solicito..." unless it has explicit "SOLICITO:" or standalone heading
            if (pat.key === 'SOLICITO' && !/^(?:[IVX\d]+[.)\-]\s*)?SOLICITO\s*[:.\-–]/i.test(line)) {
              continue;
            }
            matchedHeading = {
              key: pat.key,
              label: pat.label,
              rest: (m[1] || '').trim(),
              isAnnex: Boolean(pat.isAnnex)
            };
            break;
          }
        }
      }

      if (matchedHeading) {
        pushCurrent();
        inAnnexBlock = matchedHeading.isAnnex;
        current = {
          key: matchedHeading.key,
          title: matchedHeading.label,
          content: matchedHeading.rest ? `${matchedHeading.rest}\n` : '',
          startPage: page.pageNumber,
          endPage: page.pageNumber,
          isAnnex: inAnnexBlock
        };
      } else {
        if (!current) {
          current = {
            key: 'CUERPO',
            title: 'CONTENIDO GENERAL',
            content: '',
            startPage: page.pageNumber,
            endPage: page.pageNumber,
            isAnnex: inAnnexBlock
          };
        }
        current.content += `${line}\n`;
        current.endPage = page.pageNumber;
      }
    }
  }

  pushCurrent();
  return sections;
}

function extractDatesWithContext(pages: DocumentPageContent[]): ContextualDate[] {
  const results: ContextualDate[] = [];
  const seen = new Set<string>();
  const dateRegex =
    /\b(?:\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{4}[/-]\d{1,2}[/-]\d{1,2}|\d{1,2}\s+de\s+(?:enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre)(?:\s+de\s+\d{4})?)\b/gi;

  for (const page of pages) {
    const lines = page.text.split('\n');
    let inAnnex = false;
    for (const line of lines) {
      if (/^(?:[IVX\d]+[.)\-]\s*)?(?:ANEXOS|PRUEBAS\s+Y\s+ANEXOS|DOCUMENTOS\s+ADJUNTOS|SOPORTES\s+ADJUNTOS)\b/i.test(line.trim())) {
        inAnnex = true;
      }
      let match: RegExpExecArray | null;
      dateRegex.lastIndex = 0;
      while ((match = dateRegex.exec(line)) !== null) {
        const value = match[0].trim();
        const key = `${value.toLowerCase()}|${page.pageNumber}|${inAnnex}`;
        if (seen.has(key)) continue;
        seen.add(key);
        results.push({
          value,
          context: getContextWindow(line, match.index, value.length, 42),
          page: page.pageNumber,
          isAnnex: inAnnex
        });
      }
    }
  }
  return results;
}

function extractAmountsWithContext(pages: DocumentPageContent[]): ContextualAmount[] {
  const results: ContextualAmount[] = [];
  const seen = new Set<string>();
  const amountRegex =
    /(?:\$\s?\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{1,2})?|\$\s?\d{4,}(?:[.,]\d{1,2})?|\bCOP\s*\$?\s?\d{1,3}(?:[.,]\d{3})*(?:[.,]\d{1,2})?|\b\d{1,3}(?:[.,]\d{3})+\s*(?:pesos|COP|m\/cte)\b)/gi;

  for (const page of pages) {
    const lines = page.text.split('\n');
    let inAnnex = false;
    for (const line of lines) {
      if (/^(?:[IVX\d]+[.)\-]\s*)?(?:ANEXOS|PRUEBAS\s+Y\s+ANEXOS|DOCUMENTOS\s+ADJUNTOS|SOPORTES\s+ADJUNTOS)\b/i.test(line.trim())) {
        inAnnex = true;
      }
      let match: RegExpExecArray | null;
      amountRegex.lastIndex = 0;
      while ((match = amountRegex.exec(line)) !== null) {
        const value = match[0].replace(/\s+/g, ' ').trim();
        const key = `${value.toLowerCase()}|${page.pageNumber}|${inAnnex}`;
        if (seen.has(key)) continue;
        seen.add(key);
        results.push({
          value,
          context: getContextWindow(line, match.index, match[0].length, 45),
          page: page.pageNumber,
          isAnnex: inAnnex
        });
      }
    }
  }
  return results;
}

function extractCardLast4(pages: DocumentPageContent[]): string[] {
  const found = new Set<string>();
  const patterns: RegExp[] = [
    /\btarjeta(?:\s+de\s+cr[eé]dito|\s+d[eé]bito)?[^\n]{0,40}?(?:terminada\s+en|[uú]ltimos\s+(?:4|cuatro)\s+d[ií]gitos|finalizada\s+en|no\.?\s*\*+|#\*+)\s*[:#\-]?\s*(\d{4})\b/gi,
    /(?:\*{4,}|\bXXXX[-\s]?)(\d{4})\b/gi,
    /\b[uú]ltimos\s+(?:4|cuatro)\s+d[ií]gitos\s*(?:de\s+la\s+tarjeta)?\s*[:#\-]?\s*(\d{4})\b/gi
  ];

  for (const page of pages) {
    const mainText = stripAnnexFromPageText(page.text);
    for (const pattern of patterns) {
      pattern.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(mainText)) !== null) {
        const digits = match[1];
        if (digits && /^\d{4}$/.test(digits)) {
          found.add(digits);
        }
      }
    }
  }

  return Array.from(found);
}

function extractCusAndReferences(pages: DocumentPageContent[]): {
  cus: ContextualReference[];
  referencias: ContextualReference[];
} {
  const cusList: ContextualReference[] = [];
  const refList: ContextualReference[] = [];
  const seenCus = new Set<string>();
  const seenRef = new Set<string>();

  const cusRegex = /\bCUS\s*(?:No\.?|N[uú]mero|#|:|-)?\s*([A-Z0-9\-]{5,24})\b/gi;
  const refRegex =
    /\b(?:referencia(?:\s+de\s+pago|\s+no\.?)?|n[uú]mero\s+de\s+(?:operaci[oó]n|transacci[oó]n|comprobante|aprobaci[oó]n|autorizaci[oó]n|obligaci[oó]n|cr[eé]dito|p[oó]liza|cdt)|c[oó]digo\s+de\s+aprobaci[oó]n|voucher|comprobante\s+(?:no\.?|#))\s*[:#\-]?\s*([A-Z0-9][A-Z0-9\-/]{3,24})\b/gi;

  for (const page of pages) {
    const lines = page.text.split('\n');
    let inAnnex = false;
    for (const line of lines) {
      if (/^(?:[IVX\d]+[.)\-]\s*)?(?:ANEXOS|PRUEBAS\s+Y\s+ANEXOS|DOCUMENTOS\s+ADJUNTOS|SOPORTES\s+ADJUNTOS)\b/i.test(line.trim())) {
        inAnnex = true;
      }

      cusRegex.lastIndex = 0;
      let cm: RegExpExecArray | null;
      while ((cm = cusRegex.exec(line)) !== null) {
        const val = cm[1].trim();
        if (!/\d/.test(val)) continue;
        const key = `${val}|${page.pageNumber}`;
        if (seenCus.has(key)) continue;
        seenCus.add(key);
        cusList.push({
          value: val,
          context: getContextWindow(line, cm.index, cm[0].length, 40),
          page: page.pageNumber,
          isAnnex: inAnnex
        });
      }

      refRegex.lastIndex = 0;
      let rm: RegExpExecArray | null;
      while ((rm = refRegex.exec(line)) !== null) {
        const val = rm[1].replace(/[.,;:\)]+$/, '').trim();
        if (!/\d/.test(val) || val.length < 4) continue;
        const key = `${val}|${page.pageNumber}`;
        if (seenRef.has(key) || seenCus.has(key)) continue;
        seenRef.add(key);
        refList.push({
          value: val,
          context: getContextWindow(line, rm.index, rm[0].length, 40),
          page: page.pageNumber,
          isAnnex: inAnnex
        });
      }
    }
  }

  return { cus: cusList, referencias: refList };
}

function extractRelatedEntities(pages: DocumentPageContent[]): string[] {
  const fullMainText = pages.map(p => stripAnnexFromPageText(p.text)).join('\n');
  const entityMatchers: Array<{ name: string; regex: RegExp }> = [
    { name: 'Superintendencia Financiera de Colombia', regex: /\bsuperintendencia\s+financiera\b|\bSFC\b/i },
    { name: 'Superintendencia de Industria y Comercio', regex: /\bsuperintendencia\s+de\s+industria\s+y\s+comercio\b/i },
    { name: 'Defensor del Consumidor Financiero', regex: /\bdefensor[íi]a?\s+del\s+consumidor\s+financiero\b/i },
    { name: 'Datacrédito / Experian', regex: /\bdatacr[eé]dito\b|\bexperian\b/i },
    { name: 'TransUnion / CIFIN', regex: /\btransunion\b|\bcifin\b/i },
    { name: 'PSE / ACH Colombia', regex: /\bPSE\b|\bACH\s+Colombia\b/i },
    { name: 'Banco de Bogotá', regex: /\bbanco\s+de\s+bogot[aá]\b/i },
    { name: 'Itaú', regex: /\bita[uú]\b/i },
    { name: 'Bancolombia', regex: /\bbancolombia\b/i },
    { name: 'Davivienda', regex: /\bdavivienda\b/i },
    { name: 'BBVA', regex: /\bbbva\b/i },
    { name: 'Banco de Occidente', regex: /\bbanco\s+de\s+occidente\b/i },
    { name: 'Banco Popular', regex: /\bbanco\s+popular\b/i },
    { name: 'Banco AV Villas', regex: /\bav\s+villas\b/i },
    { name: 'Scotiabank Colpatria', regex: /\bscotiabank\b|\bcolpatria\b/i },
    { name: 'Nequi', regex: /\bnequi\b/i },
    { name: 'Daviplata', regex: /\bdaviplata\b/i },
    { name: 'Juzgado / Autoridad judicial', regex: /\bjuzgado\b|\bdespacho\s+judicial\b|\bsecretar[íi]a\s+de\s+hacienda\b|\bDIAN\b/i },
    { name: 'Aseguradora', regex: /\b(?:seguros\s+alfa|seguros\s+bol[ií]var|sura|mapfre|allianz|axa\s+colpatria|cardif|metlife|aseguradora)\b/i }
  ];

  const found: string[] = [];
  for (const item of entityMatchers) {
    if (item.regex.test(fullMainText)) {
      found.push(item.name);
    }
  }
  return found;
}

/**
 * Fallback contextual separation when a document has no explicit headings.
 * Separates factual narrative (HECHOS), requests (PETICIÓN), and expected outcomes (PRETENSIÓN)
 * without altering the client's original meaning.
 */
function extractNarrativeWithoutHeadings(
  pages: DocumentPageContent[]
): {
  hechos: string;
  peticion: string;
  pretensiones: string;
  evidences: DocumentEvidenceRef[];
} {
  const hechosParts: string[] = [];
  const peticionParts: string[] = [];
  const pretensionParts: string[] = [];
  const evidences: DocumentEvidenceRef[] = [];

  const petitionCueRegex =
    /\b(?:solicito|solicitamos|pido|pedimos|requiero|requerimos|agradezco\s+(?:se\s+sirvan|realizar|verificar|revisar|devolver|aplicar|cancelar|expedir|exonerar)|exijo|les\s+solicito|me\s+dirijo\s+a\s+ustedes\s+para\s+solicitar|por\s+lo\s+anterior\s+solicito|ruego\s+se\s+sirvan)\b/i;

  const pretensionCueRegex =
    /\b(?:pretendo|espero\s+obtener|como\s+soluci[oó]n|espero\s+que\s+(?:se|el\s+banco)|reintegro\s+inmediato|devoluci[oó]n\s+del\s+dinero|reversi[oó]n\s+del\s+cobro|actualizaci[oó]n\s+del\s+saldo|eliminaci[oó]n\s+del\s+reporte|cancelaci[oó]n\s+definitiva)\b/i;

  const greetingOrClosingRegex =
    /^(?:bogot[aá]|medell[ií]n|cali|barranquilla|cartagena|bucaramanga|se[ñn]ores|respetados|cordial\s+saludo|atentamente|cordialmente|c\.?\s*c\.?|tel[eé]fono|correo|email|direcci[oó]n|ciudad|fecha|asunto)\b/i;

  let firstHechoPage = 0;
  let firstPetPage = 0;
  let firstPretPage = 0;

  for (const page of pages) {
    const cleanMain = stripAnnexFromPageText(page.text);
    const paragraphs = cleanMain
      .split(/\n+/)
      .map(p => p.trim())
      .filter(p => p.length >= 18);

    for (const para of paragraphs) {
      if (greetingOrClosingRegex.test(para) && para.length < 90 && !petitionCueRegex.test(para)) {
        continue;
      }

      // Split long paragraphs into sentences so mixed paragraphs still separate facts & requests
      const sentences = para
        .split(/(?<=[.!?])\s+(?=[A-ZÁÉÍÓÚÑ¿¡])/)
        .map(s => s.trim())
        .filter(Boolean);

      for (const sentence of sentences) {
        if (sentence.length < 15) continue;
        const isPet = petitionCueRegex.test(sentence);
        const isPret = pretensionCueRegex.test(sentence);

        if (isPet) {
          peticionParts.push(sentence);
          if (!firstPetPage) firstPetPage = page.pageNumber;
        } else if (isPret) {
          pretensionParts.push(sentence);
          if (!firstPretPage) firstPretPage = page.pageNumber;
        } else {
          hechosParts.push(sentence);
          if (!firstHechoPage) firstHechoPage = page.pageNumber;
        }
      }
    }
  }

  const hechos = hechosParts.join(' ').trim();
  const peticion = peticionParts.join(' ').trim();
  const pretensiones = pretensionParts.join(' ').trim();

  if (hechos && firstHechoPage) {
    evidences.push({
      field: 'Hechos',
      page: firstHechoPage,
      section: 'CONTENIDO SIN ENCABEZADO',
      excerpt: hechos.slice(0, 160)
    });
  }
  if (peticion && firstPetPage) {
    evidences.push({
      field: 'Petición',
      page: firstPetPage,
      section: 'CONTENIDO SIN ENCABEZADO',
      excerpt: peticion.slice(0, 160)
    });
  }
  if (pretensiones && firstPretPage) {
    evidences.push({
      field: 'Pretensiones',
      page: firstPretPage,
      section: 'CONTENIDO SIN ENCABEZADO',
      excerpt: pretensiones.slice(0, 160)
    });
  }

  return { hechos, peticion, pretensiones, evidences };
}

/**
 * Rule-based document extractor (Primary option per Section 8 — runs without AI).
 */
export function extractDocumentInformation(
  pages: DocumentPageContent[],
  fileName: string,
  options: { ocrAverageConfidence?: number; hasLowQualityOcr?: boolean } = {}
): ExtractionEvaluation {
  const fullText = cleanSpaces(pages.map(p => p.text).join('\n\n'));
  const alerts: string[] = [];
  const evidences: DocumentEvidenceRef[] = [];

  if (!fullText || fullText.length < 25) {
    const emptyFields: ExtractedDocumentFields = {
      numeroExpediente: extractExpedienteNumber(pages, fileName).value,
      expedienteFuente: extractExpedienteNumber(pages, fileName).source,
      tipoDocumental: 'No identificado',
      hechos: '',
      peticion: '',
      pretensiones: '',
      producto: 'No especificado expresamente',
      fechas: [],
      valores: [],
      tarjetaUltimos4: [],
      cus: [],
      referencias: [],
      entidadRelacionada: [],
      seccionesDetectadas: []
    };

    alerts.push('No se logró extraer texto legible suficiente del documento.');
    return {
      fields: emptyFields,
      structuredDescription: '',
      evidences,
      alerts,
      extractionQuality: 'BAJA',
      status: options.hasLowQualityOcr ? 'OCR_BAJA_CALIDAD' : 'INFORMACION_INCOMPLETA',
      needsGeminiBackup: false
    };
  }

  // 1. Parse sections by headings
  const sections = parseDocumentSections(pages);
  const recognizedHeadings = sections
    .filter(s => s.key !== 'CUERPO')
    .map(s => s.title);

  // 2. Document type, expediente, product
  const docType = detectDocumentType(fullText);
  if (docType.evidence) {
    evidences.push({
      field: 'Tipo documental',
      page: docType.evidence.page,
      excerpt: docType.evidence.excerpt
    });
  }

  const expInfo = extractExpedienteNumber(pages, fileName);
  if (expInfo.evidence) {
    evidences.push(expInfo.evidence);
  }
  if (expInfo.source === 'NOMBRE_ARCHIVO') {
    alerts.push(`Número de expediente (${expInfo.value}) obtenido del nombre del archivo; confirmar frente al documento.`);
  } else if (expInfo.source === 'NO_IDENTIFICADO') {
    alerts.push('No se encontró número de expediente ni en el documento ni en el nombre del archivo.');
  }

  const prodInfo = extractExpressProduct(pages, sections);
  if (prodInfo.evidence) {
    evidences.push(prodInfo.evidence);
  }

  // 3. Extract hechos, peticion, pretensiones from recognized sections first
  const hechosSections = sections.filter(s =>
    s.key === 'HECHOS' || s.key === 'ANTECEDENTES' || s.key === 'DESCRIPCION_HECHOS' || s.key === 'CONSIDERACIONES'
  );
  const peticionSections = sections.filter(s =>
    s.key === 'SOLICITO' || s.key === 'SOLICITUD' || s.key === 'PETICIONES'
  );
  const pretensionSections = sections.filter(s => s.key === 'PRETENSIONES');

  let hechos = hechosSections.map(s => s.content).join('\n').trim();
  let peticion = peticionSections.map(s => s.content).join('\n').trim();
  let pretensiones = pretensionSections.map(s => s.content).join('\n').trim();

  for (const s of hechosSections) {
    evidences.push({
      field: 'Hechos',
      page: s.startPage,
      section: s.title,
      excerpt: s.content.slice(0, 160)
    });
  }
  for (const s of peticionSections) {
    evidences.push({
      field: 'Petición',
      page: s.startPage,
      section: s.title,
      excerpt: s.content.slice(0, 160)
    });
  }
  for (const s of pretensionSections) {
    evidences.push({
      field: 'Pretensiones',
      page: s.startPage,
      section: s.title,
      excerpt: s.content.slice(0, 160)
    });
  }

  // If headings did not yield hechos or peticion, run contextual extraction without headings
  const hasExplicitHeadings = hechosSections.length > 0 || peticionSections.length > 0 || pretensionSections.length > 0;
  if (!hechos || !peticion) {
    const fallback = extractNarrativeWithoutHeadings(pages);
    if (!hechos && fallback.hechos) {
      hechos = fallback.hechos;
      evidences.push(...fallback.evidences.filter(e => e.field === 'Hechos'));
    }
    if (!peticion && fallback.peticion) {
      peticion = fallback.peticion;
      evidences.push(...fallback.evidences.filter(e => e.field === 'Petición'));
    }
    if (!pretensiones && fallback.pretensiones) {
      pretensiones = fallback.pretensiones;
      evidences.push(...fallback.evidences.filter(e => e.field === 'Pretensiones'));
    }
  }

  // 4. Dates, amounts, last 4 digits, CUS, references, related entities
  const fechas = extractDatesWithContext(pages);
  const valores = extractAmountsWithContext(pages);
  const tarjetaUltimos4 = extractCardLast4(pages);
  const { cus, referencias } = extractCusAndReferences(pages);
  const entidadRelacionada = extractRelatedEntities(pages);

  const fields: ExtractedDocumentFields = {
    numeroExpediente: expInfo.value,
    expedienteFuente: expInfo.source,
    tipoDocumental: docType.tipo,
    hechos,
    peticion,
    pretensiones,
    producto: prodInfo.producto,
    fechas,
    valores,
    tarjetaUltimos4,
    cus,
    referencias,
    entidadRelacionada,
    seccionesDetectadas: Array.from(new Set(recognizedHeadings))
  };

  const structuredDescription = buildStructuredDescription(fields, evidences);

  // 5. Evaluate alerts, quality, status and whether Gemini backup is needed
  const lowOcr =
    Boolean(options.hasLowQualityOcr) ||
    (typeof options.ocrAverageConfidence === 'number' && options.ocrAverageConfidence < 65);

  if (lowOcr) {
    alerts.push(
      `Calidad de OCR baja${typeof options.ocrAverageConfidence === 'number' ? ` (${options.ocrAverageConfidence}%)` : ''}: revisar fidelidad del texto extraído.`
    );
  }

  const missingHechos = hechos.trim().length < 20;
  const missingPeticion = peticion.trim().length < 15 && pretensiones.trim().length < 15;

  if (missingHechos) {
    alerts.push('No se identificaron hechos suficientemente claros en el documento.');
  }
  if (missingPeticion) {
    alerts.push('No se identificó con claridad la petición o pretensión expresa del cliente.');
  }

  let extractionQuality: ExtractionQuality = 'ALTA';
  let status: DocumentProcessingStatus = 'PROCESADO_CORRECTAMENTE';

  if (lowOcr) {
    extractionQuality = 'BAJA';
    status = 'OCR_BAJA_CALIDAD';
  } else if (missingHechos && missingPeticion) {
    extractionQuality = 'BAJA';
    status = 'INFORMACION_INCOMPLETA';
  } else if (missingHechos || missingPeticion) {
    extractionQuality = 'MEDIA';
    status = 'INFORMACION_INCOMPLETA';
  } else if (alerts.length > 0) {
    extractionQuality = 'MEDIA';
    status = 'REVISION_INDIVIDUAL';
  }

  // Decide whether Gemini backup should be invoked (Section 8: ONLY when structure/extraction is insufficient)
  let needsGeminiBackup = false;
  let geminiBackupReason: string | undefined;

  if (fullText.length >= 60 && !lowOcr) {
    if (!hasExplicitHeadings && (missingHechos || missingPeticion)) {
      needsGeminiBackup = true;
      geminiBackupReason = 'Documento sin encabezados reconocibles y separación incompleta de hechos/peticiones.';
    } else if (missingPeticion && fullText.length >= 120) {
      needsGeminiBackup = true;
      geminiBackupReason = 'Los encabezados o reglas no permitieron identificar con claridad la petición del cliente.';
    } else if (!hasExplicitHeadings && hechos.length > 900 && !peticion) {
      needsGeminiBackup = true;
      geminiBackupReason = 'Párrafos extensos sin estructura fija que requieren separar hechos y solicitudes.';
    }
  }

  return {
    fields,
    structuredDescription,
    evidences,
    alerts,
    extractionQuality,
    status,
    needsGeminiBackup,
    geminiBackupReason
  };
}

export interface GeminiDocumentExtractionPayload {
  tipoDocumental?: string;
  numeroExpediente?: string;
  hechos?: string;
  peticion?: string;
  pretensiones?: string;
  producto?: string;
  fechas?: Array<{ value: string; context: string; page?: number }>;
  valores?: Array<{ value: string; context: string; page?: number }>;
  tarjetaUltimos4?: string[];
  cus?: Array<{ value: string; context: string; page?: number }>;
  referencias?: Array<{ value: string; context: string; page?: number }>;
  entidadRelacionada?: string[];
}

/**
 * Conservatively merges Gemini backup extraction output into rule-based extraction.
 * Never invents categories or replaces valid rule-extracted fields needlessly.
 */
export function mergeGeminiBackupExtraction(
  base: ExtractionEvaluation,
  aiData: GeminiDocumentExtractionPayload,
  fileName: string,
  options: { ocrAverageConfidence?: number; hasLowQualityOcr?: boolean } = {}
): ExtractionEvaluation {
  const fields: ExtractedDocumentFields = { ...base.fields };
  const evidences: DocumentEvidenceRef[] = [...base.evidences];

  if (aiData.tipoDocumental && fields.tipoDocumental === 'No identificado') {
    fields.tipoDocumental = aiData.tipoDocumental.trim();
  }
  if (aiData.numeroExpediente && fields.expedienteFuente === 'NO_IDENTIFICADO') {
    fields.numeroExpediente = aiData.numeroExpediente.trim();
    fields.expedienteFuente = 'DOCUMENTO';
  }
  if (aiData.hechos && aiData.hechos.trim().length > fields.hechos.trim().length) {
    fields.hechos = aiData.hechos.trim();
    evidences.push({
      field: 'Hechos',
      page: 1,
      section: 'EXTRACCIÓN ASISTIDA (RESPALDO)',
      excerpt: fields.hechos.slice(0, 160)
    });
  }
  if (aiData.peticion && aiData.peticion.trim().length > fields.peticion.trim().length) {
    fields.peticion = aiData.peticion.trim();
    evidences.push({
      field: 'Petición',
      page: 1,
      section: 'EXTRACCIÓN ASISTIDA (RESPALDO)',
      excerpt: fields.peticion.slice(0, 160)
    });
  }
  if (aiData.pretensiones && aiData.pretensiones.trim().length > fields.pretensiones.trim().length) {
    fields.pretensiones = aiData.pretensiones.trim();
  }
  if (
    aiData.producto &&
    aiData.producto.trim() &&
    !/^no\s+especificado/i.test(aiData.producto.trim()) &&
    fields.producto === 'No especificado expresamente'
  ) {
    fields.producto = aiData.producto.trim();
  }

  if (Array.isArray(aiData.fechas) && fields.fechas.length === 0) {
    fields.fechas = aiData.fechas
      .filter(d => d?.value)
      .map(d => ({ value: String(d.value), context: String(d.context || ''), page: Number(d.page) || 1 }));
  }
  if (Array.isArray(aiData.valores) && fields.valores.length === 0) {
    fields.valores = aiData.valores
      .filter(v => v?.value)
      .map(v => ({ value: String(v.value), context: String(v.context || ''), page: Number(v.page) || 1 }));
  }
  if (Array.isArray(aiData.tarjetaUltimos4) && fields.tarjetaUltimos4.length === 0) {
    fields.tarjetaUltimos4 = aiData.tarjetaUltimos4.filter(d => /^\d{4}$/.test(String(d)));
  }
  if (Array.isArray(aiData.cus) && fields.cus.length === 0) {
    fields.cus = aiData.cus
      .filter(c => c?.value)
      .map(c => ({ value: String(c.value), context: String(c.context || ''), page: Number(c.page) || 1 }));
  }
  if (Array.isArray(aiData.referencias) && fields.referencias.length === 0) {
    fields.referencias = aiData.referencias
      .filter(r => r?.value)
      .map(r => ({ value: String(r.value), context: String(r.context || ''), page: Number(r.page) || 1 }));
  }
  if (Array.isArray(aiData.entidadRelacionada) && fields.entidadRelacionada.length === 0) {
    fields.entidadRelacionada = aiData.entidadRelacionada.filter(Boolean).map(String);
  }

  const structuredDescription = buildStructuredDescription(fields, evidences);

  const alerts: string[] = [];
  if (fields.expedienteFuente === 'NOMBRE_ARCHIVO') {
    alerts.push(`Número de expediente (${fields.numeroExpediente}) obtenido del nombre del archivo (${fileName}); confirmar frente al documento.`);
  } else if (fields.expedienteFuente === 'NO_IDENTIFICADO') {
    alerts.push('No se encontró número de expediente ni en el documento ni en el nombre del archivo.');
  }

  const lowOcr =
    Boolean(options.hasLowQualityOcr) ||
    (typeof options.ocrAverageConfidence === 'number' && options.ocrAverageConfidence < 65);
  if (lowOcr) {
    alerts.push('Calidad de OCR baja: revisar fidelidad del texto extraído.');
  }
  const missingHechos = fields.hechos.trim().length < 20;
  const missingPeticion = fields.peticion.trim().length < 15 && fields.pretensiones.trim().length < 15;
  if (missingHechos) alerts.push('No se identificaron hechos suficientemente claros en el documento.');
  if (missingPeticion) alerts.push('No se identificó con claridad la petición o pretensión expresa del cliente.');

  // Because Gemini backup was needed to interpret unstructured text, route to individual review if any alert remains
  let extractionQuality: ExtractionQuality = 'ALTA';
  let status: DocumentProcessingStatus = 'PROCESADO_CORRECTAMENTE';
  if (lowOcr) {
    extractionQuality = 'BAJA';
    status = 'OCR_BAJA_CALIDAD';
  } else if (missingHechos || missingPeticion) {
    extractionQuality = missingHechos && missingPeticion ? 'BAJA' : 'MEDIA';
    status = 'INFORMACION_INCOMPLETA';
  } else if (alerts.length > 0) {
    extractionQuality = 'MEDIA';
    status = 'REVISION_INDIVIDUAL';
  }

  return {
    fields,
    structuredDescription,
    evidences,
    alerts,
    extractionQuality,
    status,
    needsGeminiBackup: false
  };
}
