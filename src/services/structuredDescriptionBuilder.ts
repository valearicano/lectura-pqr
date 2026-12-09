import {
  ATTACHMENT_ROLE_LABELS,
  DocumentEvidenceRef,
  EmailAttachmentRecord,
  EmailMetadata,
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
      const key = `${ev.sourceFile || ''}|${ev.page}|${ev.section || ev.field}`;
      if (!uniqueRefs.has(key)) {
        const originPrefix = ev.sourceFile ? `[${ev.sourceFile}] ` : '';
        const label = ev.section
          ? `${originPrefix}Página ${ev.page}, apartado ${ev.section}`
          : `${originPrefix}Página ${ev.page} (${ev.field})`;
        uniqueRefs.set(key, label);
      }
    }
    const evidenceSummary = Array.from(uniqueRefs.values()).slice(0, 6).join('; ');
    sections.push(`EVIDENCIA:\n${evidenceSummary}.`);
  }

  return sections.join('\n\n').trim();
}

function normalizeForDedup(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function isSubstantiallyContained(baseNorm: string, candidate: string): boolean {
  const candNorm = normalizeForDedup(candidate);
  if (!candNorm || candNorm.length < 12) return true;
  if (baseNorm.includes(candNorm)) return true;
  // Check token overlap for near-duplicate sentences
  const candTokens = candNorm.split(' ').filter(t => t.length >= 4);
  if (candTokens.length === 0) return false;
  const matched = candTokens.filter(t => baseNorm.includes(t)).length;
  return matched / candTokens.length >= 0.85;
}

/**
 * Builds an integrated structured description combining an Email (EML/MSG)
 * with its processed, non-conflicting attachments (PDF, JPG, JPEG, PNG, DOCX),
 * enforcing all Section 4 & Section 5 interpretation rules:
 * - Separates Email Info (A), Attachment Info & Supports (B), and Document Relations/Evidences (C).
 * - Deduplicates facts/values/dates already present in the email body.
 * - Never confuses support receipts or previous bank responses with new client requests.
 * - Excludes attachments flagged with conflicting/different expediente numbers.
 */
export function buildIntegratedEmailDescription(
  emailMetadata: EmailMetadata,
  emailFields: ExtractedDocumentFields,
  mergedFields: ExtractedDocumentFields,
  attachments: EmailAttachmentRecord[],
  allEvidences: DocumentEvidenceRef[]
): string {
  const blocks: string[] = [];

  // A. INFORMACIÓN DEL CORREO
  const mailLines: string[] = [
    `Remitente: ${emailMetadata.sender}`,
    `Fecha: ${emailMetadata.date}`,
    `Asunto: ${emailMetadata.subject}`
  ];
  if (mergedFields.producto && mergedFields.producto !== 'No especificado expresamente') {
    mailLines.push(`Producto identificado: ${mergedFields.producto}`);
  }
  const emailHechos = emailFields.hechos.trim() || emailMetadata.bodyText.trim();
  if (emailHechos) {
    mailLines.push(`Contenido / Hechos del correo: ${emailHechos}`);
  }
  if (mergedFields.peticion.trim()) {
    mailLines.push(`Petición expresada por el cliente: ${mergedFields.peticion.trim()}`);
  }
  if (mergedFields.pretensiones.trim()) {
    const normPet = normalizeForDedup(mergedFields.peticion);
    if (!isSubstantiallyContained(normPet, mergedFields.pretensiones)) {
      mailLines.push(`Pretensión: ${mergedFields.pretensiones.trim()}`);
    }
  }
  blocks.push(`A. INFORMACIÓN DEL CORREO:\n${mailLines.join('\n')}`);

  // B. INFORMACIÓN DE ADJUNTOS Y SOPORTES (only non-conflicting, readable attachments)
  const baseEmailNorm = normalizeForDedup(`${emailMetadata.subject} ${emailHechos} ${mergedFields.peticion}`);
  const attachmentLines: string[] = [];

  for (const att of attachments) {
    if (att.excludedDueToConflict) {
      attachmentLines.push(
        `- [${att.fileName}] (${att.format}): Excluido de la integración porque registra un número de expediente distinto (${att.detectedExpediente || 'otro caso'}). Requiere revisión individual.`
      );
      continue;
    }

    if (att.status === 'NO_COMPATIBLE') {
      attachmentLines.push(
        `- [${att.fileName}] (${att.format}): Formato no compatible para lectura automática; requiere revisión manual.`
      );
      continue;
    }

    if (att.status === 'ERROR_DE_LECTURA') {
      attachmentLines.push(
        `- [${att.fileName}] (${att.format}): Error de lectura (${att.errorMessage || 'archivo ilegible'}).`
      );
      continue;
    }

    const roleLabel = ATTACHMENT_ROLE_LABELS[att.role];
    const parts: string[] = [];
    const af = att.extractedFields;

    if (att.role === 'RESPUESTA_ANTERIOR_BANCO') {
      parts.push('Antecedente: respuesta anterior emitida por el banco (no corresponde a una nueva petición del cliente).');
      const snippet = (af?.hechos || att.rawText || '').replace(/\s+/g, ' ').trim().slice(0, 260);
      if (snippet && !isSubstantiallyContained(baseEmailNorm, snippet)) {
        parts.push(`Extracto: ${snippet}`);
      }
    } else if (att.role === 'SOPORTE_COMPROBANTE') {
      parts.push('Soporte / evidencia documental adjunta (no constituye por sí sola una petición independiente).');
      const uniqueDates = (af?.fechas || [])
        .filter(d => !d.isAnnex && !baseEmailNorm.includes(normalizeForDedup(d.value)))
        .slice(0, 4)
        .map(d => `${d.value} (Pág. ${d.page})`);
      const uniqueAmounts = (af?.valores || [])
        .filter(v => !v.isAnnex && !baseEmailNorm.includes(normalizeForDedup(v.value)))
        .slice(0, 4)
        .map(v => `${v.value} (Pág. ${v.page})`);
      const uniqueCus = (af?.cus || [])
        .filter(c => !c.isAnnex && !baseEmailNorm.includes(normalizeForDedup(c.value)))
        .slice(0, 3)
        .map(c => `CUS ${c.value} (Pág. ${c.page})`);
      const uniqueRefs = (af?.referencias || [])
        .filter(r => !r.isAnnex && !baseEmailNorm.includes(normalizeForDedup(r.value)))
        .slice(0, 3)
        .map(r => `Ref. ${r.value} (Pág. ${r.page})`);

      if (uniqueDates.length > 0) parts.push(`Fechas en soporte: ${uniqueDates.join(', ')}.`);
      if (uniqueAmounts.length > 0) parts.push(`Valores en soporte: ${uniqueAmounts.join(', ')}.`);
      if (uniqueCus.length > 0) parts.push(`Códigos CUS: ${uniqueCus.join(', ')}.`);
      if (uniqueRefs.length > 0) parts.push(`Referencias: ${uniqueRefs.join(', ')}.`);

      const extraFact = (af?.hechos || att.rawText || '').replace(/\s+/g, ' ').trim().slice(0, 240);
      if (extraFact && !isSubstantiallyContained(baseEmailNorm, extraFact)) {
        parts.push(`Detalle del soporte: ${extraFact}`);
      }
    } else {
      // ESCRITO_CLIENTE or DOCUMENTO_COMPLEMENTARIO
      const attHechos = (af?.hechos || '').trim();
      if (attHechos && !isSubstantiallyContained(baseEmailNorm, attHechos)) {
        parts.push(`Hechos adicionales: ${attHechos}`);
      } else if (!attHechos && att.rawText.trim()) {
        const snippet = att.rawText.replace(/\s+/g, ' ').trim().slice(0, 260);
        if (!isSubstantiallyContained(baseEmailNorm, snippet)) {
          parts.push(`Contenido relevante: ${snippet}`);
        }
      }
      if (att.role === 'ESCRITO_CLIENTE' && af?.peticion && !isSubstantiallyContained(baseEmailNorm, af.peticion)) {
        parts.push(`Petición en adjunto: ${af.peticion.trim()}`);
      }
      if (att.role === 'ESCRITO_CLIENTE' && af?.pretensiones && !isSubstantiallyContained(baseEmailNorm, af.pretensiones)) {
        parts.push(`Pretensión en adjunto: ${af.pretensiones.trim()}`);
      }
    }

    if (att.failedPages.length > 0) {
      parts.push(`Páginas con error de lectura: ${att.failedPages.join(', ')}.`);
    }

    if (parts.length === 0) {
      parts.push('Información concordante con lo manifestado en el correo (sin duplicar).');
    }

    attachmentLines.push(
      `- [${att.fileName}] (${att.format}, ${att.pageCount || 1} pág., ${roleLabel}): ${parts.join(' ')}`
    );
  }

  if (attachmentLines.length > 0) {
    blocks.push(`B. INFORMACIÓN DE ADJUNTOS Y SOPORTES:\n${attachmentLines.join('\n')}`);
  }

  // Consolidated non-annex anchors (deduplicated across email + valid attachments)
  const relevantLines: string[] = [];
  const primaryDates = mergedFields.fechas.filter(d => !d.isAnnex);
  const primaryAmounts = mergedFields.valores.filter(v => !v.isAnnex);
  const primaryCus = mergedFields.cus.filter(c => !c.isAnnex);
  const primaryRefs = mergedFields.referencias.filter(r => !r.isAnnex);

  if (primaryDates.length > 0) {
    relevantLines.push(
      `Fechas relevantes: ${primaryDates
        .slice(0, 6)
        .map(d => `${d.value}${d.sourceFile ? ` [${d.sourceFile}, pág. ${d.page}]` : ''}`)
        .join('; ')}`
    );
  }
  if (primaryAmounts.length > 0) {
    relevantLines.push(
      `Valores relevantes: ${primaryAmounts
        .slice(0, 6)
        .map(v => `${v.value}${v.sourceFile ? ` [${v.sourceFile}, pág. ${v.page}]` : ''}`)
        .join('; ')}`
    );
  }
  if (mergedFields.tarjetaUltimos4.length > 0) {
    relevantLines.push(`Tarjeta (últimos 4 dígitos): ${mergedFields.tarjetaUltimos4.map(d => `****${d}`).join(', ')}`);
  }
  if (primaryCus.length > 0) {
    relevantLines.push(
      `CUS: ${primaryCus
        .slice(0, 4)
        .map(c => `${c.value}${c.sourceFile ? ` [${c.sourceFile}, pág. ${c.page}]` : ''}`)
        .join('; ')}`
    );
  }
  if (primaryRefs.length > 0) {
    relevantLines.push(
      `Referencias: ${primaryRefs
        .slice(0, 5)
        .map(r => `${r.value}${r.sourceFile ? ` [${r.sourceFile}, pág. ${r.page}]` : ''}`)
        .join('; ')}`
    );
  }
  if (mergedFields.entidadRelacionada.length > 0) {
    relevantLines.push(`Entidad relacionada: ${mergedFields.entidadRelacionada.join(', ')}`);
  }

  if (relevantLines.length > 0) {
    blocks.push(`DATOS RELEVANTES CONSOLIDADOS:\n${relevantLines.join('\n')}`);
  }

  // C. RELACIÓN ENTRE DOCUMENTOS (archivo origen + página + fragmento)
  if (allEvidences.length > 0) {
    const seenKeys = new Set<string>();
    const relLines: string[] = [];
    for (const ev of allEvidences) {
      const key = `${ev.sourceFile || 'Correo'}|${ev.page}|${ev.field}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      const excerpt = ev.excerpt.replace(/\s+/g, ' ').trim().slice(0, 120);
      relLines.push(
        `- ${ev.sourceFile || 'Correo electrónico'} · Página ${ev.page}${ev.section ? ` (${ev.section})` : ''}: "${excerpt}"`
      );
      if (relLines.length >= 8) break;
    }
    if (relLines.length > 0) {
      blocks.push(`C. RELACIÓN ENTRE DOCUMENTOS (EVIDENCIAS):\n${relLines.join('\n')}`);
    }
  }

  return blocks.join('\n\n').trim();
}
