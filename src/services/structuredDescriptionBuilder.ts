import {
  DocumentEvidenceRef,
  ExtractedDocumentFields
} from './documentTypes';

/**
 * Builds the structured, faithful description passed to IRIS's existing classifier.
 *
 * Rules enforced:
 * - Preserves client expressions needed for accurate banking classification across ALL categories.
 * - Never turns client allegations into bank-confirmed facts.
 * - Never confuses facts (HECHOS) with requests (PETICIÓN) or expected outcomes (PRETENSIÓN).
 * - Never invents missing fields or adds solutions not requested by the client.
 * - Excludes annex-only dates/amounts from primary case highlights.
 */
export function buildStructuredDescription(
  fields: ExtractedDocumentFields,
  evidences: DocumentEvidenceRef[]
): string {
  const sections: string[] = [];

  if (fields.tipoDocumental && fields.tipoDocumental !== 'No identificado') {
    sections.push(`TIPO DOCUMENTAL:\n${fields.tipoDocumental}`);
  }

  if (fields.producto && fields.producto !== 'No especificado expresamente') {
    sections.push(`PRODUCTO:\n${fields.producto}`);
  }

  if (fields.hechos && fields.hechos.trim()) {
    sections.push(`HECHOS:\n${fields.hechos.trim()}`);
  }

  if (fields.peticion && fields.peticion.trim()) {
    sections.push(`PETICIÓN:\n${fields.peticion.trim()}`);
  }

  if (fields.pretensiones && fields.pretensiones.trim()) {
    // Avoid duplicating exact text already present in PETICIÓN
    const normPet = fields.peticion.trim().toLowerCase();
    const normPret = fields.pretensiones.trim().toLowerCase();
    if (normPret !== normPet && !normPet.includes(normPret)) {
      sections.push(`PRETENSIÓN:\n${fields.pretensiones.trim()}`);
    }
  }

  // Primary (non-annex) relevant factual anchors: dates, amounts, last 4 digits, CUS, refs, related entity
  const primaryDates = fields.fechas.filter(d => !d.isAnnex);
  const primaryAmounts = fields.valores.filter(a => !a.isAnnex);
  const primaryCus = fields.cus.filter(c => !c.isAnnex);
  const primaryRefs = fields.referencias.filter(r => !r.isAnnex);

  const relevantLines: string[] = [];
  if (primaryDates.length > 0) {
    const formatted = primaryDates
      .slice(0, 6)
      .map(d => (d.context ? `${d.value} (${d.context})` : d.value))
      .join('; ');
    relevantLines.push(`Fechas relevantes: ${formatted}`);
  }
  if (primaryAmounts.length > 0) {
    const formatted = primaryAmounts
      .slice(0, 6)
      .map(a => (a.context ? `${a.value} (${a.context})` : a.value))
      .join('; ');
    relevantLines.push(`Valores mencionados: ${formatted}`);
  }
  if (fields.tarjetaUltimos4.length > 0) {
    relevantLines.push(`Tarjeta (últimos 4 dígitos): ${fields.tarjetaUltimos4.map(d => `****${d}`).join(', ')}`);
  }
  if (primaryCus.length > 0) {
    relevantLines.push(
      `CUS: ${primaryCus.slice(0, 4).map(c => (c.context ? `${c.value} (${c.context})` : c.value)).join('; ')}`
    );
  }
  if (primaryRefs.length > 0) {
    relevantLines.push(
      `Referencias: ${primaryRefs.slice(0, 5).map(r => (r.context ? `${r.value} (${r.context})` : r.value)).join('; ')}`
    );
  }
  if (fields.entidadRelacionada.length > 0) {
    relevantLines.push(`Entidad relacionada: ${fields.entidadRelacionada.join(', ')}`);
  }

  if (relevantLines.length > 0) {
    sections.push(`DATOS RELEVANTES:\n${relevantLines.join('\n')}`);
  }

  if (evidences.length > 0) {
    const uniqueRefs = new Map<string, string>();
    for (const ev of evidences) {
      const key = `${ev.page}|${ev.section || ev.field}`;
      if (!uniqueRefs.has(key)) {
        const label = ev.section
          ? `Página ${ev.page}, apartado ${ev.section}`
          : `Página ${ev.page} (${ev.field})`;
        uniqueRefs.set(key, label);
      }
    }
    const evidenceSummary = Array.from(uniqueRefs.values()).slice(0, 5).join('; ');
    sections.push(`EVIDENCIA:\n${evidenceSummary}.`);
  }

  return sections.join('\n\n').trim();
}
