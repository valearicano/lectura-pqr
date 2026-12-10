import {
  MotivoRevisionEstandar,
  OrigenClasificacion,
  PQRSAnalysis,
  SegundaValidacionOtrasInfo,
  TipoCasoSFC
} from '../types';
import { validateCatalogPair } from './catalog';
import {
  cleanTextForClassification,
  extractCleanEvidence,
  extractDeclaredCrmProduct,
  isSinContenidoParaClasificar,
  normalizeForPriority9
} from './textNormalizer';
import {
  detectConflictingCategories,
  extractCoreEvidence,
  extractPriorResponseOrAdvisorContext,
  hasNonFraudDesconoceOrConfirmedUnblock,
  hasVehicleCreditMention,
  isMigrationHistoricalBackgroundOnly,
  normalizeProductName,
  preprocessCrmDescription
} from './readingProtocol';

export {
  cleanTextForClassification,
  detectConflictingCategories,
  extractCleanEvidence,
  extractCoreEvidence,
  extractDeclaredCrmProduct,
  extractPriorResponseOrAdvisorContext,
  hasNonFraudDesconoceOrConfirmedUnblock,
  hasVehicleCreditMention,
  isMigrationHistoricalBackgroundOnly,
  isSinContenidoParaClasificar,
  normalizeForPriority9,
  normalizeProductName,
  preprocessCrmDescription
};

export function normalizeTipoCaso(raw?: unknown): TipoCasoSFC | undefined {
  if (typeof raw !== 'string') return undefined;
  const clean = raw
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  if (clean === 'solicitud' || clean === 'solicitudes') return 'Solicitud';
  if (clean === 'reclamo' || clean === 'reclamos') return 'Reclamo';
  return undefined;
}

/**
 * Classifies a case into Superfinanciera 'Solicitud' (ajustes no monetarios)
 * or 'Reclamo' (ajustes monetarios). Returns undefined when uncertain so the
 * case is routed to Revisión humana rather than forced.
 */
export function inferTipoCasoSFC(
  record: { descripcion_original?: string; resumen_original?: string },
  analysis?: Partial<PQRSAnalysis>
): TipoCasoSFC | undefined {
  const existing = normalizeTipoCaso(analysis?.tipo_caso);
  if (existing) return existing;

  const cat = String(analysis?.categoria_principal || analysis?.categoria || '')
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  const sub = String(analysis?.subcategoria || '')
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  const isInsufficient =
    cat === 'REVISION HUMANA' ||
    cat === 'INFORMACION INSUFICIENTE' ||
    analysis?.requiere_revision === true ||
    analysis?.requiere_revision_humana === 'SI' ||
    (typeof analysis?.confianza === 'number' && analysis.confianza < 70);

  if (isInsufficient) {
    return undefined;
  }

  const text = `${record.descripcion_original || ''} ${record.resumen_original || ''}`
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  if (text.trim().length < 10) {
    return undefined;
  }

  // SOLICITUD (ajustes no monetarios) — explicit commercial/administrative non-monetary cases
  const isCommercialManagementFee =
    (cat.includes('CUOTA') && cat.includes('MANEJO')) &&
    (sub.includes('EXONERACION') ||
      sub.includes('BENEFICIO') ||
      sub.includes('ACLARACION') ||
      text.includes('exonerac') ||
      text.includes('reconocimiento comercial') ||
      text.includes('beneficio comercial') ||
      text.includes('prometieron'));

  if (isCommercialManagementFee) {
    return 'Solicitud';
  }

  const isExplicitSolicitudCategory =
    cat === 'INFORMACION Y DOCUMENTOS' ||
    cat === 'CANALES DIGITALES' ||
    cat === 'ACTUALIZACION DE DATOS' ||
    cat === 'PRODUCTOS' ||
    cat === 'SERVICIO / ATENCION' ||
    (cat === 'GMF' && (sub.includes('MARCACION') || sub.includes('DESMARCACION'))) ||
    (cat === 'CDT' &&
      (sub.includes('CERTIFICADO') ||
        sub.includes('VISUALIZACION') ||
        sub.includes('APERTURA') ||
        sub.includes('CANCELACION') ||
        sub.includes('RENOVACION'))) ||
    (cat === 'TARJETAS' &&
      (sub.includes('DIFERIDOS') ||
        sub.includes('PLASTICO') ||
        sub.includes('CUPO') ||
        sub.includes('MILLAS'))) ||
    (cat === 'CREDITOS / CARTERA' &&
      (sub.includes('REAPLICACIONES') ||
        sub.includes('ENDOSO') ||
        sub.includes('CAMBIO DE FECHA') ||
        sub.includes('HISTORICO DE PAGO') ||
        sub.includes('PLAN DE PAGOS') ||
        sub.includes('TITULARES') ||
        sub.includes('ESTADO DE OBLIGACION')));

  // RECLAMO (ajustes monetarios) — disputed charges, double billing, refunds, undue debits, GT5, credit balances
  const hasMonetaryDisputeSignal =
    cat === 'GT5' ||
    cat === 'FRAUDES' ||
    cat === 'HONORARIOS Y GASTOS DE COBRANZA' ||
    (cat === 'GMF' && (sub.includes('DEVOLUCION') || sub.includes('COBRO'))) ||
    (cat === 'CREDITOS / CARTERA' && sub.includes('REVERSION')) ||
    (cat === 'CUOTAS DE MANEJO' &&
      (sub.includes('DUPLICADO') ||
        sub.includes('POSTERIOR A CANCELACION') ||
        sub.includes('NO RECONOCIDO') ||
        sub.includes('DEVOLUCION'))) ||
    (cat === 'SEGUROS' &&
      (text.includes('no autoriz') ||
        text.includes('descontando') ||
        text.includes('devolucion') ||
        text.includes('reintegro'))) ||
    text.includes('cobro doble') ||
    text.includes('cobro duplicado') ||
    text.includes('doble cobro') ||
    text.includes('cobro de mas') ||
    text.includes('cobraron de mas') ||
    text.includes('descuento indebido') ||
    text.includes('cobro indebido') ||
    text.includes('recobro') ||
    text.includes('saldo a favor') ||
    text.includes('saldos a favor') ||
    text.includes('ajuste a cuenta') ||
    text.includes('cargo cuenta dia') ||
    text.includes('devolucion del dinero') ||
    text.includes('devuelvan el dinero') ||
    text.includes('reversion inmediata') ||
    text.includes('reintegro') ||
    text.includes('fue debitado') ||
    text.includes('no reconoce una compra') ||
    text.includes('no reconozco') ||
    text.includes('intereses de mora') ||
    text.includes('injustificado');

  if (hasMonetaryDisputeSignal && !isExplicitSolicitudCategory) {
    return 'Reclamo';
  }

  if (isExplicitSolicitudCategory) {
    return 'Solicitud';
  }

  // Remaining monetary vs non-monetary heuristics for general categories (PSE, PAGOS / ABONOS, COMISIONES, etc.)
  const hasSolicitudSignal =
    text.includes('certificado') ||
    text.includes('paz y salvo') ||
    text.includes('consulta') ||
    text.includes('informacion') ||
    text.includes('reaplicacion') ||
    text.includes('reaplicar') ||
    text.includes('diferido') ||
    text.includes('rediferir') ||
    text.includes('pago extraordinario') ||
    text.includes('abono extraordinario') ||
    text.includes('marcacion') ||
    text.includes('exenta') ||
    text.includes('felicitar') ||
    text.includes('agradecer') ||
    text.includes('copia del contrato') ||
    text.includes('extracto') ||
    text.includes('validar la aplicacion') ||
    text.includes('aplicacion del pago') ||
    text.includes('comision');

  if (hasSolicitudSignal) {
    return 'Solicitud';
  }

  if (
    cat === 'COMISIONES Y COBROS' ||
    cat === 'CUOTAS DE MANEJO' ||
    cat === 'CONDICIONES' ||
    cat === 'SEGUROS' ||
    cat === 'PSE'
  ) {
    return 'Reclamo';
  }

  return 'Solicitud';
}

/**
 * Single source of truth for whether a deterministic classification matched an explicit business rule
 * (and therefore does NOT need a Gemini call).
 */
export function hasExplicitClassificationRule(
  classification: Pick<PQRClassificationResult, 'categoria_principal' | 'subcategoria'>
): boolean {
  return (
    classification.categoria_principal === 'FRAUDES' ||
    classification.categoria_principal === 'PSE' ||
    classification.categoria_principal === 'CDT' ||
    classification.categoria_principal === 'GT5' ||
    classification.categoria_principal === 'GMF' ||
    classification.categoria_principal === 'CUOTAS DE MANEJO' ||
    classification.categoria_principal === 'CUOTA DE MANEJO' ||
    classification.categoria_principal === 'HONORARIOS Y GASTOS DE COBRANZA' ||
    (classification.categoria_principal === 'PRODUCTOS' &&
      (classification.subcategoria === 'CANCELACIÓN DE PRODUCTOS' ||
        classification.subcategoria === 'ACTIVACIÓN DE PRODUCTOS')) ||
    classification.categoria_principal === 'CONDICIONES' ||
    classification.categoria_principal === 'CRÉDITOS / CARTERA' ||
    classification.categoria_principal === 'SEGUROS' ||
    classification.categoria_principal === 'EMBARGOS' ||
    classification.categoria_principal === 'TARJETAS' ||
    classification.categoria_principal === 'PAGOS / ABONOS' ||
    classification.categoria_principal === 'COMISIONES Y COBROS' ||
    classification.categoria_principal === 'INFORMACIÓN Y DOCUMENTOS' ||
    classification.categoria_principal === 'ACTUALIZACIÓN DE DATOS' ||
    classification.categoria_principal === 'REVISIÓN HUMANA'
  );
}

/**
 * Single canonical source of truth for human review routing.
 * Shared across Resumen (DashboardView), Revisión humana tray (RevisionHumanaView),
 * Navbar badge, UploadView completion summary, ExpedientesView, and Excel REQUIERE REVISIÓN column.
 */
export function requiresHumanReview(
  analisis?: Partial<PQRSAnalysis>,
  record?: { descripcion_original?: string; resumen_original?: string }
): boolean {
  if (!analisis) return false;

  if (
    analisis.estado_revision === 'APROBADO' ||
    analisis.estado_revision === 'AJUSTADO' ||
    analisis.estado_revision === 'MODIFICADO'
  ) {
    return false;
  }

  const cat = analisis.categoria_principal || analisis.categoria || '';
  if (
    analisis.requiere_revision === true ||
    analisis.requiere_revision_humana === 'SI' ||
    analisis.requiere_revision_humana === true ||
    cat === 'REVISIÓN HUMANA' ||
    cat === 'INFORMACIÓN INSUFICIENTE' ||
    (typeof analisis.confianza === 'number' && analisis.confianza < 70)
  ) {
    return true;
  }

  const resolvedTipoCaso =
    normalizeTipoCaso(analisis.tipo_caso) ??
    (record ? inferTipoCasoSFC(record, analisis) : undefined);

  if (record && !resolvedTipoCaso) {
    return true;
  }

  if (!record && 'tipo_caso' in analisis && !analisis.tipo_caso) {
    return true;
  }

  return false;
}

export function recordRequiresHumanReview(record: {
  descripcion_original?: string;
  resumen_original?: string;
  analisis?: PQRSAnalysis;
}): boolean {
  return requiresHumanReview(record.analisis, record);
}

/**
 * Single canonical source of truth for the standardized "Motivo de revisión" value.
 * Returns '' when the case does not require human review; otherwise returns strictly one of:
 * - "Sin contenido (revisar adjunto o CRM)"
 * - "Producto ambiguo"
 * - "Fuera de catálogo"
 * - "Baja confianza"
 */
export function getMotivoRevision(
  analisis?: Partial<PQRSAnalysis>,
  record?: { descripcion_original?: string; resumen_original?: string }
): MotivoRevisionEstandar | '' {
  if (!analisis || !requiresHumanReview(analisis, record)) {
    return '';
  }

  if (
    analisis.motivo_revision_estandar === 'Sin contenido (revisar adjunto o CRM)' ||
    analisis.motivo_revision_estandar === 'Producto ambiguo' ||
    analisis.motivo_revision_estandar === 'Fuera de catálogo' ||
    analisis.motivo_revision_estandar === 'Baja confianza'
  ) {
    return analisis.motivo_revision_estandar;
  }

  const cat = String(analisis.categoria_principal || analisis.categoria || '').toUpperCase();
  const sub = String(analisis.subcategoria || '').toUpperCase();
  const motivo = String(analisis.motivo_de_revision || '').toLowerCase();

  if (
    motivo.includes('ambigüedad de producto') ||
    motivo.includes('ambiguedad de producto') ||
    motivo.includes('ambigüedad entre tarjeta') ||
    motivo.includes('ambiguedad entre tarjeta') ||
    motivo.includes('tarjeta de crédito como de crédito/cartera') ||
    motivo.includes('tarjeta de credito como de credito/cartera') ||
    motivo.includes('tarjeta de crédito y cartera') ||
    motivo.includes('tarjeta de credito y cartera') ||
    motivo.includes('producto ambiguo')
  ) {
    return 'Producto ambiguo';
  }

  if (
    (record?.descripcion_original !== undefined && isSinContenidoParaClasificar(record.descripcion_original)) ||
    cat === 'INFORMACIÓN INSUFICIENTE' ||
    (cat === 'REVISIÓN HUMANA' &&
      sub === 'INFORMACIÓN INSUFICIENTE' &&
      (motivo.includes('vacía') ||
        motivo.includes('vacia') ||
        motivo.includes('menos de 20 caracteres') ||
        motivo.includes('menos de 4 palabras') ||
        motivo.includes('adjunto') ||
        motivo.includes('anexo') ||
        motivo.includes('sin contenido') ||
        motivo.includes('únicamente menciona') ||
        motivo.includes('unicamente menciona') ||
        motivo.includes('no contiene detalles suficientes')))
  ) {
    return 'Sin contenido (revisar adjunto o CRM)';
  }

  if (
    cat === 'OTRAS' ||
    motivo.includes('fuera de catálogo') ||
    motivo.includes('fuera de catalogo') ||
    motivo.includes('otras / casos atípicos')
  ) {
    return 'Fuera de catálogo';
  }

  return 'Baja confianza';
}

export function isSinContenidoReview(record: {
  descripcion_original?: string;
  resumen_original?: string;
  analisis?: PQRSAnalysis;
}): boolean {
  return (
    recordRequiresHumanReview(record) &&
    getMotivoRevision(record.analisis, record) === 'Sin contenido (revisar adjunto o CRM)'
  );
}

export function requiresDecisionReview(record: {
  descripcion_original?: string;
  resumen_original?: string;
  analisis?: PQRSAnalysis;
}): boolean {
  return recordRequiresHumanReview(record) && !isSinContenidoReview(record);
}

export interface PQRInputRecord {
  numero_expediente: string;
  descripcion_original: string;
  resumen_original?: string;
  submotivo_original?: string;
  producto_original?: string;
  tipo_origen?: string;
  fecha_radicacion?: string;
  fecha_compromiso?: string;
  columnas_adicionales?: Record<string, any>;
}

export interface PQRClassificationResult {
  expediente: string;
  categoria_principal: string;
  subcategoria: string;
  tipo_caso?: TipoCasoSFC;
  resumen_requerimiento: string; // Max 20 words
  intencion_cliente: string;
  confianza: number;
  requiere_revision_humana: boolean;
  motivo_de_revision?: string;
  motivo_revision_estandar?: MotivoRevisionEstandar;
  existe_inconsistencia?: 'SI' | 'NO';
  motivo_inconsistencia?: string;
  producto_detectado: string;
  problema_principal: string;
  solicitud_cliente: string;
  evidencia_textual: string;
  propuesta_respuesta?: string;
  motivo_permanencia_otras?: string;
  origen_clasificacion?: OrigenClasificacion;
  segunda_validacion_otras?: SegundaValidacionOtrasInfo;
}

const ATTACHMENT_FILLER_TOKENS = new Set([
  'buenos', 'buenas', 'dias', 'tardes', 'noches', 'cordial', 'saludo', 'saludos',
  'estimados', 'senores', 'por', 'favor', 'gracias', 'atentamente', 'hola',
  'se', 'el', 'la', 'los', 'las', 'un', 'una', 'unos', 'unas', 'de', 'del',
  'en', 'para', 'con', 'su', 'sus', 'mi', 'mis', 'y', 'o', 'a', 'al', 'que',
  'este', 'esta', 'estos', 'estas', 'adjunto', 'adjunta', 'adjuntos', 'adjuntas',
  'anexo', 'anexa', 'anexos', 'anexas', 'remito', 'remite', 'envio', 'envia',
  'ver', 'revisar', 'revision', 'correo', 'email', 'mail', 'anterior', 'mensaje',
  'soporte', 'soportes', 'documento', 'documentos', 'archivo', 'archivos',
  'comprobante', 'comprobantes', 'segun', 'pdf', 'imagen', 'foto', 'pantallazo',
  'captura', 'relacionado', 'correspondiente', 'informacion', 'caso', 'solicitud',
  'tramite', 'radicado', 'respuesta', 'banco', 'aqui', 'aca', 'ahi', 'copia', 'anexado',
  'derecho', 'peticion', 'oficio', 'carta', 'escrito', 'memorial', 'requerimiento',
  'cliente', 'usuario', 'titular', 'presente', 'siguientes', 'detalle', 'detalles'
]);

const SUBSTANTIVE_BANKING_PATTERN =
  /\b(pago|pague|pagos|abono|abone|cobro|cobros|cobraron|comision|interes|intereses|cuota|cuotas|fraude|reconozco|reconoce|desconozco|robo|robaron|hurto|suplant|clon|cancel|activ|bloque|desbloque|reposic|cupo|avance|diferid|redifer|extracto|paz|certificad|cdt|pse|gmf|4x1000|seguro|poliza|embargo|desembargo|transfer|cajero|clave|token|app|portal|actualiz|demora|saldo|movimiento|compra|comercio|datafono|revers|devolucion|reintegro|credito|leasing|libranza|hipotec|milla|latam|no\s+encuentro|antiguo|correspondencia)\b/i;

/**
 * Detects messages that only refer to an attachment, support file, "se adjunta derecho de petición",
 * or previous email without stating any concrete product issue or banking request.
 */
export function isAttachmentWithoutContext(rawText: string): boolean {
  const prep = preprocessCrmDescription(rawText || '');
  const source = prep.cleanedText || rawText || '';
  const normalized = source
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!normalized) return false;

  const hasAttachmentCue =
    /\badjunt[oa]s?\b/i.test(normalized) ||
    /\banex[oa]s?\b/i.test(normalized) ||
    /\bse\s+anexa\b/i.test(normalized) ||
    /\bse\s+adjunta\b/i.test(normalized) ||
    /\bver\s+(el\s+|los\s+)?(correo|anexo|adjunto|documento|archivo|pdf)\b/i.test(normalized) ||
    /\bcorreo\s+anterior\b/i.test(normalized) ||
    /\bremit[oe]\s+(el\s+|los\s+)?(soporte|documento|archivo|comprobante|anexo|derecho\s+de\s+peticion)/i.test(normalized) ||
    /\benvi[oa]\s+(el\s+|los\s+)?(soporte|documento|archivo|comprobante|anexo|derecho\s+de\s+peticion)/i.test(normalized) ||
    /\bsegun\s+(el\s+|la\s+)?(documento|archivo|correo|soporte|anexo|adjunto)/i.test(normalized);

  if (!hasAttachmentCue) return false;
  const normalizedWithoutSinEmbargo = stripGrammaticalSinEmbargoForEval(normalized);
  if (SUBSTANTIVE_BANKING_PATTERN.test(normalizedWithoutSinEmbargo)) return false;

  const tokens = normalizedWithoutSinEmbargo
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(t => t.length > 1 && !ATTACHMENT_FILLER_TOKENS.has(t));

  return tokens.length <= 1;
}

/**
 * Strips grammatical adversative connectors containing "embargo" ("sin embargo",
 * "sin embargo,", "sin embargo que", "y sin embargo", "pero sin embargo", even across
 * multiple spaces, line breaks or punctuation) ONLY on a local evaluation copy.
 * Never mutates the original text used for other rules or textual evidence.
 */
function stripGrammaticalSinEmbargoForEval(text: string): string {
  const folded = String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!folded) return '';

  return folded
    .replace(/\b(?:(?:pero|y)\s+)?sin[\s,;:\-]+embargo(?:\s+que)?\b/gi, ' ')
    .replace(/\b(?:no\s+obstante|a\s+pesar\s+de\s+lo\s+anterior)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Validates whether a text contains REAL contextual evidence of a financial or judicial
 * embargo / desembargo measure (account/funds seizure, judicial order, lifting or release
 * of seized resources).
 *
 * Strictly rejects:
 * - Grammatical connectors ("sin embargo", "sin embargo,", "sin embargo que", "y sin embargo",
 *   "pero sin embargo", "no obstante", "a pesar de lo anterior") without real embargo evidence.
 * - Bare occurrences of "embargo", "retención", "bloqueo", or "juzgado" without embargo context.
 * - Operational/security blocks or retentions (card block, user/channel block, security hold,
 *   pending payment, pledged vehicle / prenda) without an actual embargo measure.
 */
export function isValidEmbargoContext(text: string): boolean {
  const cleaned = stripGrammaticalSinEmbargoForEval(text);
  if (!cleaned) return false;

  // 1. Unambiguous desembargo terms
  if (/\bdesembarg(?:o|os|ar|ado|ada|ados|adas|aron|uen|ue)\b/i.test(cleaned)) {
    return true;
  }

  // 2. Explicit lifting / termination / cancellation / release / refund of an embargo measure
  const hasExplicitReleaseOfEmbargo =
    /\b(?:levantar|levantamiento|terminacion|terminar|cancelacion|cancelar|anulacion|anular|revocatoria|revocar|retirar|retiro|liberar|liberacion|desbloquear|desbloqueo|reintegro|reintegrar|devolucion|devolver)\s+(?:de\s+|del\s+|de\s+la\s+|de\s+los\s+|de\s+las\s+|el\s+|la\s+|los\s+|las\s+|un\s+|una\s+|por\s+)?(?:(?:medida\s+(?:cautelar\s+)?|orden\s+(?:judicial\s+)?)de\s+)?embarg(?:o|os|ado|ada|ados|adas)\b/i.test(
      cleaned
    ) ||
    /\b(?:recursos|fondos|dineros?|saldos?|cuentas?|productos?)\s+(?:se\s+encuentran\s+|estan\s+|fueron\s+)?embargad[oa]s?\b/i.test(
      cleaned
    ) ||
    /\b(?:liberar|liberacion|desbloqueo|desbloquear|reintegro|devolucion)\s+(?:de\s+)?(?:los\s+|las\s+|el\s+|la\s+|mis\s+|sus\s+)?(?:recursos|fondos|dineros?|saldos?|cuentas?|productos?)\s+(?:afectad[oa]s?\s+por|retenid[oa]s?\s+por|bloquead[oa]s?\s+por|inmovilizad[oa]s?\s+por|tras|despues\s+de|luego\s+de|por)\s+(?:un\s+|una\s+|el\s+|la\s+)?(?:embarg\w*|desembarg\w*|medida\s+cautelar)\b/i.test(
      cleaned
    );

  if (hasExplicitReleaseOfEmbargo) {
    return true;
  }

  // 3. Explicit qualified embargo / judicial seizure phrases
  const hasExplicitQualifiedEmbargo =
    /\bembarg(?:o|os)\s+(?:judicial|bancario|financiero|preventivo|ejecutivo|coactivo|cautelar|aplicado|aplicados|vigente|vigentes|activo|activos|registrado|ordenado|decretado|(?:sobre|de|a|en)\s+(?:la\s+|las\s+|el\s+|los\s+|mi\s+|mis\s+|su\s+|sus\s+)?(?:cuenta|cuentas|ahorros|corriente|nomina|salario|recursos|fondos|dinero|dineros|saldo|saldos|producto|productos|bienes|cdt))\b/i.test(
      cleaned
    ) ||
    /\b(?:orden|oficio|auto|providencia|mandamiento|decreto|resolucion|medida(?:\s+cautelar)?|proceso|diligencia|notificacion|comunicacion|concepto)\s+(?:judicial\s+)?(?:de\s+|por\s+|sobre\s+)?(?:un\s+|una\s+|el\s+|la\s+)?embarg(?:o|os)\b/i.test(
      cleaned
    ) ||
    /\b(?:aplicacion|aplicar|aplico|aplicaron|retencion|retenido|retenida|retenidos|retenidas|retuvieron|descuento|descontado|descontaron|debito|debitado|inmovilizacion|inmovilizado|inmovilizados|bloqueo|bloqueado|bloqueada|afectacion|afectado|congelamiento|congelado)\s+(?:de\s+)?(?:(?:los\s+|las\s+|el\s+|la\s+|mi\s+|mis\s+|su\s+|sus\s+)?(?:dinero|dineros|recursos|fondos|saldo|saldos|cuenta|cuentas|producto|productos|nomina)\s+)?(?:realizada\s+|efectuada\s+|aplicada\s+|generada\s+)?(?:por\s+(?:concepto\s+de\s+|orden\s+de\s+|motivo\s+de\s+)?|de\s+|del\s+|debido\s+a\s+(?:un\s+|una\s+)?|a\s+causa\s+de\s+(?:un\s+|una\s+)?)(?:un\s+|una\s+|el\s+|la\s+)?(?:orden\s+(?:judicial\s+)?de\s+|medida\s+(?:cautelar\s+)?de\s+)?embarg(?:o|os)\b/i.test(
      cleaned
    );

  if (hasExplicitQualifiedEmbargo) {
    return true;
  }

  // 4. Medida cautelar with banking/funds/judicial context (excluding prenda/pignorado)
  const hasFinancialOrJudicialContext =
    /\b(?:cuenta|cuentas|ahorros|corriente|recursos|fondos|dineros?|saldos?|nomina|salario|cdt|productos?\s+(?:bancarios?|financieros?)|banco|entidad\s+financiera|deposito)\b/i.test(
      cleaned
    ) ||
    /\b(?:judicial|juzgado|juez|autoridad|oficio|orden|medida\s+cautelar|coactivo|dian|hacienda|secretaria|transito|movilidad|alcaldia|municipio|ejecutivo|mandamiento|providencia)\b/i.test(
      cleaned
    ) ||
    /\b(?:retencion|retenid[oa]s?|retuvieron|bloqueo|bloquead[oa]s?|desbloqueo|desbloquear|inmoviliz\w*|congel\w*|descuento|descontad[oa]s?|descontaron|levantar|levantamiento|liberar|liberacion|terminacion|cancelacion|reintegro|aplicacion|aplicad[oa]s?|aplicaron)\b/i.test(
      cleaned
    );

  if (/\bmedidas?\s+cautelares?\b/i.test(cleaned) && hasFinancialOrJudicialContext) {
    return true;
  }

  // 5. General embargo/embargado mention ONLY when backed by real financial, judicial, or seizure/release context
  // (never on bare word "embargo" alone)
  const hasEmbargoLexeme = /\bembarg(?:o|os|ado|ada|ados|adas|aron|ar)\b/i.test(cleaned);
  if (hasEmbargoLexeme && hasFinancialOrJudicialContext) {
    return true;
  }

  return false;
}

/**
 * Determines whether a validated embargo context corresponds specifically to DESEMBARGO
 * (lifting, release, unblocking, cancellation, termination, or refund after lifting).
 */
export function isDesembargoContext(text: string): boolean {
  const cleaned = stripGrammaticalSinEmbargoForEval(text);
  if (!cleaned) return false;

  return (
    /\bdesembarg(?:o|os|ar|ado|ada|ados|adas|aron|uen|ue)\b/i.test(cleaned) ||
    /\b(?:levantar|levantamiento|terminacion|terminar|cancelacion|cancelar|anulacion|anular|revocatoria|revocar|retirar|retiro)\s+(?:de\s+|del\s+|de\s+la\s+|de\s+los\s+|de\s+las\s+|el\s+|la\s+|los\s+|las\s+|un\s+|una\s+)?(?:(?:medida\s+(?:cautelar\s+)?|orden\s+(?:judicial\s+)?)de\s+)?(?:embarg\w*|medida\s+cautelar)\b/i.test(
      cleaned
    ) ||
    /\b(?:liberar|liberacion|se\s+liberen|liberen|desbloqueo|desbloquear|reintegro|reintegrar|devolucion)\s+(?:de\s+)?(?:los\s+|las\s+|el\s+|la\s+|mis\s+|sus\s+)?(?:recursos|fondos|dineros?|saldos?|cuentas?|productos?)\b/i.test(
      cleaned
    )
  );
}

/**
 * Builds concrete, text-grounded OTRAS traceability fields without generic placeholders
 * or invented facts, explicitly differentiating genuinely atypical requests from
 * narratives that cannot be interpreted with certainty due to missing product/operation.
 */
export function buildConcreteOtrasReason(
  rawText: string,
  detectedProduct = 'NO ESPECIFICADO'
): {
  problema: string;
  resumen: string;
  motivo: string;
  esNoInterpretable: boolean;
  motivoRevision?: string;
} {
  const cleaned = String(rawText || '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  const normalized = cleaned
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  const excerpt =
    cleaned.length > 140
      ? `${cleaned.slice(0, 137).replace(/\s+\S*$/, '')}...`
      : cleaned;
  const shortExcerpt =
    cleaned.length > 85
      ? `${cleaned.slice(0, 82).replace(/\s+\S*$/, '')}...`
      : cleaned;
  const normalizedProduct = String(detectedProduct || '').trim().toUpperCase();
  const noProductDetected =
    !normalizedProduct ||
    normalizedProduct === 'NO ESPECIFICADO' ||
    normalizedProduct === 'NO IDENTIFICADO' ||
    normalizedProduct === 'DESCONOCIDO' ||
    normalizedProduct === 'NINGUNO' ||
    normalizedProduct === 'N/A';

  const prodSuffix = !noProductDetected
    ? ` (producto mencionado: ${detectedProduct})`
    : '';

  const hasConcreteExternalTopic =
    normalized.includes('patrocini') ||
    normalized.includes('patrocinar') ||
    normalized.includes('convenio') ||
    normalized.includes('alianza') ||
    normalized.includes('donacion') ||
    normalized.includes('junta comunal') ||
    normalized.includes('olimpiadas') ||
    normalized.includes('festival') ||
    normalized.includes('torneo') ||
    normalized.includes('evento') ||
    normalized.includes('colegio') ||
    normalized.includes('universidad') ||
    normalized.includes('fundacion') ||
    normalized.includes('proveedor') ||
    normalized.includes('licitacion') ||
    normalized.includes('hoja de vida') ||
    normalized.includes('vacante') ||
    normalized.includes('empleo') ||
    normalized.includes('pasantia') ||
    normalized.includes('arrendamiento') ||
    normalized.includes('publicidad');

  const hasVagueUninterpretablePattern =
    normalized.includes('inconveniente pendiente') ||
    normalized.includes('no estoy de acuerdo con lo que me dijeron') ||
    normalized.includes('revisando mi caso') ||
    normalized.includes('revisen mi caso') ||
    normalized.includes('revision de mi caso') ||
    normalized.includes('necesito solucion urgente') ||
    normalized.includes('necesito una solucion urgente') ||
    normalized.includes('tengo un problema') ||
    normalized.includes('tengo una situacion') ||
    normalized.includes('ayuda con mi caso') ||
    normalized.includes('necesito ayuda urgente') ||
    normalized.includes('no me solucionaron') ||
    normalized.includes('quiero saber que paso');

  const VAGUE_STOPWORDS = new Set([
    'de', 'la', 'el', 'en', 'y', 'a', 'los', 'las', 'del', 'se', 'por', 'con', 'para',
    'un', 'una', 'que', 'es', 'mi', 'me', 'su', 'sus', 'no', 'al', 'lo', 'como', 'mas',
    'pero', 'ya', 'si', 'fue', 'son', 'esta', 'este', 'esto', 'muy', 'sin', 'sobre',
    'favor', 'porfavor', 'buenos', 'dias', 'buenas', 'tardes', 'noches', 'hola', 'cordial',
    'saludo', 'solicito', 'comedidamente', 'colaboren', 'necesito', 'quiero', 'tengo',
    'desde', 'hace', 'porque', 'cuando', 'donde', 'quien', 'caso', 'urgente', 'gracias',
    'semana', 'pasada', 'ayer', 'hoy', 'solucion', 'revisar', 'revisando', 'ayuda',
    'inconveniente', 'problema', 'situacion', 'pendiente', 'telefono', 'dijeron', 'acuerdo'
  ]);
  const substantiveTokens = normalized
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(t => t.length > 2 && !VAGUE_STOPWORDS.has(t));

  const esNoInterpretable =
    noProductDetected &&
    !hasConcreteExternalTopic &&
    (hasVagueUninterpretablePattern || substantiveTokens.length < 3);

  if (esNoInterpretable) {
    const motivoRevision =
      'No fue posible interpretar el expediente con certeza: el relato no precisa producto bancario, operación ni hecho concreto asignable al catálogo vigente.';
    return {
      esNoInterpretable: true,
      problema:
        'Caso no interpretable con certeza: falta identificar producto, hecho u operación concreta',
      resumen: shortExcerpt
        ? `Relato sin producto ni operación identificable: "${shortExcerpt}"`
        : 'Relato sin producto ni operación identificable para asignar categoría.',
      motivo: excerpt
        ? `Caso no interpretable con certeza (sin producto ni operación concreta identificable en el relato); evidencia original conservada: "${excerpt}".`
        : 'Caso no interpretable con certeza: no se identifica producto, hecho ni acción asignable al catálogo vigente.',
      motivoRevision
    };
  }

  const blockingElement = hasConcreteExternalTopic
    ? 'corresponde a una gestión externa o institucional fuera del catálogo operativo bancario'
    : `el hecho expuesto${prodSuffix} no corresponde a ninguna categoría ni subcategoría operativa del catálogo vigente`;

  return {
    esNoInterpretable: false,
    problema: shortExcerpt
      ? `Caso atípico fuera del catálogo bancario: ${shortExcerpt}`
      : 'Caso atípico sin correspondencia en categorías operativas del catálogo vigente',
    resumen: generateConciseSummary(
      cleaned,
      'OTRAS',
      'CASOS ATÍPICOS',
      detectedProduct,
      shortExcerpt || 'Caso atípico fuera de las categorías operativas del catálogo vigente.'
    ),
    motivo: excerpt
      ? `Caso genuinamente atípico: ${blockingElement}; el cliente expone: "${excerpt}".`
      : `Caso genuinamente atípico: ${blockingElement}.`
  };
}

export const ETIQUETA_MENCIONA_ITAU = 'Menciona Itaú';

/**
 * Informational-only tag detector: checks whether the customer description
 * mentions "Itaú" or "Itau". Never alters category, product, confidence or review.
 */
export function detectMencionaItau(descripcion?: string): boolean {
  if (!descripcion || typeof descripcion !== 'string') return false;
  const clean = descripcion
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  return /\bitau\b/i.test(clean);
}

export function getInformationalTags(descripcion?: string): string[] {
  return detectMencionaItau(descripcion) ? [ETIQUETA_MENCIONA_ITAU] : [];
}

/**
 * Detects whether the detailed description corresponds to an unapplied, unreflected,
 * pending, partial, rejected, delayed, unexpectedly reversed payment, transfer to an obligation
 * not credited, or missing payment receipt (strictly excluding commerce refunds, cashback,
 * payroll non-deductions, and pure informational queries).
 */
export function isPaymentUnappliedIssue(rawText: string): boolean {
  if (!rawText || rawText.trim().length === 0) return false;
  const lower = rawText.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

  // Explicit exclusions: commerce refunds/reversals, cashback, payroll deduction NOT performed, pure informational queries
  const isExcludedFromUnappliedPayment =
    lower.includes('devolucion de compra') ||
    lower.includes('reversion de compra') ||
    lower.includes('reembolso') ||
    lower.includes('cashback') ||
    lower.includes('no me descontaron') ||
    lower.includes('no me realizaron el descuento') ||
    lower.includes('no se realizo el descuento') ||
    lower.includes('descuento no realizado') ||
    lower.includes('no se desconto') ||
    lower.includes('canales disponibles para pagar') ||
    lower.includes('canales para pagar') ||
    lower.includes('donde puedo pagar') ||
    lower.includes('como puedo pagar') ||
    lower.includes('valor del pago minimo');

  if (isExcludedFromUnappliedPayment) {
    return false;
  }

  // Exclude recurring amortization complaints ("todo mi pago se va a intereses / hábito de pago")
  const isHabitoAmortizacion =
    lower.includes('todo mi pago se esta yendo a intereses') ||
    lower.includes('todo se va a intereses') ||
    lower.includes('todo se aplica a intereses') ||
    lower.includes('habito de pago') ||
    lower.includes('distribucion de mis cuotas') ||
    lower.includes('estoy pagando y debo lo mismo') ||
    lower.includes('pago mensualmente pero la deuda sigue igual');

  if (isHabitoAmortizacion) {
    return false;
  }

  // 1. Where are my payments / where is the payment
  if (
    lower.includes('donde esta el pago') ||
    lower.includes('donde estan los pagos') ||
    lower.includes('donde esta mi pago') ||
    lower.includes('donde estan mis pagos') ||
    lower.includes('que paso con el pago') ||
    lower.includes('que paso con mi pago') ||
    lower.includes('donde quedaron los pagos') ||
    lower.includes('donde quedo el pago')
  ) {
    return true;
  }

  // 2. Unreflected payments ("no veo el pago", "no veo mis pagos", "no se refleja", "no aparece reflejado", etc.)
  const hasPaymentWord =
    lower.includes('pago') ||
    lower.includes('pagos') ||
    lower.includes('pague') ||
    lower.includes('pagado') ||
    lower.includes('abono') ||
    lower.includes('abonos') ||
    lower.includes('abone') ||
    lower.includes('prepago') ||
    lower.includes('canon') ||
    lower.includes('canones') ||
    lower.includes('cuota') ||
    lower.includes('transferencia') ||
    lower.includes('transferi') ||
    lower.includes('consignacion') ||
    lower.includes('consigne') ||
    lower.includes('debito') ||
    lower.includes('debitado') ||
    lower.includes('debitaron') ||
    lower.includes('devitado') ||
    lower.includes('descontaron') ||
    lower.includes('descontado') ||
    lower.includes('descuento');

  const hasNotReflected =
    lower.includes('no veo el pago') ||
    lower.includes('no veo mis pagos') ||
    lower.includes('no veo los pagos') ||
    lower.includes('no veo reflejado') ||
    lower.includes('no se ve reflejado') ||
    lower.includes('no se ve reflejada') ||
    lower.includes('no esta reflejado') ||
    lower.includes('no esta reflejada') ||
    lower.includes('no se refleja') ||
    lower.includes('no se reflejo') ||
    lower.includes('sin reflejar') ||
    lower.includes('pendiente de reflejar') ||
    lower.includes('no aparece reflejado') ||
    lower.includes('no aparece reflejada') ||
    lower.includes('no aparece el pago') ||
    lower.includes('no aparecen los pagos') ||
    lower.includes('no aparece en el saldo') ||
    lower.includes('no aparece en mi tarjeta') ||
    lower.includes('no aparece en la tarjeta') ||
    lower.includes('no aparece en el credito') ||
    lower.includes('no aparece en la obligacion') ||
    lower.includes('no aparece en mi obligacion') ||
    lower.includes('no aparece en el cupo') ||
    lower.includes('no aparece abonada') ||
    lower.includes('no aparece abonado') ||
    lower.includes('no aparece abonadas') ||
    lower.includes('no aparece acreditado') ||
    lower.includes('no aparece acreditada') ||
    lower.includes('no ha sido acreditado') ||
    lower.includes('no ha sido acreditada') ||
    lower.includes('no fue acreditado') ||
    lower.includes('no fue acreditada') ||
    lower.includes('no se acredito') ||
    lower.includes('no fue reconocido') ||
    lower.includes('no fue reconocida') ||
    lower.includes('no fueron reconocidos') ||
    lower.includes('no fue tenido en cuenta') ||
    lower.includes('no fue tenida en cuenta') ||
    lower.includes('no fue considerado') ||
    lower.includes('no fue considerada') ||
    lower.includes('no ha ingresado') ||
    lower.includes('no ingresa el pago') ||
    lower.includes('aun no aparece') ||
    lower.includes('todavia no aparece') ||
    lower.includes('sigue sin aparecer') ||
    lower.includes('no se ve el abono');

  if (hasPaymentWord && hasNotReflected) {
    return true;
  }

  // 3. Not applied / pending application
  const hasNotApplied =
    lower.includes('no se ha aplicado') ||
    lower.includes('no ha sido aplicado') ||
    lower.includes('no ha sido aplicada') ||
    lower.includes('no fue aplicado') ||
    lower.includes('no fue aplicada') ||
    lower.includes('no se aplico') ||
    lower.includes('no aparece aplicado') ||
    lower.includes('no aparece aplicada') ||
    lower.includes('no esta aplicado') ||
    lower.includes('no esta aplicada') ||
    lower.includes('no aplicado') ||
    lower.includes('no aplicada') ||
    lower.includes('sin aplicar') ||
    lower.includes('pendiente de aplicacion') ||
    lower.includes('pendiente de aplicar') ||
    lower.includes('sigue pendiente de aplicacion') ||
    lower.includes('falta aplicar') ||
    lower.includes('no aplicaron el pago') ||
    lower.includes('no abonaron el pago') ||
    lower.includes('aplicar el pago') ||
    lower.includes('solicito aplicar') ||
    lower.includes('solicitando aplicar') ||
    lower.includes('aplicacion de pago') ||
    lower.includes('aplicacion del pago') ||
    lower.includes('aplicar pago');

  if (hasPaymentWord && hasNotApplied) {
    return true;
  }

  // 3b. Partial payment application / difference between amount paid and amount applied
  const hasPartialOrDifference =
    lower.includes('solo aplicaron') ||
    lower.includes('unicamente aplicaron') ||
    lower.includes('solo se aplico') ||
    lower.includes('unicamente se aplico') ||
    lower.includes('aplicado parcialmente') ||
    lower.includes('aplicada parcialmente') ||
    lower.includes('aplicaron un valor menor') ||
    lower.includes('aplicaron menos') ||
    lower.includes('diferencia entre el valor pagado') ||
    lower.includes('falta la diferencia') ||
    lower.includes('aplicar la diferencia') ||
    (lower.includes('diferencia') && (lower.includes('sin aplicar') || lower.includes('solo aplicaron') || lower.includes('unicamente aplicaron')));

  if (hasPaymentWord && hasPartialOrDifference) {
    return true;
  }

  // 3c. Specific payment/debit performed that does NOT reduce the balance
  const hasConcretePaymentAction =
    lower.includes('pague') ||
    lower.includes('realice un pago') ||
    lower.includes('realice el pago') ||
    lower.includes('hice un pago') ||
    lower.includes('hice un abono') ||
    lower.includes('realice un abono') ||
    lower.includes('debitaron') ||
    lower.includes('debitado') ||
    lower.includes('descontaron') ||
    lower.includes('descuento de nomina') ||
    lower.includes('pago anticipado') ||
    lower.includes('transferi') ||
    lower.includes('consigne');

  const hasBalanceNotReduced =
    lower.includes('no disminuye el saldo') ||
    lower.includes('saldo de la obligacion no disminuye') ||
    lower.includes('no reduce el saldo') ||
    lower.includes('no bajo el saldo') ||
    lower.includes('no disminuyo el saldo') ||
    lower.includes('saldo sigue igual');

  if (hasConcretePaymentAction && hasBalanceNotReduced) {
    return true;
  }

  // 3d. Unexpectedly reversed payment (state J: PAGO REVERSADO without customer requesting reversal)
  const hasUnexpectedPaymentReversal =
    lower.includes('pago fue reversado') ||
    lower.includes('abono fue reversado') ||
    lower.includes('me reversaron el pago') ||
    lower.includes('me reversaron el abono') ||
    lower.includes('aparece reversado') ||
    lower.includes('aparecio reversado') ||
    (lower.includes('pago reversado') && !lower.includes('solicito reversar'));

  if (hasUnexpectedPaymentReversal) {
    return true;
  }

  // 4. Rejected / delayed payment
  const hasRejectionOrDelay =
    lower.includes('pago rechazado') ||
    lower.includes('pago fue rechazado') ||
    lower.includes('pago quedo pendiente') ||
    lower.includes('demora en su aplicacion') ||
    lower.includes('demora en la aplicacion') ||
    lower.includes('demora en el pago') ||
    lower.includes('demora del pago') ||
    lower.includes('retraso en el pago') ||
    lower.includes('retraso en la aplicacion') ||
    lower.includes('tardanza en el pago');

  if (hasRejectionOrDelay) {
    return true;
  }

  // 5. Transfer not credited ("Realicé una transferencia y no aparece abonada")
  if (
    lower.includes('transferencia') &&
    (lower.includes('no aparece abonada') ||
     lower.includes('no abonada') ||
     lower.includes('no acreditada') ||
     lower.includes('no se ve reflejada') ||
     lower.includes('no ha llegado') ||
     lower.includes('no aparece en la tarjeta') ||
     lower.includes('no aparece'))
  ) {
    return true;
  }

  // 6. Discounted/debited from account but not reflected or applied to card/obligation
  if (
    (lower.includes('descontaron') || lower.includes('descuento') || lower.includes('debitado') || lower.includes('debitaron') || lower.includes('devitado')) &&
    (lower.includes('no se refleja') ||
     lower.includes('no aparece') ||
     lower.includes('no aplicado') ||
     lower.includes('no aplicada') ||
     lower.includes('no fue aplicado') ||
     lower.includes('no fue aplicada') ||
     lower.includes('no ha sido aplicado') ||
     lower.includes('no ha sido acreditado') ||
     lower.includes('sin aplicar') ||
     lower.includes('pendiente') ||
     lower.includes('a la obligacion'))
  ) {
    return true;
  }

  // 7. Partial / duplicated / multiple payments
  if (
    lower.includes('solo aparece uno de los') ||
    lower.includes('solo uno de los dos') ||
    lower.includes('solo uno de los pagos') ||
    lower.includes('uno de los dos pagos') ||
    lower.includes('dos pagos') ||
    lower.includes('2 pagos') ||
    lower.includes('ambos pagos') ||
    lower.includes('pago duplicado') ||
    lower.includes('doble pago') ||
    lower.includes('cobro duplicado del pago')
  ) {
    return true;
  }

  // 8. Missing payment receipt / record: "No encuentro el comprobante o el registro del pago realizado"
  if (
    (lower.includes('no encuentro') || lower.includes('no tengo') || lower.includes('no aparece') || lower.includes('donde esta')) &&
    (lower.includes('comprobante') || lower.includes('registro del pago') || lower.includes('soporte del pago') || lower.includes('comprobante de pago'))
  ) {
    return true;
  }

  // 9. Cross-month payment reflection issues: "Pagué en septiembre y todavía no aparece en octubre"
  const months = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'setiembre', 'octubre', 'noviembre', 'diciembre'];
  const hasMonth = months.some(m => lower.includes(m));
  if (hasMonth) {
    if (
      (lower.includes('pague') || lower.includes('pago') || lower.includes('pagos')) &&
      (lower.includes('no veo') || lower.includes('no aparece') || lower.includes('todavia') || lower.includes('aun') || lower.includes('refleja'))
    ) {
      return true;
    }
  }

  return false;
}

export type PaymentState =
  | 'PAGO REALIZADO'
  | 'PAGO DEBITADO'
  | 'PAGO RECIBIDO'
  | 'PAGO REGISTRADO'
  | 'PAGO APLICADO'
  | 'PAGO NO APLICADO'
  | 'PAGO PARCIALMENTE APLICADO'
  | 'PAGO MAL APLICADO'
  | 'PAGO DUPLICADO'
  | 'PAGO REVERSADO'
  | 'DESCUENTO NÓMINA NO REALIZADO'
  | 'NO ESPECIFICADO';

export interface PaymentContextAnalysis {
  estadoPago: PaymentState;
  canal: string;
  fechas: string[];
  valores: string[];
  entidadOrigen?: string;
  referencia?: string;
  cus?: string;
  ultimosDigitos?: string;
  cantidadMovimientos: number;
  esPagoParcial: boolean;
  esPagoMalAplicado: boolean;
  esPagoDuplicado: boolean;
  esPagoReversadoInesperado: boolean;
  esDescuentoNominaNoRealizado: boolean;
  esConsultaInformativaPago: boolean;
  esReversionOperacionAmbigua: boolean;
  evidenciaPago: string;
}

/**
 * Structured payment analyzer implementing PRODUCTO -> MOVIMIENTO -> NOVEDAD -> SOLICITUD.
 * Strictly grounded in text evidence: never sums multiple amounts, never assumes a debited
 * or payroll-deducted payment was received/applied, and never invents bank validations.
 */
export function analyzePaymentContext(
  rawText: string,
  submotivo = '',
  detectedProduct = 'NO ESPECIFICADO'
): PaymentContextAnalysis {
  const clean = String(rawText || '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  const lower = clean.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const full = `${lower} ${(submotivo || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')}`.trim();

  // Extract dates verbatim (never merge multiple dates)
  const fechaMatches = new Set<string>();
  const numericDateRx = /\b\d{1,2}[\/-]\d{1,2}(?:[\/-]\d{2,4})?\b/g;
  const textDateRx = /\b\d{1,2}\s+de\s+(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre)(?:\s+de\s+\d{4})?\b/gi;
  let m: RegExpExecArray | null;
  while ((m = numericDateRx.exec(clean)) !== null) fechaMatches.add(m[0]);
  while ((m = textDateRx.exec(clean)) !== null) fechaMatches.add(m[0]);
  const fechas = Array.from(fechaMatches);

  // Extract amounts verbatim (never sum multiple amounts!)
  const valorMatches = new Set<string>();
  const moneyRx = /\$\s?\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{1,2})?|\$\s?\d+(?:[.,]\d{1,2})?|\b\d{1,3}(?:\.\d{3})+\s*(?:pesos|cop)\b/gi;
  while ((m = moneyRx.exec(clean)) !== null) valorMatches.add(m[0].replace(/\s+/g, ' ').trim());
  const valores = Array.from(valorMatches);

  // Detect channel
  let canal = 'No especificado';
  if (/\bpse\b/i.test(lower)) canal = 'PSE';
  else if (lower.includes('debito automatico') || lower.includes('domiciliacion')) canal = 'Débito automático';
  else if (lower.includes('descuento de nomina') || lower.includes('por nomina') || lower.includes('en mi nomina') || lower.includes('de mi nomina')) canal = 'Descuento de nómina';
  else if (lower.includes('corresponsal')) canal = 'Corresponsal bancario';
  else if (lower.includes('aplicacion movil') || lower.includes('app movil') || /\bapp\b/.test(lower)) canal = 'Aplicación móvil';
  else if (lower.includes('portal web') || lower.includes('banca virtual') || lower.includes('sucursal virtual')) canal = 'Portal web';
  else if (lower.includes('oficina') || lower.includes('sucursal')) canal = 'Oficina';
  else if (lower.includes('transferencia interbancaria')) canal = 'Transferencia interbancaria';
  else if (lower.includes('otra entidad') || lower.includes('otro banco')) canal = 'Transferencia desde otra entidad';
  else if (lower.includes('cuenta de ahorros') || lower.includes('cta ahorros')) canal = 'Débito desde cuenta de ahorros';
  else if (lower.includes('cuenta corriente')) canal = 'Débito desde cuenta corriente';
  else if (lower.includes('transferencia') || lower.includes('transferi')) canal = 'Transferencia';

  // Detect origin financial entity if explicitly named
  const entityMap: Array<[RegExp, string]> = [
    [/\bbancolombia\b/i, 'Bancolombia'],
    [/\bdavivienda\b/i, 'Davivienda'],
    [/\bbbva\b/i, 'BBVA'],
    [/\bnequi\b/i, 'Nequi'],
    [/\bdaviplata\b/i, 'Daviplata'],
    [/\bbanco\s+de\s+occidente\b/i, 'Banco de Occidente'],
    [/\bav\s*villas\b/i, 'AV Villas'],
    [/\bbanco\s+popular\b/i, 'Banco Popular'],
    [/\bscotiabank|colpatria\b/i, 'Scotiabank Colpatria'],
    [/\bbanco\s+agrario\b/i, 'Banco Agrario'],
    [/\bitau\b/i, 'Itaú'],
    [/\blulo\b/i, 'Lulo Bank'],
    [/\bnu\b|\bnubank\b/i, 'Nu']
  ];
  let entidadOrigen: string | undefined;
  for (const [rx, name] of entityMap) {
    if (rx.test(lower)) {
      entidadOrigen = name;
      break;
    }
  }

  // Extract CUS, reference, or last 4 digits of obligation/card if explicitly present
  const cusMatch = clean.match(/\bcus[\s:#-]*([a-z0-9-]{4,24})/i);
  const cus = cusMatch ? cusMatch[1] : undefined;
  const refMatch = clean.match(/\b(?:referencia|ref\.?|comprobante|radicado)[\s:#-]*([a-z0-9-]{4,24})/i);
  const referencia = refMatch ? refMatch[1] : undefined;
  const digitsMatch = clean.match(/(?:terminad[oa]\s+en|obligaci[oó]n|tarjeta(?:\s+de\s+cr[eé]dito)?(?:\s+visa|\s+mastercard)?|cr[eé]dito(?:\s+de\s+\w+)?)\s*(?:no\.?|n[úu]mero|#)?\s*(\d{4,10})\b/i);
  const ultimosDigitos = digitsMatch ? digitsMatch[1] : undefined;

  // Detect special payment states
  const esDescuentoNominaNoRealizado =
    (lower.includes('no me realizaron el descuento') ||
      lower.includes('no me descontaron') ||
      lower.includes('no se realizo el descuento') ||
      lower.includes('descuento no realizado') ||
      lower.includes('no se desconto')) &&
    (lower.includes('nomina') || lower.includes('libranza'));

  const esPagoReversadoInesperado =
    (lower.includes('pago fue reversado') ||
      lower.includes('abono fue reversado') ||
      lower.includes('me reversaron el pago') ||
      lower.includes('me reversaron el abono') ||
      lower.includes('aparece reversado') ||
      lower.includes('aparecio reversado') ||
      lower.includes('pago reversado')) &&
    !lower.includes('solicito reversar') &&
    !lower.includes('solicito la reversion');

  const esPagoParcial =
    lower.includes('solo aplicaron') ||
    lower.includes('unicamente aplicaron') ||
    lower.includes('solo se aplico') ||
    lower.includes('unicamente se aplico') ||
    lower.includes('aplicado parcialmente') ||
    lower.includes('aplicada parcialmente') ||
    lower.includes('pago parcial') ||
    lower.includes('falta la diferencia') ||
    lower.includes('aplicar la diferencia') ||
    lower.includes('diferencia entre el valor pagado') ||
    lower.includes('solo aparece uno de los');

  const esPagoMalAplicado =
    lower.includes('aplicado a otra tarjeta') ||
    lower.includes('aplicado a otra obligacion') ||
    lower.includes('aplicado a otro credito') ||
    lower.includes('aplicado a otro producto') ||
    lower.includes('aplicado incorrectamente') ||
    lower.includes('aplicaron incorrectamente') ||
    lower.includes('mal aplicado') ||
    lower.includes('aplicacion incorrecta') ||
    lower.includes('abono mal aplicado');

  const esPagoDuplicado =
    lower.includes('pago duplicado') ||
    lower.includes('doble pago') ||
    lower.includes('debitaron dos veces') ||
    lower.includes('cobraron dos veces el pago') ||
    lower.includes('descuento duplicado') ||
    lower.includes('cobrado dos veces') ||
    lower.includes('debito duplicado del pago');

  const esConsultaInformativaPago =
    !esPagoParcial &&
    !esPagoMalAplicado &&
    !esPagoDuplicado &&
    !esPagoReversadoInesperado &&
    !isPaymentUnappliedIssue(rawText) &&
    (lower.includes('canales disponibles para pagar') ||
      lower.includes('canales para pagar') ||
      lower.includes('donde puedo pagar') ||
      lower.includes('como puedo pagar') ||
      lower.includes('valor del pago minimo') ||
      (lower.includes('fecha limite de pago') &&
        (lower.includes('consultar') || lower.includes('informacion') || lower.includes('cual es') || lower.includes('quisiera'))));

  const esReversionOperacionAmbigua =
    (lower.includes('reversar una operacion') ||
      lower.includes('reversion de una operacion') ||
      lower.includes('reversar la operacion') ||
      lower.includes('reversar un movimiento') ||
      lower.includes('reversar una transaccion')) &&
    !lower.includes('pago') &&
    !lower.includes('pague') &&
    !lower.includes('abono') &&
    !lower.includes('compra') &&
    !lower.includes('comercio') &&
    !lower.includes('establecimiento') &&
    !lower.includes('datafono') &&
    !lower.includes('no reconozco') &&
    !lower.includes('no autorice') &&
    !lower.includes('fraude') &&
    !lower.includes('suplant');

  let estadoPago: PaymentState = 'NO ESPECIFICADO';
  if (esDescuentoNominaNoRealizado) estadoPago = 'DESCUENTO NÓMINA NO REALIZADO';
  else if (esPagoReversadoInesperado) estadoPago = 'PAGO REVERSADO';
  else if (esPagoDuplicado) estadoPago = 'PAGO DUPLICADO';
  else if (esPagoMalAplicado) estadoPago = 'PAGO MAL APLICADO';
  else if (esPagoParcial) estadoPago = 'PAGO PARCIALMENTE APLICADO';
  else if (
    lower.includes('no aplicado') ||
    lower.includes('no aplicada') ||
    lower.includes('no fue aplicado') ||
    lower.includes('no fue aplicada') ||
    lower.includes('no ha sido aplicado') ||
    lower.includes('no se ha aplicado') ||
    lower.includes('no aparece aplicado') ||
    lower.includes('no aparece aplicada') ||
    lower.includes('no aparece acreditado') ||
    lower.includes('no aparece acreditada') ||
    lower.includes('no fue reconocido') ||
    lower.includes('no se refleja') ||
    lower.includes('no se ve reflejado') ||
    lower.includes('no veo reflejado') ||
    lower.includes('no disminuye el saldo') ||
    lower.includes('no reduce el saldo')
  ) {
    estadoPago = 'PAGO NO APLICADO';
  } else if (lower.includes('debitado') || lower.includes('debitaron') || lower.includes('descontaron')) {
    estadoPago = 'PAGO DEBITADO';
  } else if (lower.includes('aparece registrado') || lower.includes('aparecio registrado')) {
    estadoPago = 'PAGO REGISTRADO';
  } else if (lower.includes('recibido')) {
    estadoPago = 'PAGO RECIBIDO';
  } else if (lower.includes('ya aplicado') || lower.includes('aplicado correctamente')) {
    estadoPago = 'PAGO APLICADO';
  } else if (
    lower.includes('pague') ||
    lower.includes('realice un pago') ||
    lower.includes('realice el pago') ||
    lower.includes('hice un pago') ||
    lower.includes('efectue un pago') ||
    lower.includes('abono')
  ) {
    estadoPago = 'PAGO REALIZADO';
  }

  const cantidadMovimientos = Math.max(
    fechas.length >= 2 || valores.length >= 2 || /\b(dos|2|tres|3|varios|multiples)\s+pagos\b/i.test(lower) ? 2 : 1,
    1
  );

  // Extract focused evidence fragment proving the payment and the novelty
  const sentences = clean.split(/(?<=[.!?])\s+/).filter(Boolean);
  const evidenceSentence =
    sentences.find(s => {
      const sl = s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      return (
        (sl.includes('pago') || sl.includes('pague') || sl.includes('abono') || sl.includes('descuento') || sl.includes('debit') || sl.includes('canon') || sl.includes('transfer')) &&
        (sl.includes('no ') || sl.includes('solo ') || sl.includes('unicamente') || sl.includes('duplicad') || sl.includes('dos veces') || sl.includes('otra ') || sl.includes('reversad') || sl.includes('pendiente') || sl.includes('diferencia') || sl.includes('incorrect'))
      );
    }) || clean;

  const evidenciaPago =
    evidenceSentence.length > 180 ? `${evidenceSentence.slice(0, 177).replace(/\s+\S*$/, '')}...` : evidenceSentence;

  void full;
  void detectedProduct;

  return {
    estadoPago,
    canal,
    fechas,
    valores,
    entidadOrigen,
    referencia,
    cus,
    ultimosDigitos,
    cantidadMovimientos,
    esPagoParcial,
    esPagoMalAplicado,
    esPagoDuplicado,
    esPagoReversadoInesperado,
    esDescuentoNominaNoRealizado,
    esConsultaInformativaPago,
    esReversionOperacionAmbigua,
    evidenciaPago
  };
}

/**
 * Trims text strictly to a maximum number of words.
 */
function truncateWords(text: string, maxWords = 20): string {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length <= maxWords) return words.join(' ');
  return words.slice(0, maxWords).join(' ');
}

/**
 * Identifies the banking product involved in the ticket based on text evidence
 * prioritizing DESC_DETALLADA, with submotivo and producto as context.
 */
export interface AnalisisProductoTarjetaCartera {
  tieneTarjeta: boolean;
  tieneCartera: boolean;
  esTarjeta: boolean;
  esCartera: boolean;
  esAmbiguo: boolean;
}

const CARD_SIGNAL_PATTERNS: RegExp[] = [
  /\btarjetas?\s+(de\s+)?credito\b/i,
  /\btc\b/i,
  /\btdc\b/i,
  /\bt\.c\.(?=\s|$|[,;:.!?])/i,
  /\bt\/c\b/i,
  /\bplasticos?\b/i,
  /\bpago\s+minimo\b/i,
  /extracto\s+de\s+(la\s+|mi\s+)?tarjeta\b/i,
  /\bavances?\b/i,
  /cupo\s+de\s+(la\s+|mi\s+)?tarjeta\b/i,
  /\bvisa\b/i,
  /\bmastercard\b/i,
  /\bamex\b/i,
  /\bamerican\s+express\b/i,
  /\bdiners\b/i,
  /\bsignature\b/i,
  /\bplatinum\b/i,
  /\b(?:tarjeta|visa|mastercard|tc|tdc)\s+black\b/i,
  /\b(?:oferta\s+de\s+)?compras?\s+de\s+cartera\b/i,
  /\bconsolidacion\s+de\s+(?:deuda|cartera)\b/i,
  /\bdatafonos?\b/i,
  /\bcomercios?\b/i,
  /compras?\s+en\s+(un\s+|el\s+)?(comercio|establecimiento)\b/i,
  /compras?\s+con\s+(mi\s+|la\s+)?tarjeta\b/i
];

const CARTERA_SIGNAL_PATTERNS: RegExp[] = [
  /\blibranzas?\b/i,
  /\bleasing\b/i,
  /\bvivienda\b/i,
  /\bhipotecari[oa]s?\b/i,
  /\bvehiculos?\b/i,
  /\blibre\s+inversion\b/i,
  /\blibre\s+destino\b/i,
  /\bcrediservice\b/i,
  /\bprestamos?\b/i,
  /\bmicrocreditos?\b/i,
  /\b(frech|fresh|french|fresch)\b/i,
  /\bcartera\b/i,
  /\bplan\s+de\s+pagos?\b/i,
  /\bamortizacion(es)?\b/i,
  /\bobligacion(es)?\s+crediticia(s)?\b/i
];

function stripForCardAndCarteraChecks(raw: string): string {
  return (raw || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

/**
 * Neutralizes credit-card balance-transfer phrases ("compra(s) de cartera", "oferta de compra de cartera",
 * "consolidación de deuda/cartera") and merchant/card-offer mentions of "plan de pagos", "vehículo", and
 * "préstamo" BEFORE checking cartera signals.
 */
function sanitizeNonCarteraMentions(fragment: string): string {
  if (!fragment) return '';

  // 1. Neutralize compra(s) de cartera / consolidación de deuda/cartera (these belong to TARJETAS > DIFERIDOS Y FINANCIACIÓN)
  let s = fragment
    .replace(/\b(?:oferta\s+de\s+)?compras?\s+de\s+cartera\b/gi, ' ')
    .replace(/\bconsolidacion\s+de\s+(?:deuda|cartera)\b/gi, ' ');

  // 2. Neutralize "plan de pagos", "vehículo", and "préstamo" when appearing inside a merchant/commerce name
  //    or transaction description line (e.g., "- Transacciones: Descripción: TALLER VEHICULOS ...")
  s = s.replace(
    /\b(?:comercio|establecimiento|negocio|tienda|almacen|local|descripcion|taller|concesionario|parqueadero|serviteca|lavadero|aseguradora|soat)\s*[:\-]?\s*[^\n.;|,]{0,55}\b(?:vehiculos?|prestamos?|plan\s+de\s+pagos?)\b[^\n.;|,]*/gi,
    ' '
  );
  s = s.replace(
    /\b(?:compra|compras|consumo|consumos|transaccion|transacciones|cargo|cargos|datafono)\b[^\n.;|]{0,45}\ben\s+(?:el\s+comercio\s+|la\s+tienda\s+)?[^\n.;|,]{0,35}\b(?:vehiculos?|prestamos?|plan\s+de\s+pagos?)\b[^\n.;|,]*/gi,
    ' '
  );

  // 3. Neutralize "plan de pagos", "vehículo", and "préstamo" when inside a credit card offer/promotion
  const hasCardOfferCtx =
    /\b(?:oferta|ofrecimiento|promocion|campana|beneficio|diferido|cuotas?\s+sin\s+interes|tasa\s+preferencial|compra\s+de\s+cartera|consolidacion\s+de\s+(?:deuda|cartera))\b/i.test(
      fragment
    ) &&
    /\b(?:tarjeta|tc|tdc|visa|mastercard|amex|diners|signature|black|platinum|compra\s+de\s+cartera|consolidacion\s+de\s+(?:deuda|cartera))\b/i.test(
      fragment
    );

  if (hasCardOfferCtx) {
    s = s
      .replace(/\bplan\s+de\s+pagos?\b/gi, ' ')
      .replace(/\bprestamos?\b/gi, ' ')
      .replace(/\bvehiculos?\b/gi, ' ');
  }

  return s;
}

function hasCardSignalInFragment(fragment: string): boolean {
  if (!fragment) return false;
  // Ignore multi-product background phrasing like "tanto de tarjetas como de depósitos"
  const cleanedBg = fragment
    .replace(/tanto\s+de\s+tarjetas\s+como/g, ' ')
    .replace(/productos\s+como\s+tarjetas/g, ' ');

  if (CARD_SIGNAL_PATTERNS.some(rx => rx.test(cleanedBg))) {
    return true;
  }

  // "tarjeta" sin la palabra "débito"
  const withoutDebitCard = cleanedBg.replace(/\btarjetas?\s+(de\s+)?debito\b/g, ' ');
  return /\btarjetas?\b/i.test(withoutDebitCard);
}

function hasCarteraSignalInFragment(fragment: string): boolean {
  if (!fragment) return false;
  const sanitized = sanitizeNonCarteraMentions(fragment);
  if (CARTERA_SIGNAL_PATTERNS.some(rx => rx.test(sanitized))) {
    return true;
  }
  // "crédito" sin la palabra "tarjeta" (ni TC/TDC/franquicia de tarjeta) al lado
  const withoutCardCredit = sanitized
    .replace(/\b(?:tarjetas?|tc|tdc)(?:\s+(?:visa|mastercard|amex|diners|signature|black|platinum))?(?:\s+de)?\s+credito\b/g, ' ')
    .replace(/\b(?:cupo|linea)\s+de\s+credito\s+de\s+(?:mi|la)\s+tarjeta\b/g, ' ');

  if (!/\bcreditos?\b/i.test(withoutCardCredit)) {
    return false;
  }

  // Si el mismo fragmento ya tiene señal fuerte de tarjeta (Visa/Mastercard/Amex/Diners/TC/tarjeta)
  // y la palabra "crédito" no introduce un producto de cartera aparte ("mi crédito", "un crédito", "crédito de ..."),
  // no tratar "crédito" suelto como cartera.
  if (hasCardSignalInFragment(fragment)) {
    const hasDistinctLoanPhrase =
      /\b(mi|un|el|del|este|ese|otro)\s+credito\b/i.test(withoutCardCredit) ||
      /\bcredito\s+(de|rotativo|personal|ordinario|comercial|educativo|bancario)\b/i.test(withoutCardCredit);
    return hasDistinctLoanPhrase;
  }

  return true;
}

function hasActionOrProblemSignal(clause: string): boolean {
  return (
    /\b(solicito|pido|requiero|necesito|quiero|deseo|reclamo|exijo|favor|reporto)\b/i.test(clause) ||
    /\b(revers\w*|devolv\w*|devuelv\w*|devolucion|reintegro|anular|deshacer|reaplicar|reaplicacion)\b/i.test(clause) ||
    /\b(cobro\s+doble|doble\s+cobro|cobro\s+duplicado|pago\s+doble|doble\s+pago|pago\s+duplicado|dos\s+veces|duplicad[oa])\b/i.test(clause) ||
    /\b(no\s+se\s+ve\s+reflejado|no\s+veo\s+reflejado|no\s+se\s+refleja|no\s+aparece|no\s+aplicado|mal\s+aplicado|fue\s+en|ocurrio\s+en|paso\s+en|presenta|cambio\s+de\s+fecha|aumento|subio|incremento|cancelar|bloquear|inconformidad|problema|inconveniente|error)\b/i.test(clause)
  );
}

/**
 * Checks whether the client's request is product-agnostic (extractos, historial, certificados,
 * paz y salvo, actualización de datos, atención/demora, canales digitales).
 * For these requests, mentioning both Tarjeta de Crédito and Cartera does NOT change the category;
 * they should be classified by the request with producto_detectado = "VARIOS".
 */
function isProductAgnosticRequest(rawText: string): boolean {
  const p = normalizeForPriority9(rawText);
  if (!p) return false;

  const isDocOrExtractRequest =
    /\b(?:extractos?|historial|consolidado|detalle\s+de\s+(?:movimientos|transacciones)|estado\s+de\s+cuenta|copia\s+de(?:l)?\s+(?:extracto|contrato|pagare|escritura)|certificad\w*|constancia|paz\s+y\s+salvo|documento\s+que\s+diga\s+que\s+esta\s+al\s+dia|al\s+dia\s+en\s+sus?\s+productos?)\b/i.test(
      p
    );

  const isContactUpdateRequest =
    /\b(?:actualiz\w*\s+(?:de\s+)?datos|cambio\s+de\s+correo|cambiar\s+(?:mi\s+|el\s+)?correo|no\s+me\s+vuelva\s+a\s+llegar\s+informacion|correo\s+de\s+otro\s+titular|datos\s+de\s+contacto)\b/i.test(
      p
    );

  const isServiceOrDelayRequest =
    /\b(?:mala\s+atencion|mal\s+servicio|gerente|reasignacion|no\s+tiene\s+respuesta|seguimiento\s+urgente|sin\s+respuesta|requerimiento\s+sin\s+responder|demora\s+en\s+respuesta)\b/i.test(
      p
    );

  const isDigitalChannelRequest =
    /\b(?:banca\s+movil|banca\s+virtual|portal\s+web|no\s+puedo\s+ingresar|no\s+me\s+deja\s+ingresar|clave\s+de\s+acceso|notificaciones\s+sms|mensajes?\s+sms)\b/i.test(
      p
    );

  // Exclude cases that explicitly ask for a product-dependent financial operation (pago, reversión, cuota, cupo, diferido, cobro, cancelación)
  const hasProductDependentFinancialAction =
    /\b(?:revers\w*|reaplic\w*|diferir|rediferir|aumento\s+de\s+cupo|disminucion\s+de\s+cupo|cuota\s+de\s+manejo|abono\s+no\s+aplicado|pago\s+no\s+aplicado|pago\s+doble|cobro\s+doble|reestructur\w*|refinanci\w*|acuerdo\s+de\s+pago)\b/i.test(
      p
    );

  return (
    (isDocOrExtractRequest || isContactUpdateRequest || isServiceOrDelayRequest || isDigitalChannelRequest) &&
    !hasProductDependentFinancialAction
  );
}

/**
 * Shared REGLA A analyzer: distinguishes TARJETA DE CRÉDITO vs CRÉDITOS / CARTERA.
 * - Si el texto declara explícitamente "Producto: <nombre>" (CRM), ese producto tiene precedencia sobre palabras sueltas.
 * - Neutraliza "compra(s) de cartera", "oferta de compra de cartera" y "consolidación de deuda/cartera" antes de revisar cartera.
 * - Señales de tarjeta y ninguna de cartera -> TARJETA (nunca CARTERA).
 * - Señales de ambas -> decide por el producto sobre el que se pide la acción;
 *   si no se puede determinar, marca esAmbiguo = true (Revisión humana si la categoría depende del producto).
 */
export function analizarProductoTarjetaVsCartera(
  texto: string,
  submotivo?: string,
  producto?: string
): AnalisisProductoTarjetaCartera {
  // 0. Explicit CRM "Producto: <nombre>" declaration takes precedence over loose words
  const declaredCrm = extractDeclaredCrmProduct(texto);
  if (declaredCrm) {
    if (declaredCrm.kind === 'TARJETA') {
      return {
        tieneTarjeta: true,
        tieneCartera: false,
        esTarjeta: true,
        esCartera: false,
        esAmbiguo: false
      };
    }
    if (declaredCrm.kind === 'CARTERA') {
      return {
        tieneTarjeta: false,
        tieneCartera: true,
        esTarjeta: false,
        esCartera: true,
        esAmbiguo: false
      };
    }
  }

  const normTexto = stripForCardAndCarteraChecks(texto);
  const normSub = stripForCardAndCarteraChecks(submotivo || '');
  const normProd = stripForCardAndCarteraChecks(producto || '');
  const fullText = `${normTexto} ${normSub}`.trim();

  const productoEsTC =
    normProd === 'tarjeta de credito' ||
    normProd === 'tarjeta credito' ||
    normProd === 'tc' ||
    normProd === 'tdc' ||
    /\btarjetas?\s+(de\s+)?credito\b/i.test(normProd) ||
    /\b(?:signature|platinum|black)\b/i.test(normProd);

  const productoEsCartera =
    hasCarteraSignalInFragment(normProd) && !productoEsTC;

  const textoTieneTarjeta = hasCardSignalInFragment(fullText);
  const textoTieneCartera = hasCarteraSignalInFragment(fullText);

  const tieneTarjeta = textoTieneTarjeta || productoEsTC;
  const tieneCartera = textoTieneCartera || productoEsCartera;

  // Case 1: Only card signals -> TARJETA (never CARTERA)
  if (tieneTarjeta && !tieneCartera) {
    return {
      tieneTarjeta: true,
      tieneCartera: false,
      esTarjeta: true,
      esCartera: false,
      esAmbiguo: false
    };
  }

  // Case 2: Only cartera signals -> CARTERA
  if (!tieneTarjeta && tieneCartera) {
    return {
      tieneTarjeta: false,
      tieneCartera: true,
      esTarjeta: false,
      esCartera: true,
      esAmbiguo: false
    };
  }

  // Case 3: Neither signal
  if (!tieneTarjeta && !tieneCartera) {
    return {
      tieneTarjeta: false,
      tieneCartera: false,
      esTarjeta: false,
      esCartera: false,
      esAmbiguo: false
    };
  }

  // Case 4: BOTH signals present -> resolve by the product on which the action/problem is requested
  // First, if the customer text itself mentions ONLY one side (and the other only came from metadata `producto`), trust the text
  if (textoTieneTarjeta && !textoTieneCartera) {
    return { tieneTarjeta: true, tieneCartera: true, esTarjeta: true, esCartera: false, esAmbiguo: false };
  }
  if (!textoTieneTarjeta && textoTieneCartera) {
    return { tieneTarjeta: true, tieneCartera: true, esTarjeta: false, esCartera: true, esAmbiguo: false };
  }

  // Both appear inside the text -> inspect clauses around the problem/action
  const primaryClauses = normTexto
    .split(/[.;!?]+/)
    .map(c => c.trim())
    .filter(Boolean);

  const expandedClauses = primaryClauses.length > 1
    ? primaryClauses
    : normTexto
        .split(/\b(?:pero|sin embargo|porque|ya que|aunque|donde)\b|,/i)
        .map(c => c.trim())
        .filter(Boolean);

  let cardActionScore = 0;
  let carteraActionScore = 0;

  for (const clause of expandedClauses) {
    const cCard = hasCardSignalInFragment(clause);
    const cCartera = hasCarteraSignalInFragment(clause);
    const isAction = hasActionOrProblemSignal(clause);

    if (isAction) {
      if (cCard && !cCartera) cardActionScore += 2;
      else if (cCartera && !cCard) carteraActionScore += 2;
    }
  }

  if (cardActionScore > carteraActionScore) {
    return { tieneTarjeta: true, tieneCartera: true, esTarjeta: true, esCartera: false, esAmbiguo: false };
  }
  if (carteraActionScore > cardActionScore) {
    return { tieneTarjeta: true, tieneCartera: true, esTarjeta: false, esCartera: true, esAmbiguo: false };
  }

  // Still tied -> genuinely ambiguous between Tarjeta de Crédito and Cartera -> Revisión humana
  return {
    tieneTarjeta: true,
    tieneCartera: true,
    esTarjeta: false,
    esCartera: false,
    esAmbiguo: true
  };
}

/**
 * Shared REGLA A guard: returns true when the case belongs to TARJETA DE CRÉDITO (TC)
 * and therefore must NEVER be classified as CRÉDITOS / CARTERA.
 */
export function esTarjetaCredito(
  texto: string,
  submotivo?: string,
  producto?: string
): boolean {
  return analizarProductoTarjetaVsCartera(texto, submotivo, producto).esTarjeta;
}

/**
 * Shared REGLA B guard for CRÉDITOS / CARTERA > REVERSIÓN.
 * Assigned ONLY when ALL THREE conditions are met:
 * 1) Product is cartera (crédito, leasing, libranza, vivienda, vehículo, libre inversión u otro préstamo; NEVER tarjeta de crédito).
 * 2) A payment, abono, debit, charge or payroll deduction already exists on that obligation (NOT unapplied, tracking, transfer, reliquidation, history).
 * 3) Customer expressly asks to reverse, annul, return or undo that payment so the money returns to their account or becomes available.
 */
export function cumpleReglaBReversionCartera(
  texto: string,
  submotivo?: string,
  producto?: string
): boolean {
  const lower = stripForCardAndCarteraChecks(texto);
  const subLower = stripForCardAndCarteraChecks(submotivo || '');
  const full = `${lower} ${subLower}`.trim();

  // Condition 1: Cartera product (NEVER credit card, NEVER ambiguous)
  const prodAnalisis = analizarProductoTarjetaVsCartera(texto, submotivo, producto);
  if (prodAnalisis.esTarjeta || prodAnalisis.esAmbiguo) {
    return false;
  }

  const tieneObligacionCartera =
    prodAnalisis.esCartera ||
    prodAnalisis.tieneCartera ||
    /\bobligacion(es)?\b/i.test(full);

  if (!tieneObligacionCartera) {
    return false;
  }

  // Exclusions from REGLA B (NO es REVERSIÓN)
  const esExcluidoDeReversion =
    full.includes('cuota de manejo') ||
    full.includes('cuotas de manejo') ||
    full.includes('no aparece aplicado') ||
    full.includes('no aparece aplicada') ||
    full.includes('no aparece reflejado') ||
    full.includes('no aparece reflejada') ||
    full.includes('no se ha aplicado') ||
    full.includes('no ha sido aplicado') ||
    full.includes('no ha sido aplicada') ||
    full.includes('no fue aplicado') ||
    full.includes('no fue aplicada') ||
    full.includes('no fue reconocido') ||
    full.includes('no fue reconocida') ||
    full.includes('no aparece acreditado') ||
    full.includes('no aparece acreditada') ||
    full.includes('no se ve reflejado') ||
    full.includes('no veo reflejado') ||
    full.includes('no se refleja') ||
    full.includes('no aplicado') ||
    full.includes('no aplicada') ||
    full.includes('sin aplicar') ||
    full.includes('sin reflejar') ||
    full.includes('pendiente de aplicar') ||
    full.includes('pendiente de aplicacion') ||
    full.includes('pendiente de reflejar') ||
    full.includes('no aparece el pago') ||
    full.includes('no ha ingresado') ||
    full.includes('no me han aplicado') ||
    full.includes('pago fue reversado') ||
    full.includes('abono fue reversado') ||
    full.includes('me reversaron el pago') ||
    full.includes('me reversaron el abono') ||
    full.includes('aparece reversado') ||
    full.includes('aparecio reversado') ||
    full.includes('rastrear') ||
    full.includes('rastreo') ||
    full.includes('donde quedo aplicado') ||
    full.includes('donde quedo el pago') ||
    full.includes('saber donde quedo') ||
    full.includes('validar donde quedo') ||
    full.includes('verificar donde quedo') ||
    full.includes('ubicar el pago') ||
    full.includes('trasladar el pago') ||
    full.includes('trasladar un pago') ||
    full.includes('traslado de pago') ||
    full.includes('entre obligaciones') ||
    full.includes('reaplicar') ||
    full.includes('reaplicacion') ||
    full.includes('corregir la aplicacion') ||
    full.includes('corregir aplicacion') ||
    full.includes('reliquidacion') ||
    full.includes('reliquidar') ||
    full.includes('aclaracion de saldo') ||
    full.includes('aclarar saldo') ||
    full.includes('aclarar el saldo') ||
    full.includes('ajuste de saldo') ||
    full.includes('ajustar el saldo') ||
    full.includes('historico de pago') ||
    full.includes('historial de pago') ||
    full.includes('certificacion de pago') ||
    full.includes('certificado de pago') ||
    full.includes('relacion de pagos');

  if (esExcluidoDeReversion) {
    return false;
  }

  // Condition 2: Already exists a payment, abono, debit, charge or payroll deduction on the obligation
  const existePagoOAbonoODebito =
    /\bpago(s)?\b/i.test(lower) ||
    /\bpague\b/i.test(lower) ||
    /\bpagado(s)?\b/i.test(lower) ||
    /\babono(s)?\b/i.test(lower) ||
    /\babone\b/i.test(lower) ||
    /\babonado(s)?\b/i.test(lower) ||
    /\bdebit(o|os|aron|ado|ada|e)\b/i.test(lower) ||
    /\bdescont(o|aron|ado|ada)\b/i.test(lower) ||
    /\bdescuento(s)?\b/i.test(lower) ||
    /\bcobro\s+(doble|duplicado|indebido)\b/i.test(lower) ||
    /\bdoble\s+cobro\b/i.test(lower) ||
    /\bme\s+cobraron\b/i.test(lower);

  if (!existePagoOAbonoODebito) {
    return false;
  }

  // Condition 3: Customer EXPRESSLY asks to reverse, annul, return or undo that payment
  // (Notice: bare "reversión", "devolución", "reintegro", "pago doble", "pago duplicado",
  // "pago fue reversado", "cobro doble", "cuota dos veces", "mínimo vital" NEVER suffice alone!)
  const pideExpresamenteReversarODevolver =
    /\brevers(ar|arlo|arla|arlos|arlas|en|e)\b/i.test(lower) ||
    /\bsea\s+reversad[oa]\b/i.test(lower) ||
    /\b(solicito|pido|requiero|necesito|quiero|deseo|exijo|favor|proceder\s+con)\b[^.;!?]{0,40}\b(reversion|devolucion|reintegro)\b/i.test(lower) ||
    /\b(anular|deshacer)\s+(el\s+|un\s+|ese\s+|este\s+|mi\s+)?(pago|abono|debito|cobro|descuento)\b/i.test(lower) ||
    /\b(devolver|devuelvan|devuelva|devuelvame|reintegr(ar|en|e)|retorn(ar|en|e))\b/i.test(lower) ||
    /\b(vuelva|regrese|retorne)\s+(a\s+mi\s+cuenta|el\s+dinero|los\s+recursos)\b/i.test(lower);

  return pideExpresamenteReversionCheck(pideExpresamenteReversarODevolver);
}

function pideExpresamenteReversionCheck(flag: boolean): boolean {
  return flag;
}

export function detectProduct(
  desc: string,
  submotivo?: string,
  productoOriginal?: string
): string {
  const cleanForClass = cleanTextForClassification(desc || '');
  const prep = preprocessCrmDescription(cleanForClass);
  const cleanedDesc = prep.cleanedText || cleanForClass || '';

  // Rule 2: If a template checkbox list explicitly marked a product with (X)/(x), prioritize it
  if (prep.checkedProduct) {
    return normalizeProductName(prep.checkedProduct);
  }

  // Explicit CRM "Producto: <nombre>" declaration takes precedence over loose words
  const declaredCrm = extractDeclaredCrmProduct(desc || '');
  if (declaredCrm && declaredCrm.normalized) {
    return normalizeProductName(declaredCrm.normalized);
  }

  const fullText = `${cleanedDesc} ${submotivo || ''} ${productoOriginal || ''}`
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  const sanitizedFullText = sanitizeNonCarteraMentions(fullText);

  // 1. CDT (Highest priority for banking investments/certificates)
  // REGLA OBLIGATORIA: Si la descripción limpia del cliente menciona CDT, el producto detectado debe ser CDT.
  if (
    /\bcdt\b/i.test(fullText) ||
    /\bcdts\b/i.test(fullText) ||
    /\bc\.d\.t\b/i.test(fullText) ||
    fullText.includes('certificado de deposito a termino') ||
    fullText.includes('certificados de deposito a termino') ||
    fullText.includes('certificado de deposito') ||
    fullText.includes('certificados de deposito') ||
    fullText.includes('certificado a termino') ||
    fullText.includes('certificados a termino') ||
    fullText.includes('deposito a termino') ||
    fullText.includes('depositos a termino') ||
    fullText.includes('inversion cdt') ||
    fullText.includes('inversion en cdt') ||
    fullText.includes('inversiones cdt') ||
    fullText.includes('rendimientos de cdt') ||
    fullText.includes('rendimiento de cdt') ||
    fullText.includes('cdt vencido') ||
    fullText.includes('cdt cancelado') ||
    fullText.includes('cdt renovado') ||
    fullText.includes('cdt fisico') ||
    fullText.includes('titulo cdt') ||
    fullText.includes('titulos cdt') ||
    fullText.includes('macrotitulo') ||
    fullText.includes('deceval')
  ) {
    return 'CDT';
  }

  // Explicit Debit Card check (never confuse "tarjeta débito" with credit card)
  const isPureDebitCard =
    (fullText.includes('tarjeta debito') || fullText.includes('tarjeta de debito') || /\bt\.?d\.?\b/i.test(fullText)) &&
    !fullText.includes('tarjeta de credito') &&
    !fullText.includes('tarjeta credito') &&
    !/\btc\b/i.test(fullText) &&
    !/\btdc\b/i.test(fullText);

  if (isPureDebitCard) {
    return 'TARJETA DÉBITO';
  }

  // REGLA A product disambiguation: if action target resolves to TARJETA DE CRÉDITO, return it;
  // if action target resolves to CARTERA (when both card and cartera appear), skip card branches below.
  const tcCartera = analizarProductoTarjetaVsCartera(cleanedDesc, submotivo, productoOriginal);
  if (tcCartera.esTarjeta) {
    return 'TARJETA DE CRÉDITO';
  }

  // Destination credit/cartera products take precedence over source account mentions
  if (sanitizedFullText.includes('vivienda') || sanitizedFullText.includes('hipotecari') || /\b(frech|fresh|french|fresch)\b/i.test(sanitizedFullText)) {
    return 'CRÉDITO DE VIVIENDA';
  }

  if (/\bleasing\b/i.test(sanitizedFullText)) {
    return 'LEASING';
  }

  if (sanitizedFullText.includes('libre inversion') || sanitizedFullText.includes('libre destino')) {
    return 'CRÉDITO DE LIBRE INVERSIÓN';
  }

  if (/\brotativo\b/i.test(sanitizedFullText) || /\bcrediservice\b/i.test(sanitizedFullText)) {
    return 'CRÉDITO ROTATIVO';
  }

  // Rule 3a: Whole-word vehicle credit detection (NEVER matches "autorizado", "autorización", "automático", or merchant names)
  if (hasVehicleCreditMention(sanitizedFullText)) {
    return 'CRÉDITO DE VEHÍCULO';
  }

  if (/\bcredito\s+(?:de\s+)?consumo\b/i.test(sanitizedFullText) || /\bconsumo\b/i.test(sanitizedFullText)) {
    // Avoid mistaking "consumo no reconocido" (card purchase) for CRÉDITO DE CONSUMO when card/purchase signals exist
    const isCardPurchaseUsage =
      /\bconsumos?\s+(?:no\s+reconocid|desconocid|en\s+comercio|con\s+tarjeta|fraudulent)/i.test(fullText);
    if (!isCardPurchaseUsage) {
      return 'CRÉDITO DE CONSUMO';
    }
  }

  if (/\blibranza\b/i.test(sanitizedFullText) || sanitizedFullText.includes('descuento de nomina')) {
    return 'LIBRANZA';
  }

  if (/\b(?:cuenta|cta\.?)\s*(?:de\s+)?ahorros?\b/i.test(fullText)) {
    return 'CUENTA DE AHORROS';
  }

  if (/\b(?:cuenta|cta\.?)\s*(?:de\s+)?corriente\b/i.test(fullText)) {
    return 'CUENTA CORRIENTE';
  }

  if (/\bnomina\b/i.test(sanitizedFullText)) {
    return 'LIBRANZA';
  }

  if (
    /\bcreditos?\b/i.test(sanitizedFullText) ||
    /\bprestamos?\b/i.test(sanitizedFullText) ||
    sanitizedFullText.includes('amortizacion') ||
    sanitizedFullText.includes('plan de pagos') ||
    sanitizedFullText.includes('plan de pago') ||
    /\bcartera\b/i.test(sanitizedFullText) ||
    sanitizedFullText.includes('obligacion crediticia')
  ) {
    return 'CRÉDITO / CARTERA';
  }

  if (/\bcuentas?\b/i.test(fullText) || /\bcta\.?\b/i.test(fullText)) {
    return 'CUENTA DE AHORROS';
  }

  if (/\bseguros?\b/i.test(fullText) || /\bpolizas?\b/i.test(fullText)) {
    return 'SEGURO';
  }

  if (productoOriginal && productoOriginal.trim().length > 0) {
    return normalizeProductName(productoOriginal);
  }

  return 'NO ESPECIFICADO';
}

/**
 * Generates a clean, natural summary strictly capped at 20 words.
 * Explains what the customer is requesting or claiming without template artifacts.
 */
function generateConciseSummary(
  desc: string,
  catPrincipal: string,
  subcat: string,
  producto: string,
  customSummary?: string
): string {
  if (customSummary && customSummary.trim().length > 0) {
    return truncateWords(customSummary, 20);
  }

  if (!desc || desc.trim().length === 0) {
    return 'Sin descripción provista por el cliente.';
  }

  const clean = desc.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
  const words = clean.split(/\s+/).filter(Boolean);

  if (words.length <= 16) {
    return clean;
  }

  return truncateWords(clean, 20);
}

/**
 * Normalizes categories and subcategories to the official operational catalog.
 */
export function normalizeCategoryName(raw: string): { categoria_principal: string; subcategoria: string } {
  if (!raw) return { categoria_principal: 'OTRAS', subcategoria: 'CASOS ATÍPICOS' };
  const clean = raw.trim().toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

  // 1. FRAUDES
  if (clean.includes('FRAUDE') || clean.includes('NO RECONOCID') || clean.includes('DESCONOCID') || clean.includes('SUPLANT') || clean.includes('CLONAC')) {
    if (clean.includes('SUPLANT') || clean.includes('CLONAC') || clean.includes('ROBO') || clean.includes('HURTO')) {
      return { categoria_principal: 'FRAUDES', subcategoria: 'SUPLANTACIÓN O ROBO' };
    }
    return { categoria_principal: 'FRAUDES', subcategoria: 'OPERACIÓN NO RECONOCIDA' };
  }

  // 2. PSE
  if (clean === 'PSE' || clean.includes('PSE')) {
    if (clean.includes('ERROR') || clean.includes('FALLA') || clean.includes('RECHAZ') || clean.includes('NO FUNCIONA')) {
      return { categoria_principal: 'PSE', subcategoria: 'ERROR / FALLA PSE' };
    }
    if (clean.includes('SOPORTE') || clean.includes('COMPRA') || clean.includes('COMPROBANTE')) {
      return { categoria_principal: 'PSE', subcategoria: 'SOPORTE TRANSACCIONAL' };
    }
    return { categoria_principal: 'PSE', subcategoria: 'PAGO PSE' };
  }

  // 3. CDT (Only if explicitly mentions CDT)
  if (
    /\bCDT\b/.test(clean) ||
    /\bCDTS\b/.test(clean) ||
    /\bC\.D\.T\b/.test(clean) ||
    clean.includes('DEPOSITO A TERMINO') ||
    clean.includes('CERTIFICADO A TERMINO') ||
    clean.includes('CERTIFICADO DE DEPOSITO') ||
    clean.includes('INVERSION CDT') ||
    clean.includes('DECEVAL')
  ) {
    // 1. VISUALIZACIÓN has top priority
    if (
      clean.includes('VISUALIZ') ||
      clean.includes('NO PUEDO VER') ||
      clean.includes('NO VEO') ||
      clean.includes('NO APARECE') ||
      clean.includes('DESAPARECI') ||
      clean.includes('NO MUESTRA') ||
      clean.includes('NO ENCUENTRO') ||
      clean.includes('CANALES DIGITALES') ||
      clean.includes('PORTAL') ||
      clean.includes('APP') ||
      clean.includes('APLICATIV')
    ) {
      return { categoria_principal: 'CDT', subcategoria: 'VISUALIZACIÓN' };
    }
    if (clean.includes('TRIBUTARI') || clean.includes('RENTA') || clean.includes('FISCAL') || clean.includes('RETEFUENTE') || clean.includes('EXOGENA') || clean.includes('DIAN')) {
      return { categoria_principal: 'CDT', subcategoria: 'CERTIFICADOS TRIBUTARIOS' };
    }
    if (
      clean.includes('CERTIFICADO DE SALDO') ||
      clean.includes('DECEVAL') ||
      clean.includes('SALDO O DECEVAL') ||
      clean.includes('CERTIFICADOS Y SOPORTES') ||
      clean.includes('TITULARIDAD') ||
      clean.includes('VALORES INICIALES') ||
      clean.includes('CDT FISICO') ||
      clean.includes('TITULO FISICO') ||
      clean.includes('MACROTITULO')
    ) {
      return { categoria_principal: 'CDT', subcategoria: 'CERTIFICADO DE SALDO O DECEVAL' };
    }
    if (clean.includes('RENOVAC') || clean.includes('PRORROG')) {
      return { categoria_principal: 'CDT', subcategoria: 'RENOVACIÓN' };
    }
    if (clean.includes('APERTUR') || clean.includes('CONSTITUC') || clean.includes('FORMALIZAC') || clean.includes('CREAC')) {
      return { categoria_principal: 'CDT', subcategoria: 'APERTURA' };
    }
    if (clean.includes('ANTICIPAD') || clean.includes('CANCELACION') || clean.includes('CANCELAR') || clean.includes('RETIRAR ANTES') || clean.includes('PENALIDAD')) {
      return { categoria_principal: 'CDT', subcategoria: 'CANCELACIÓN' };
    }
    if (clean.includes('PAGO') || clean.includes('NO ENTREGADO') || clean.includes('NO ABONADO') || clean.includes('DESEMBOLS') || clean.includes('REDENCION') || clean.includes('VENCIMIENTO') || clean.includes('NO RECIBI')) {
      return { categoria_principal: 'CDT', subcategoria: 'PAGO' };
    }
    if (clean.includes('RENDIMIENTO') || clean.includes('INTERES') || clean.includes('TASA') || clean.includes('LIQUIDACION') || clean.includes('RENTABILIDAD') || clean.includes('GANANCIA')) {
      return { categoria_principal: 'CDT', subcategoria: 'RENDIMIENTOS / INTERESES' };
    }
    return { categoria_principal: 'CDT', subcategoria: 'CERTIFICADO DE SALDO O DECEVAL' };
  }

  // 4. GT5
  if (clean.includes('GT5') || clean.includes('RECUP TRANX') || clean.includes('CUENTA DIA') || clean.includes('EN OFICINA') || clean.includes('NO APLICADA')) {
    if (clean.includes('EN OFICINA')) return { categoria_principal: 'GT5', subcategoria: 'CARGO A CUENTA EN OFICINA' };
    if (clean.includes('CUENTA DIA')) return { categoria_principal: 'GT5', subcategoria: 'CARGO CUENTA DÍA' };
    if (clean.includes('RECUP TRANX') || clean.includes('RECUPER')) return { categoria_principal: 'GT5', subcategoria: 'RECUP TRANX' };
    return { categoria_principal: 'GT5', subcategoria: 'TRANSACCIÓN NO APLICADA' };
  }

  // 5. GMF
  if (clean.includes('GMF') || clean.includes('4X1000') || clean.includes('4*1000') || clean.includes('CUATRO POR MIL')) {
    if (clean.includes('DESMARCA')) return { categoria_principal: 'GMF', subcategoria: 'DESMARCACIÓN' };
    if (clean.includes('MARCA') || clean.includes('EXEN')) return { categoria_principal: 'GMF', subcategoria: 'MARCACIÓN' };
    if (clean.includes('DEVOL') || clean.includes('REINTEGRO') || clean.includes('REVERSION')) return { categoria_principal: 'GMF', subcategoria: 'DEVOLUCIÓN' };
    return { categoria_principal: 'GMF', subcategoria: 'COBRO' };
  }

  // 6. CUOTAS DE MANEJO
  if (clean.includes('CUOTA DE MANEJO') || clean.includes('CUOTA MANEJO') || clean.includes('CUOTAS DE MANEJO') || clean.includes('CUOTAS MANEJO')) {
    if (clean.includes('CANCEL') || clean.includes('BLOQUE') || clean.includes('CERRAD') || clean.includes('POSTERIOR') || clean.includes('NO USO') || clean.includes('SIN USO')) {
      return { categoria_principal: 'CUOTAS DE MANEJO', subcategoria: 'COBRO POSTERIOR A CANCELACIÓN' };
    }
    if (clean.includes('EXONERAC') || clean.includes('BENEFICIO') || clean.includes('GRATIS') || clean.includes('GRATUIT') || clean.includes('SIN COBRO')) {
      return { categoria_principal: 'CUOTAS DE MANEJO', subcategoria: 'EXONERACIÓN O BENEFICIO NO APLICADO' };
    }
    if (clean.includes('DUPLICAD') || clean.includes('DOBLE') || clean.includes('DOS VECES')) {
      return { categoria_principal: 'CUOTAS DE MANEJO', subcategoria: 'COBRO DUPLICADO' };
    }
    if (clean.includes('DEVOL') || clean.includes('REVERSION') || clean.includes('REINTEGRO') || clean.includes('ELIMIN') || clean.includes('RETIRAR')) {
      return { categoria_principal: 'CUOTAS DE MANEJO', subcategoria: 'DEVOLUCIÓN O REVERSIÓN' };
    }
    if (clean.includes('NO RECONOCID') || clean.includes('NO AUTORIZ') || clean.includes('DESCONOC')) {
      return { categoria_principal: 'CUOTAS DE MANEJO', subcategoria: 'COBRO NO RECONOCIDO' };
    }
    if (clean.includes('ACLARAC') || clean.includes('CONDICION') || clean.includes('VALOR') || clean.includes('INCONSIST') || clean.includes('DIFERENC') || clean.includes('EXPLICAC')) {
      return { categoria_principal: 'CUOTAS DE MANEJO', subcategoria: 'ACLARACIÓN DEL VALOR O LAS CONDICIONES' };
    }
    return { categoria_principal: 'CUOTAS DE MANEJO', subcategoria: 'COBRO' };
  }

  // 6.1 HONORARIOS Y GASTOS DE COBRANZA
  if (clean.includes('HONORARIO') || clean.includes('GASTO DE COBRANZA') || clean.includes('GASTOS DE COBRANZA') || clean.includes('GESTION DE COBRANZA') || clean.includes('GESTION DE COBRO') || clean.includes('COBRO PREJURIDICO') || clean.includes('COBRANZA PREJURIDICA') || clean.includes('GASTOS COBRANZA') || clean.includes('GASTOS COBRO')) {
    if (clean.includes('NO ESTABA EN MORA') || clean.includes('AL DIA') || clean.includes('ANTES DE LA FECHA') || clean.includes('A TIEMPO') || clean.includes('OPORTUN')) {
      return { categoria_principal: 'HONORARIOS Y GASTOS DE COBRANZA', subcategoria: 'COBRO CUESTIONADO POR NO ESTAR EN MORA' };
    }
    if (clean.includes('DESPUES DE PAGAR') || clean.includes('DESPUES DEL PAGO') || clean.includes('DEUDA PAGADA') || clean.includes('OBLIGACION PAGADA') || clean.includes('CANCELADA')) {
      return { categoria_principal: 'HONORARIOS Y GASTOS DE COBRANZA', subcategoria: 'COBRO DESPUÉS DEL PAGO' };
    }
    if (clean.includes('NORMALIZ') || clean.includes('REESTRUCT') || clean.includes('ACUERDO')) {
      return { categoria_principal: 'HONORARIOS Y GASTOS DE COBRANZA', subcategoria: 'COBRO POSTERIOR A NORMALIZACIÓN' };
    }
    if (clean.includes('SOPORTE') || clean.includes('SIN COMUNIC') || clean.includes('INFORMAC') || clean.includes('ORIGINO') || clean.includes('NO RECIBI')) {
      return { categoria_principal: 'HONORARIOS Y GASTOS DE COBRANZA', subcategoria: 'FALTA DE INFORMACIÓN O SOPORTES' };
    }
    if (clean.includes('DUPLICAD') || clean.includes('DOBLE') || clean.includes('REPETID') || clean.includes('DOS VECES')) {
      return { categoria_principal: 'HONORARIOS Y GASTOS DE COBRANZA', subcategoria: 'COBRO DUPLICADO' };
    }
    if (clean.includes('DEVOL') || clean.includes('REVERSION') || clean.includes('REINTEGRO') || clean.includes('ELIMIN') || clean.includes('RETIRAR') || clean.includes('AJUSTE DEL SALDO')) {
      return { categoria_principal: 'HONORARIOS Y GASTOS DE COBRANZA', subcategoria: 'DEVOLUCIÓN O REVERSIÓN' };
    }
    if (clean.includes('EXCESIV') || clean.includes('PORCENTAJE') || clean.includes('CALCULO') || clean.includes('VALOR NO CONFORME') || clean.includes('DESPROPORC') || clean.includes('MUY ALTO')) {
      return { categoria_principal: 'HONORARIOS Y GASTOS DE COBRANZA', subcategoria: 'VALOR O CÁLCULO NO CONFORME' };
    }
    if (clean.includes('HONORARIO') || clean.includes('ABOGADO') || clean.includes('PREJURIDIC') || clean.includes('JURIDIC')) {
      return { categoria_principal: 'HONORARIOS Y GASTOS DE COBRANZA', subcategoria: 'COBRO DE HONORARIOS' };
    }
    return { categoria_principal: 'HONORARIOS Y GASTOS DE COBRANZA', subcategoria: 'GASTOS DE COBRANZA' };
  }

  // 7. SEGUROS
  if (clean.includes('SEGURO') || clean.includes('POLIZA') || clean.includes('ASEGURADORA')) {
    if (clean.includes('CANCEL') || clean.includes('DEVOL') || clean.includes('DESIST')) {
      return { categoria_principal: 'SEGUROS', subcategoria: 'CANCELACIÓN Y DEVOLUCIÓN' };
    }
    return { categoria_principal: 'SEGUROS', subcategoria: 'PÓLIZAS Y COBROS' };
  }

  // 8. EMBARGOS (Financial/judicial only, validating real context and ignoring grammatical "sin embargo")
  const isCanonicalEmbargoLabel =
    clean === 'EMBARGOS' ||
    clean === 'EMBARGOS DE CUENTAS' ||
    clean === 'EMBARGO' ||
    clean === 'DESEMBARGO' ||
    clean === 'APLICACION DE EMBARGO' ||
    clean === 'EMBARGO JUDICIAL';
  if (isCanonicalEmbargoLabel || isValidEmbargoContext(raw)) {
    if (clean === 'DESEMBARGO' || isDesembargoContext(raw)) {
      return { categoria_principal: 'EMBARGOS', subcategoria: 'DESEMBARGO' };
    }
    return { categoria_principal: 'EMBARGOS', subcategoria: 'APLICACIÓN DE EMBARGO' };
  }

  // 9. ACTUALIZACIÓN DE DATOS
  if (clean.includes('DATOS') && (clean.includes('ACTUALIZ') || clean.includes('CAMBIO') || clean.includes('DIRECCION') || clean.includes('TELEFONO') || clean.includes('CORREO'))) {
    return { categoria_principal: 'ACTUALIZACIÓN DE DATOS', subcategoria: 'DATOS DE CONTACTO' };
  }

  // 10. INFORMACIÓN Y DOCUMENTOS
  if (clean.includes('DOCUMENT') || clean.includes('CERTIFICAD') || clean.includes('PAZ Y SALVO') || clean.includes('EXTRACT') || clean.includes('CONTRATO') || clean.includes('PETICION') || clean.includes('FECHA DE CORTE')) {
    if (clean.includes('CERTIFICAD') || clean.includes('PAZ Y SALVO')) {
      return { categoria_principal: 'INFORMACIÓN Y DOCUMENTOS', subcategoria: 'CERTIFICADOS Y PAZ Y SALVO' };
    }
    return { categoria_principal: 'INFORMACIÓN Y DOCUMENTOS', subcategoria: 'EXTRACTOS Y DOCUMENTOS' };
  }

  // 11. CRÉDITOS / CARTERA (y CARTERA / CRÉDITOS)
  // REGLA A: aplica la guarda de tarjeta de crédito antes de asignar cualquier subcategoría de CARTERA
  if (
    !esTarjetaCredito(raw) &&
    !analizarProductoTarjetaVsCartera(raw).esAmbiguo &&
    (clean === 'CARTERA / CREDITOS' ||
      clean === 'CREDITOS / CARTERA' ||
      (clean.includes('CREDITO') && !clean.includes('TARJETA DE CREDITO') && !clean.includes('TARJETA CREDITO')) ||
      clean.includes('CARTERA') ||
      clean.includes('PRESTAMO') ||
      clean.includes('LIBRANZA') ||
      clean.includes('LEASING') ||
      clean.includes('VIVIENDA') ||
      clean.includes('PLAN DE PAGO') ||
      clean.includes('AMORTIZAC') ||
      clean.includes('CUOTA DE CREDITO') ||
      clean.includes('CUOTAS DE CREDITO') ||
      clean.includes('FRECH') ||
      clean.includes('FRESH') ||
      clean.includes('FRENCH') ||
      clean.includes('FRESCH') ||
      clean.includes('ENDOSO') ||
      clean.includes('REAPLICAC') ||
      clean.includes('HABITO DE PAGO') ||
      clean.includes('HISTORICO DE PAGO') ||
      clean.includes('TITULAR') ||
      clean.includes('CAMBIO DE FECHA'))
  ) {
    if (clean.includes('FRECH') || clean.includes('FRESH') || clean.includes('FRENCH') || clean.includes('FRESCH') || clean.includes('SUBSIDIO DE VIVIENDA')) {
      return { categoria_principal: 'CRÉDITOS / CARTERA', subcategoria: 'FRECH' };
    }
    if (clean.includes('ENDOSO')) {
      return { categoria_principal: 'CRÉDITOS / CARTERA', subcategoria: 'ENDOSO' };
    }
    if (clean.includes('REAPLICAC') || clean.includes('ABONO A CAPITAL')) {
      return { categoria_principal: 'CRÉDITOS / CARTERA', subcategoria: 'REAPLICACIONES' };
    }
    if (clean.includes('HABITO DE PAGO') || clean.includes('NO DISMINUYE') || clean.includes('SOLO A INTERESES')) {
      return { categoria_principal: 'CRÉDITOS / CARTERA', subcategoria: 'HÁBITO DE PAGO' };
    }
    if (clean.includes('HISTORICO DE PAGO') || clean.includes('HISTORIAL DE PAGO')) {
      return { categoria_principal: 'CRÉDITOS / CARTERA', subcategoria: 'HISTÓRICO DE PAGO' };
    }
    if (clean.includes('TITULAR') || clean.includes('CODEUDOR') || clean.includes('COTITULAR')) {
      return { categoria_principal: 'CRÉDITOS / CARTERA', subcategoria: 'TITULARES' };
    }
    if (clean.includes('CAMBIO DE FECHA') || clean.includes('FECHA DE PAGO') || clean.includes('FECHA DE VENCIMIENTO')) {
      return { categoria_principal: 'CRÉDITOS / CARTERA', subcategoria: 'CAMBIO DE FECHA' };
    }
    // REGLA B: nunca asignar REVERSIÓN solo por 'PAGO DOBLE' o 'MINIMO VITAL'
    if (
      clean.includes('REVERSION') &&
      (clean.includes('CREDITOS / CARTERA') ||
        clean.includes('CARTERA / CREDITOS') ||
        clean.includes('PAGO') ||
        clean.includes('ABONO') ||
        clean.includes('DEBITO') ||
        clean.includes('DEVOLUC'))
    ) {
      return { categoria_principal: 'CRÉDITOS / CARTERA', subcategoria: 'REVERSIÓN' };
    }
    if (clean.includes('AUMENTO DE CUOTA') || clean.includes('INCREMENTO DE CUOTA') || clean.includes('CUOTA SUBIO') || clean.includes('PAGO MAS')) {
      return { categoria_principal: 'CRÉDITOS / CARTERA', subcategoria: 'AUMENTO DE CUOTA' };
    }
    if (clean.includes('PLAN DE PAGO') || clean.includes('AMORTIZAC')) {
      return { categoria_principal: 'CRÉDITOS / CARTERA', subcategoria: 'PLAN DE PAGOS' };
    }
    if (clean.includes('REFINANC') || clean.includes('ACUERDO') || clean.includes('ALIVIO')) {
      return { categoria_principal: 'CRÉDITOS / CARTERA', subcategoria: 'REFINANCIACIÓN Y ACUERDOS' };
    }
    if (clean.includes('ESTADO DE OBLIGACION') || clean.includes('SALDO') || clean.includes('RELIQUIDAC')) {
      return { categoria_principal: 'CRÉDITOS / CARTERA', subcategoria: 'ESTADO DE OBLIGACIÓN / SALDOS' };
    }
    return { categoria_principal: 'CRÉDITOS / CARTERA', subcategoria: 'PLAN DE PAGOS' };
  }

  // 11.1 CONDICIONES (CARTERA / CRÉDITOS)
  if (
    clean === 'CONDICIONES' ||
    clean.includes('CONDICION') ||
    clean.includes('TASA') ||
    clean.includes('PLAZO DEL CREDITO') ||
    clean.includes('CONDICIONES PACTADAS') ||
    clean.includes('CAMBIO DE TASA') ||
    clean.includes('CAMBIO DE CONDICIONES') ||
    clean.includes('CONDICIONES COMERCIALES') ||
    clean.includes('CONDICIONES DESPUES DE MIGRACION')
  ) {
    if (clean.includes('MIGRAC')) {
      return { categoria_principal: 'CONDICIONES', subcategoria: 'CONDICIONES DESPUÉS DE MIGRACIÓN' };
    }
    if (clean.includes('CAMBIO DE TASA') || clean.includes('AUMENTO DE TASA') || clean.includes('TASA FIJA') || clean.includes('TASA VARIABLE')) {
      return { categoria_principal: 'CONDICIONES', subcategoria: 'CAMBIO DE TASA' };
    }
    if (clean.includes('TASA')) {
      return { categoria_principal: 'CONDICIONES', subcategoria: 'TASA DE INTERÉS' };
    }
    if (clean.includes('PLAZO')) {
      return { categoria_principal: 'CONDICIONES', subcategoria: 'PLAZO DEL CRÉDITO' };
    }
    if (clean.includes('VALOR DE CUOTA') || clean.includes('CUOTA PACTADA') || clean.includes('CUOTA MAS ALTA') || clean.includes('CUOTA POR CONDICION')) {
      return { categoria_principal: 'CONDICIONES', subcategoria: 'VALOR DE CUOTA POR CONDICIONES' };
    }
    if (clean.includes('MODALIDAD')) {
      return { categoria_principal: 'CONDICIONES', subcategoria: 'MODALIDAD DE FINANCIACIÓN' };
    }
    if (clean.includes('COMERCIAL')) {
      return { categoria_principal: 'CONDICIONES', subcategoria: 'CONDICIONES COMERCIALES' };
    }
    if (clean.includes('PACTAD') || clean.includes('OFRECID') || clean.includes('INFORMAD')) {
      return { categoria_principal: 'CONDICIONES', subcategoria: 'CONDICIONES PACTADAS NO RESPETADAS' };
    }
    if (clean.includes('CAMBIO') || clean.includes('MODIFICAC')) {
      return { categoria_principal: 'CONDICIONES', subcategoria: 'CAMBIO DE CONDICIONES' };
    }
    return { categoria_principal: 'CONDICIONES', subcategoria: 'OTRAS CONDICIONES DEL CRÉDITO' };
  }

  // 12. PRODUCTOS
  if (clean.includes('CANCEL') && (clean.includes('PRODUCT') || clean.includes('CUENTA') || clean.includes('TARJETA'))) {
    return { categoria_principal: 'PRODUCTOS', subcategoria: 'CANCELACIÓN DE PRODUCTOS' };
  }
  if (clean.includes('ACTIVAC')) {
    return { categoria_principal: 'PRODUCTOS', subcategoria: 'ACTIVACIÓN DE PRODUCTOS' };
  }
  if (clean.includes('BENEFICIO') || clean.includes('PROGRAMA')) {
    return { categoria_principal: 'PRODUCTOS', subcategoria: 'CONDICIONES DEL PRODUCTO' };
  }

  // 13. CANALES DIGITALES
  if (clean.includes('CANAL') || clean.includes('APP') || clean.includes('PORTAL') || clean.includes('TOKEN') || clean.includes('CLAVE') || clean.includes('BLOQUE')) {
    if (clean.includes('FALLA') || clean.includes('ERROR') || clean.includes('PANTALLA') || clean.includes('CAIDA')) {
      return { categoria_principal: 'CANALES DIGITALES', subcategoria: 'FALLAS TECNOLÓGICAS' };
    }
    return { categoria_principal: 'CANALES DIGITALES', subcategoria: 'BANCA MÓVIL Y VIRTUAL' };
  }

  // 14. TARJETAS (Detailed subcategories + destinos REGLA A para pagos/comisiones de tarjeta)
  if (clean.includes('CUPO') || clean.includes('AVANCE') || clean.includes('SOBRECUPO')) {
    return { categoria_principal: 'TARJETAS', subcategoria: 'CUPO Y AVANCES' };
  }
  if (clean.includes('DIFERID') || clean.includes('FINANCIACION') || clean.includes('REDIFER')) {
    return { categoria_principal: 'TARJETAS', subcategoria: 'DIFERIDOS Y FINANCIACIÓN' };
  }
  if (clean.includes('COMERCIO') || clean.includes('DATAFONO') || (clean.includes('COMPRA') && clean.includes('DEVOLUCION'))) {
    return { categoria_principal: 'TARJETAS', subcategoria: 'COMPRAS Y DEVOLUCIONES' };
  }
  if (clean.includes('DEBITO AUTOMATICO') || clean.includes('DOMICILIAC')) {
    return { categoria_principal: 'PAGOS / ABONOS', subcategoria: 'DÉBITOS AUTOMÁTICOS' };
  }
  if (esTarjetaCredito(raw) && (clean.includes('PAGO') || clean.includes('ABONO'))) {
    return { categoria_principal: 'PAGOS / ABONOS', subcategoria: 'APLICACIÓN DE PAGO' };
  }
  if (esTarjetaCredito(raw) && (clean.includes('INTERES') || clean.includes('COMISION') || clean.includes('TARIFA'))) {
    if (clean.includes('INTERES')) {
      return { categoria_principal: 'COMISIONES Y COBROS', subcategoria: 'INTERESES' };
    }
    return { categoria_principal: 'COMISIONES Y COBROS', subcategoria: 'COMISIONES Y TARIFAS' };
  }
  if (clean.includes('DEVOLUCION')) {
    return { categoria_principal: 'TARJETAS', subcategoria: 'COMPRAS Y DEVOLUCIONES' };
  }
  if (clean.includes('MILLA') || clean.includes('PUNTO') || clean.includes('LEALTAD') || clean.includes('CASHBACK') || clean.includes('LIFEMILES')) {
    return { categoria_principal: 'TARJETAS', subcategoria: 'MILLAS Y PROGRAMAS DE LEALTAD' };
  }
  if (clean.includes('TARJETA') || clean.includes('PLASTICO') || esTarjetaCredito(raw)) {
    return { categoria_principal: 'TARJETAS', subcategoria: 'PLÁSTICO Y BLOQUEO' };
  }

  // 15. TRANSFERENCIAS
  if (clean.includes('TRANSFER') || clean.includes('ACH') || clean.includes('BRE-B') || clean.includes('GIRO')) {
    return { categoria_principal: 'TRANSFERENCIAS', subcategoria: 'TRANSFERENCIAS' };
  }

  // 16. PAGOS / ABONOS
  if (clean.includes('DEBITO AUTOMATICO') || clean.includes('DOMICILIAC')) {
    return { categoria_principal: 'PAGOS / ABONOS', subcategoria: 'DÉBITOS AUTOMÁTICOS' };
  }
  if (clean.includes('PAGO') || clean.includes('ABONO') || clean.includes('RECAUDO') || clean.includes('CONSIGNAC')) {
    return { categoria_principal: 'PAGOS / ABONOS', subcategoria: 'APLICACIÓN DE PAGO' };
  }

  // 17. COMISIONES Y COBROS
  if (clean.includes('COMISION') || clean.includes('COBRO') || clean.includes('TARIFA') || clean.includes('INTERES')) {
    if (clean.includes('INTERES')) {
      return { categoria_principal: 'COMISIONES Y COBROS', subcategoria: 'INTERESES' };
    }
    return { categoria_principal: 'COMISIONES Y COBROS', subcategoria: 'COMISIONES Y TARIFAS' };
  }

  // 18. SERVICIO / ATENCIÓN
  if (clean.includes('SERVICIO') || clean.includes('ATENCION') || clean.includes('ASESOR') || clean.includes('SUCURSAL') || clean.includes('OFICINA') || clean.includes('DEMORA')) {
    if (clean.includes('TIEMPO') || clean.includes('DEMORA') || clean.includes('RESPUESTA')) {
      return { categoria_principal: 'SERVICIO / ATENCIÓN', subcategoria: 'TIEMPOS DE RESPUESTA' };
    }
    return { categoria_principal: 'SERVICIO / ATENCIÓN', subcategoria: 'ATENCIÓN ASESOR Y SUCURSAL' };
  }

  // 19. REVISIÓN HUMANA
  if (clean.includes('REVISION') || clean.includes('HUMANA') || clean.includes('INSUFICIENTE')) {
    return { categoria_principal: 'REVISIÓN HUMANA', subcategoria: 'INFORMACIÓN INSUFICIENTE' };
  }

  // 20. OTRAS
  if (clean.includes('OTRA') || clean.includes('OTRO') || clean.includes('ATIPIC')) {
    return { categoria_principal: 'OTRAS', subcategoria: 'CASOS ATÍPICOS' };
  }

  return { categoria_principal: 'OTRAS', subcategoria: 'CASOS ATÍPICOS' };
}

/**
 * Extracts and combines all relevant text columns (DESC_DETALLADA, peticion, inconveniente, solicitud, hechos)
 * to ensure no contextual information is missed.
 */
export function extractFullContextText(record: PQRInputRecord): string {
  const parts: string[] = [];
  if (record.descripcion_original && record.descripcion_original.trim().length > 0) {
    parts.push(record.descripcion_original.trim());
  }

  if (record.columnas_adicionales) {
    const candidateKeys = [
      'peticion_del_cliente', 'peticion del cliente', 'petición del cliente',
      'inconveniente_del_cliente', 'inconveniente del cliente', 'inconveniente',
      'solicitud', 'peticion', 'petición', 'hechos', 'detalle', 'motivo'
    ];
    for (const [k, v] of Object.entries(record.columnas_adicionales)) {
      if (v && typeof v === 'string' && v.trim().length > 0) {
        const cleanK = k.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
        if (candidateKeys.some(cand => cleanK.includes(cand))) {
          if (!parts.some(p => p.includes(v.trim()))) {
            parts.push(v.trim());
          }
        }
      }
    }
  }
  return parts.join(' ');
}

/**
 * Deep contextual detection and subcategorization for CDT (Certificados de Depósito a Término)
 * Strictly adheres to the 8 official subcategories and business rules:
 * 1. RENDIMIENTOS / INTERESES
 * 2. RENOVACIÓN
 * 3. PAGO
 * 4. CANCELACIÓN
 * 5. CERTIFICADO DE SALDO O DECEVAL
 * 6. CERTIFICADOS TRIBUTARIOS
 * 7. APERTURA
 * 8. VISUALIZACIÓN
 */
function extractCleanKeywordEvidence(
  rawText: string,
  keywords: string[],
  maxLen = 180
): string {
  const clean = cleanTextForClassification(rawText || '');
  if (!clean) return '';
  if (clean.length <= maxLen) {
    return extractCleanEvidence(rawText, maxLen);
  }

  const foldedClean = clean.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  let bestPos = -1;
  for (const kw of keywords) {
    const pos = foldedClean.indexOf(kw);
    if (pos !== -1 && (bestPos === -1 || pos > bestPos)) {
      bestPos = pos;
    }
  }

  if (bestPos > maxLen - 40) {
    let start = Math.max(0, bestPos - 40);
    if (start > 0) {
      const spaceIdx = clean.indexOf(' ', start);
      if (spaceIdx !== -1 && spaceIdx < bestPos) {
        start = spaceIdx + 1;
      }
    }
    return extractCleanEvidence(clean.slice(start), maxLen);
  }

  return extractCleanEvidence(rawText, maxLen);
}

/**
 * Deep contextual detection and subcategorization for CDT (Certificado de Depósito a Término).
 */
export function detectCDT(
  text: string,
  submotivo?: string,
  productoOriginal?: string
): {
  matches: boolean;
  subcategoria: string;
  intencion: string;
  problema: string;
  solicitud: string;
  resumen: string;
  evidencia: string;
  producto_detectado: string;
  requiere_revision: boolean;
  motivo_revision?: string;
} {
  const cleanText = cleanTextForClassification(text || '');
  const lower = cleanText.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const submotivoLower = (submotivo || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const prodLower = (productoOriginal || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const full = `${lower} ${submotivoLower} ${prodLower}`;

  // Helper to extract clean, word-safe evidence without CRM headers
  const extractEvidence = (keywords: string[]): string => extractCleanKeywordEvidence(text || '', keywords, 180);

  // 1. Explicit CDT check (NEVER classify as CDT solely due to "cuenta")
  const hasExplicitCDT =
    /\bcdt\b/i.test(lower) ||
    /\bcdts\b/i.test(lower) ||
    /\bc\.d\.t\b/i.test(lower) ||
    lower.includes('certificado de deposito a termino') ||
    lower.includes('certificados de deposito a termino') ||
    lower.includes('certificado de deposito') ||
    lower.includes('certificados de deposito') ||
    lower.includes('certificado a termino') ||
    lower.includes('certificados a termino') ||
    lower.includes('deposito a termino') ||
    lower.includes('depositos a termino') ||
    lower.includes('inversion cdt') ||
    lower.includes('inversion en cdt') ||
    lower.includes('inversiones cdt') ||
    lower.includes('rendimientos de cdt') ||
    lower.includes('rendimiento de cdt') ||
    lower.includes('cdt vencido') ||
    lower.includes('cdt cancelado') ||
    lower.includes('cdt renovado') ||
    lower.includes('cdt fisico') ||
    lower.includes('titulo cdt') ||
    lower.includes('titulos cdt') ||
    lower.includes('macrotitulo') ||
    lower.includes('deceval') ||
    /\bcdt\b/i.test(submotivoLower) ||
    submotivoLower.includes('certificado de deposito') ||
    submotivoLower.includes('certificado a termino') ||
    submotivoLower.includes('deposito a termino') ||
    /\bcdt\b/i.test(prodLower) ||
    prodLower.includes('deposito a termino') ||
    prodLower.includes('certificado de deposito') ||
    prodLower.includes('certificado a termino');

  if (!hasExplicitCDT) {
    return {
      matches: false,
      subcategoria: '',
      intencion: '',
      problema: '',
      solicitud: '',
      resumen: '',
      evidencia: '',
      producto_detectado: 'NO ESPECIFICADO',
      requiere_revision: false
    };
  }

  // Helper to check if text indicates cancellation/maturity
  const mentionsCancellationOrMaturity =
    full.includes('cancele') ||
    full.includes('cancelado') ||
    full.includes('cancelaron') ||
    full.includes('se cancelo') ||
    full.includes('fue cancelado') ||
    full.includes('ya fue cancelado') ||
    full.includes('liquidado') ||
    full.includes('se liquido') ||
    full.includes('fue liquidado') ||
    full.includes('vencio') ||
    full.includes('vencido') ||
    full.includes('redimido') ||
    full.includes('redencion');

  // Helper to check if text indicates unpaid money/funds
  const mentionsUnpaidMoney =
    full.includes('no me han entregado el dinero') ||
    full.includes('no me entregaron el dinero') ||
    full.includes('no han entregado el dinero') ||
    full.includes('no veo el pago') ||
    full.includes('no veo reflejado el pago') ||
    full.includes('no recibi el capital') ||
    full.includes('no he recibido el capital') ||
    full.includes('no recibi los recursos') ||
    full.includes('no he recibido los recursos') ||
    full.includes('no recibi el dinero') ||
    full.includes('no me han abonado') ||
    full.includes('no han abonado') ||
    full.includes('no se ha abonado') ||
    full.includes('no me han pagado') ||
    full.includes('no han pagado') ||
    full.includes('no veo el dinero') ||
    full.includes('no aparece el dinero') ||
    full.includes('pago pendiente') ||
    full.includes('pago del cdt cancelado') ||
    full.includes('abono del cdt cancelado') ||
    full.includes('dinero no ha sido entregado') ||
    full.includes('dinero no entregado') ||
    full.includes('no me transfirieron') ||
    full.includes('no me han transferido') ||
    full.includes('no transfirieron') ||
    full.includes('no consignaron') ||
    full.includes('no me consignaron') ||
    full.includes('no me han consignado') ||
    full.includes('no han consignado') ||
    full.includes('desembolso pendiente') ||
    full.includes('recursos no entregados') ||
    ((full.includes('no me han') || full.includes('no he recibido') || full.includes('no recibi') || full.includes('sin recibir')) &&
      (full.includes('consigna') || full.includes('transf') || full.includes('recurso') || full.includes('capital') || full.includes('dinero') || full.includes('plata') || full.includes('pago')));

  // -------------------------------------------------------------------------
  // 1. VISUALIZACIÓN (REGLA PRIORITARIA OBLIGATORIA)
  // Cuando la descripción del expediente contenga la palabra VISUALIZACIÓN, o expresiones equivalentes:
  // - No puedo visualizar el CDT.
  // - No me aparece el CDT.
  // - No puedo ver mi CDT.
  // - No se visualiza el producto.
  // - Problemas para visualizar el CDT.
  // - No aparece la información del CDT en los canales.
  // - No puedo consultar o ver mi CDT en la plataforma.
  // - No puedo ver el saldo de mi CDT en el aplicativo.
  // La subcategoría debe ser obligatoriamente: CDT → VISUALIZACIÓN.
  // Esta regla tiene prioridad sobre la clasificación de CERTIFICADO DE SALDO O DECEVAL.
  // La presencia de las palabras saldo, información, consulta o certificado no debe cambiar
  // automáticamente una clasificación de VISUALIZACIÓN cuando el problema descrito es que el cliente no puede ver su CDT.
  // -------------------------------------------------------------------------
  const isCancelledPayoutDispute = mentionsCancellationOrMaturity && mentionsUnpaidMoney;

  const isVisualizacionCDT =
    !isCancelledPayoutDispute && (
      full.includes('visualiz') ||
      full.includes('no puedo ver') ||
      full.includes('no logro ver') ||
      full.includes('no consigo ver') ||
      full.includes('no lo puedo ver') ||
      full.includes('no me deja ver') ||
      full.includes('no permite ver') ||
      full.includes('no veo mi cdt') ||
      full.includes('no veo el cdt') ||
      full.includes('no veo el saldo') ||
      full.includes('no veo los rendimientos') ||
      full.includes('no visualizo') ||
      full.includes('no se visualiza') ||
      full.includes('sin visualizar') ||
      full.includes('problemas para visualizar') ||
      full.includes('problema para visualizar') ||
      full.includes('inconvenientes para visualizar') ||
      full.includes('inconveniente para visualizar') ||
      full.includes('dificultad para visualizar') ||
      full.includes('falla al visualizar') ||
      full.includes('error al visualizar') ||
      full.includes('no me aparece') ||
      full.includes('no le aparece') ||
      full.includes('no aparece') ||
      full.includes('no aparece el cdt') ||
      full.includes('no aparece mi cdt') ||
      full.includes('no aparece la informacion') ||
      full.includes('no me muestra') ||
      full.includes('no muestra mi cdt') ||
      full.includes('no muestra el cdt') ||
      full.includes('no se ve') ||
      full.includes('no se refleja en la app') ||
      full.includes('no se refleja en el aplicativo') ||
      full.includes('no se refleja en los canales') ||
      full.includes('no lo veo reflejado') ||
      full.includes('desaparecio de mis productos') ||
      full.includes('desaparecio de la app') ||
      full.includes('desaparecio del aplicativo') ||
      full.includes('desaparecio de la plataforma') ||
      full.includes('desaparecio del portal') ||
      full.includes('desaparecio') ||
      full.includes('no encuentro mi cdt') ||
      full.includes('no encuentro el cdt') ||
      full.includes('no figura en la app') ||
      full.includes('no figura en el aplicativo') ||
      full.includes('no figura en la plataforma') ||
      full.includes('no figura en el portal') ||
      full.includes('no figura') ||
      full.includes('no puedo consultar o ver') ||
      full.includes('no puedo ver o consultar') ||
      full.includes('inconvenientes para consultar') ||
      full.includes('inconveniente para consultar') ||
      full.includes('problemas para ver') ||
      full.includes('problema para ver') ||
      full.includes('problemas para consultar') ||
      full.includes('problema para consultar') ||
      full.includes('error al consultar') ||
      full.includes('no puedo consultar mi cdt') ||
      full.includes('no puedo consultar el cdt') ||
      full.includes('no permite consultar') ||
      full.includes('no deja consultar') ||
      full.includes('no carga el cdt') ||
      full.includes('no carga mi cdt') ||
      full.includes('no puedo ver el saldo') ||
      full.includes('no puedo ver mi certificado en la app') ||
      full.includes('no puedo ver mi certificado en la plataforma') ||
      (
        (full.includes('canales') || full.includes('canal') || full.includes('plataforma') || full.includes('aplicativo') || full.includes('aplicacion') || full.includes('app') || full.includes('portal') || full.includes('banca virtual') || full.includes('sucursal virtual') || full.includes('web') || full.includes('banca movil')) &&
        (full.includes('ver') || full.includes('consultar') || full.includes('aparece') || full.includes('carga') || full.includes('muestra') || full.includes('encuentro') || full.includes('figura')) &&
        !full.includes('solicito certificado') && !full.includes('necesito certificado') && !full.includes('expedir certificado') && !full.includes('solicitud de certificado') && !full.includes('envio de certificado') && !full.includes('enviar certificado')
      )
    );

  if (isVisualizacionCDT) {
    const ev = extractEvidence([
      'no puedo visualizar',
      'no aparece',
      'no puedo ver',
      'no visualizo',
      'no se visualiza',
      'visualiz',
      'desaparecio',
      'no se ve',
      'inconvenientes para consultar',
      'no puedo consultar',
      'no me muestra',
      'no puedo ver el saldo',
      'no encuentro'
    ]);
    return {
      matches: true,
      subcategoria: 'VISUALIZACIÓN',
      intencion: 'Problemas para visualizar, consultar o encontrar el CDT o su información en canales digitales, plataforma o aplicativo',
      problema: 'Inconvenientes para visualizar o consultar la información del CDT en canales digitales, app o plataforma',
      solicitud: 'Habilitación técnica y corrección en la visualización del CDT en los canales electrónicos',
      resumen: `Cliente no puede visualizar o consultar la información de su CDT en los canales digitales o aplicación móvil.`,
      evidencia: ev,
      producto_detectado: 'CDT',
      requiere_revision: false
    };
  }

  // -------------------------------------------------------------------------
  // 2. CERTIFICADOS TRIBUTARIOS
  // Solicitudes de certificados tributarios, información exógena, retenciones,
  // información reportada a la DIAN o documentos para declaraciones de impuestos.
  // Tiene prioridad sobre CERTIFICADO DE SALDO O DECEVAL cuando se solicitan fines fiscales.
  // -------------------------------------------------------------------------
  const isTributario =
    !isVisualizacionCDT && (
      full.includes('tributari') ||
      full.includes('retencion en la fuente') ||
      full.includes('retefuente') ||
      full.includes('declaracion de renta') ||
      full.includes('declarar renta') ||
      full.includes('para la renta') ||
      full.includes('fines tributarios') ||
      full.includes('fines fiscales') ||
      full.includes('soporte tributario') ||
      full.includes('soportes tributarios') ||
      full.includes('certificado fiscal') ||
      full.includes('certificados fiscales') ||
      full.includes('dian') ||
      full.includes('informacion exogena') ||
      full.includes('exogena') ||
      full.includes('certificado de retencion') ||
      full.includes('retencion aplicada') ||
      (full.includes('impuesto') && (full.includes('certificado') || full.includes('soporte') || full.includes('constancia')))
    );

  if (isTributario) {
    const ev = extractEvidence([
      'tributari',
      'retencion en la fuente',
      'retefuente',
      'declaracion de renta',
      'fiscal',
      'dian',
      'exogena'
    ]);
    return {
      matches: true,
      subcategoria: 'CERTIFICADOS TRIBUTARIOS',
      intencion: 'Solicitud de certificados tributarios de CDT para efectos fiscales y declaración de renta',
      problema: 'Inconveniente o solicitud de certificado tributario, retención en la fuente o soporte fiscal de CDT para declaración de renta',
      solicitud: 'Expedición, corrección y envío del certificado tributario o constancia de retención en la fuente del CDT',
      resumen: `Cliente solicita certificado tributario o de retención en la fuente de su CDT para declaración de renta.`,
      evidencia: ev,
      producto_detectado: 'CDT',
      requiere_revision: false
    };
  }

  // -------------------------------------------------------------------------
  // 3. CERTIFICADO DE SALDO O DECEVAL
  // Solicitudes de certificados de constitución, saldo del CDT a una fecha determinada,
  // información de saldo o documentos relacionados con DECEVAL, siempre que el problema
  // principal sea obtener el certificado o soporte documental.
  // -------------------------------------------------------------------------
  const isCertificadoSaldoDeceval =
    !isVisualizacionCDT && !isTributario && (
      full.includes('deceval') ||
      full.includes('constancia deceval') ||
      full.includes('soporte deceval') ||
      full.includes('certificado de saldo') ||
      full.includes('certificado del saldo') ||
      full.includes('certificacion de saldo') ||
      full.includes('certificado de constitucion') ||
      full.includes('certificacion de constitucion') ||
      full.includes('constancia de constitucion') ||
      full.includes('soporte de constitucion') ||
      full.includes('valores iniciales') ||
      full.includes('valor inicial') ||
      full.includes('saldo a fecha') ||
      full.includes('saldo a una fecha') ||
      full.includes('saldo a corte') ||
      full.includes('valores historicos') ||
      full.includes('valores actuales') ||
      full.includes('macrotitulo') ||
      full.includes('certificado de titularidad') ||
      full.includes('certificacion de titularidad') ||
      full.includes('constancia de inversion') ||
      full.includes('valores registrados') ||
      full.includes('cdt fisico') ||
      full.includes('titulo fisico') ||
      full.includes('papeleta de cdt') ||
      full.includes('copia del cdt') ||
      full.includes('extracto de mi cdt') ||
      full.includes('extracto del cdt') ||
      full.includes('estado de cuenta de mi cdt') ||
      full.includes('constancia del cdt') ||
      full.includes('soporte de mi cdt') ||
      full.includes('soporte del cdt') ||
      (
        (full.includes('solicito certificado') || full.includes('solicito una certificacion') || full.includes('solicitud de certificado') || full.includes('necesito certificado') || full.includes('requiero certificado') || full.includes('expedir certificado') || full.includes('generar certificado') || full.includes('copia de certificado')) &&
        (full.includes('saldo') || full.includes('constitucion') || full.includes('cdt') || full.includes('titulo') || full.includes('inversion')) &&
        !full.includes('tributari') && !full.includes('renta') && !full.includes('dian') && !full.includes('fiscal')
      ) ||
      (
        (full.includes('certificado') || full.includes('certificacion') || full.includes('constancia') || full.includes('soporte')) &&
        (full.includes('saldo') || full.includes('constitucion') || full.includes('titularidad') || full.includes('monto') || full.includes('inversion') || full.includes('deposito')) &&
        !full.includes('tributari') && !full.includes('renta') && !full.includes('dian') && !full.includes('fiscal')
      )
    );

  if (isCertificadoSaldoDeceval) {
    const ev = extractEvidence([
      'deceval',
      'certificado de saldo',
      'valores iniciales',
      'saldo a fecha',
      'valores historicos',
      'constancia deceval',
      'soporte deceval',
      'titularidad',
      'certificado'
    ]);
    return {
      matches: true,
      subcategoria: 'CERTIFICADO DE SALDO O DECEVAL',
      intencion: 'Solicitud de certificado de saldo, constancia Deceval o soporte de constitución del CDT',
      problema: 'Solicitud o inconveniente con certificado de saldo, constancia Deceval o información de valores de constitución del CDT',
      solicitud: 'Expedición y envío de certificado de saldo o constancia Deceval del CDT',
      resumen: `Cliente solicita certificado de saldo, constancia Deceval o valores de constitución de su CDT.`,
      evidencia: ev,
      producto_detectado: 'CDT',
      requiere_revision: false
    };
  }

  // -------------------------------------------------------------------------
  // 4. CANCELACIÓN
  // Regla obligatoria: Cuando el cliente DESEA CANCELAR o retirar anticipadamente su CDT,
  // pero todavía no se ha cumplido la fecha de vencimiento.
  // -------------------------------------------------------------------------
  const isCancelacionCDT =
    full.includes('cancelacion anticipada') ||
    full.includes('cancelar antes de la fecha') ||
    full.includes('cancelar antes del vencimiento') ||
    full.includes('cancelar antes de que se cumpla') ||
    full.includes('cancelar antes de tiempo') ||
    full.includes('cancelar antes del plazo') ||
    full.includes('retirar antes del vencimiento') ||
    full.includes('retirar antes del plazo') ||
    full.includes('retirar antes de tiempo') ||
    full.includes('retirar mi dinero antes') ||
    full.includes('retirar anticipadamente') ||
    full.includes('retiro anticipado') ||
    full.includes('sacar la plata antes') ||
    full.includes('sacar mi dinero antes') ||
    full.includes('sacar el dinero antes') ||
    full.includes('quiero cancelar mi cdt') ||
    full.includes('deseo cancelar mi cdt') ||
    full.includes('deseo cancelar el cdt') ||
    full.includes('necesito cancelar mi cdt') ||
    full.includes('solicito cancelar mi cdt') ||
    full.includes('solicito la cancelacion de mi cdt') ||
    full.includes('solicito la cancelacion anticipada') ||
    full.includes('no quiero continuar con el cdt') ||
    full.includes('no deseo continuar con el cdt') ||
    full.includes('condiciones para cancelar mi cdt') ||
    full.includes('condiciones para cancelar el cdt') ||
    full.includes('condiciones para cancelar') ||
    full.includes('no me permiten cancelar el cdt') ||
    full.includes('no me dejan cancelar el cdt') ||
    full.includes('no me dejan cancelar mi cdt') ||
    full.includes('penalidad por cancelar') ||
    full.includes('penalidad por cancelacion') ||
    full.includes('penalidad para cancelar') ||
    full.includes('desistir del cdt') ||
    full.includes('cerrar mi cdt') ||
    ((full.includes('cancelar') || full.includes('cancelacion') || full.includes('retirar')) &&
      (full.includes('antes') || full.includes('anticipad') || full.includes('plazo') || full.includes('vencimiento') || full.includes('deseo') || full.includes('quiero') || full.includes('solicito')));

  if (isCancelacionCDT) {
    const ev = extractEvidence([
      'cancelacion anticipada',
      'cancelar antes',
      'retirar antes',
      'quiero cancelar',
      'deseo cancelar',
      'solicito cancelar',
      'solicito la cancelacion',
      'no quiero continuar',
      'condiciones para cancelar'
    ]);
    return {
      matches: true,
      subcategoria: 'CANCELACIÓN',
      intencion: 'Solicitud de cancelación anticipada de CDT antes de la fecha de vencimiento',
      problema: 'Solicitud o inconformidad por trámite de cancelación anticipada o retiro de fondos del CDT antes de su vencimiento',
      solicitud: 'Autorización y liquidación anticipada del CDT antes de la fecha de vencimiento pactada',
      resumen: `Cliente solicita la cancelación anticipada o retiro de fondos de su CDT antes de la fecha de vencimiento.`,
      evidencia: ev,
      producto_detectado: 'CDT',
      requiere_revision: false
    };
  }

  // -------------------------------------------------------------------------
  // 3. PAGO
  // Regla obligatoria: Exclusivamente los casos en los que el CDT YA FUE CANCELADO O LIQUIDADO,
  // pero el cliente manifiesta que NO HA RECIBIDO EL DINERO correspondiente.
  // -------------------------------------------------------------------------
  const isPagoCDT =
    (mentionsCancellationOrMaturity && mentionsUnpaidMoney) ||
    full.includes('cancele mi cdt y no me') ||
    full.includes('cancele mi cdt y no he') ||
    full.includes('cancele mi cdt y no veo') ||
    full.includes('cdt ya fue cancelado pero no') ||
    full.includes('cdt cancelado y no recibi') ||
    full.includes('cdt cancelado pero no') ||
    full.includes('no me han pagado el cdt cancelado') ||
    full.includes('pago de mi cdt cancelado') ||
    full.includes('no recibi el dinero de mi cdt') ||
    full.includes('vencio mi cdt y no me') ||
    full.includes('vencio mi cdt y no he') ||
    full.includes('vencio el cdt y no') ||
    full.includes('cdt vencido y no recibi') ||
    full.includes('cdt vencido y no me han pagado') ||
    (mentionsCancellationOrMaturity && (full.includes('no me han entregado') || full.includes('no veo el pago') || full.includes('no recibi') || full.includes('no me han abonado') || full.includes('pago pendiente') || full.includes('no aparece el dinero') || full.includes('no me consignaron') || full.includes('no me transfirieron')));

  if (isPagoCDT) {
    const ev = extractEvidence([
      'no me han entregado el dinero',
      'no recibi el capital',
      'no veo el pago',
      'no me han abonado',
      'no me han pagado',
      'pago del cdt cancelado',
      'cancelado pero no',
      'cancele mi cdt'
    ]);
    return {
      matches: true,
      subcategoria: 'PAGO',
      intencion: 'Reclamación por no entrega o abono del dinero de CDT cancelado o liquidado',
      problema: 'CDT cancelado, liquidado o vencido sin que los recursos o capital hayan sido entregados o abonados al cliente',
      solicitud: 'Abono y entrega inmediata de los recursos correspondientes al CDT cancelado',
      resumen: `Cliente manifiesta que su CDT fue cancelado o liquidado pero no ha recibido el pago del dinero o capital.`,
      evidencia: ev,
      producto_detectado: 'CDT',
      requiere_revision: false
    };
  }

  // -------------------------------------------------------------------------
  // 2. RENOVACIÓN
  // Renovación automática, renovación que no se realizó, o inconformidad con condiciones al renovar.
  // -------------------------------------------------------------------------
  const isRenovacionCDT =
    full.includes('renovacion') ||
    full.includes('renovar') ||
    full.includes('renovaron') ||
    full.includes('renovo') ||
    full.includes('renovado') ||
    full.includes('cdt renovado') ||
    full.includes('se renovo solo') ||
    full.includes('se renovo sin') ||
    full.includes('se renovo automaticamente') ||
    full.includes('prorroga') ||
    full.includes('prorrogo') ||
    full.includes('prorrogado') ||
    full.includes('prorrogada');

  if (isRenovacionCDT) {
    const ev = extractEvidence([
      'renovacion automatica',
      'renovaron',
      'renovo',
      'no se renovo',
      'condiciones de renovacion',
      'renovacion',
      'renovar',
      'prorroga'
    ]);
    return {
      matches: true,
      subcategoria: 'RENOVACIÓN',
      intencion: 'Reclamación o consulta sobre el proceso o condiciones de renovación del CDT',
      problema: 'Inconformidad o solicitud sobre la renovación del CDT (automática, no realizada, no autorizada o cambio de condiciones)',
      solicitud: 'Aclaración, revisión, reversión o ajuste de las condiciones de renovación del CDT',
      resumen: `Cliente presenta reclamo o solicitud sobre la renovación de su CDT y las condiciones pactadas.`,
      evidencia: ev,
      producto_detectado: 'CDT',
      requiere_revision: false
    };
  }

  // -------------------------------------------------------------------------
  // 7. APERTURA
  // Constitución, apertura, creación o formalización de un CDT.
  // -------------------------------------------------------------------------
  const isAperturaMention =
    full.includes('apertura') ||
    full.includes('aperturar') ||
    full.includes('abrir mi cdt') ||
    full.includes('abrir un cdt') ||
    full.includes('abrir el cdt') ||
    full.includes('constitucion') ||
    full.includes('constituir') ||
    full.includes('creacion de cdt') ||
    full.includes('crear un cdt') ||
    full.includes('crear mi cdt') ||
    full.includes('formalizacion') ||
    full.includes('formalizar') ||
    full.includes('inconvenientes para abrir') ||
    full.includes('problemas para abrir') ||
    full.includes('no se constituyo') ||
    full.includes('no se formalizo') ||
    full.includes('debitaron pero no abrieron') ||
    full.includes('descontaron pero no crearon') ||
    full.includes('solicito la apertura');

  const isAperturaHistoricContextOnly =
    full.includes('al momento de la apertura') ||
    full.includes('en el momento de la apertura') ||
    full.includes('desde la apertura') ||
    full.includes('pactada en la apertura') ||
    full.includes('pactada al momento de la apertura') ||
    full.includes('acordada en la apertura') ||
    full.includes('condiciones de apertura');

  const isAperturaCDT =
    isAperturaMention &&
    !isAperturaHistoricContextOnly && (
      full.includes('solicito apertura') ||
      full.includes('solicito la apertura') ||
      full.includes('abrir') ||
      full.includes('aperturar') ||
      full.includes('inconvenientes para abrir') ||
      full.includes('problemas para abrir') ||
      full.includes('no se constituyo') ||
      full.includes('no se formalizo') ||
      full.includes('debitaron pero no') ||
      full.includes('descontaron pero no') ||
      full.includes('creacion de cdt') ||
      full.includes('crear un cdt') ||
      full.includes('crear mi cdt') ||
      full.includes('formalizacion') ||
      full.includes('formalizar') ||
      full.includes('constitucion de cdt') ||
      full.includes('constitucion del cdt') ||
      full.includes('apertura de cdt') ||
      full.includes('apertura de un cdt') ||
      full.includes('apertura del cdt') ||
      (full.includes('constitucion') && (full.includes('tramite') || full.includes('solicitud') || full.includes('firma') || full.includes('sucursal')))
    );

  if (isAperturaCDT) {
    const ev = extractEvidence([
      'apertura',
      'aperturar',
      'abrir',
      'constitucion',
      'constituir',
      'formalizacion',
      'creacion'
    ]);
    return {
      matches: true,
      subcategoria: 'APERTURA',
      intencion: 'Gestión de constitución o apertura formal de CDT',
      problema: 'Inconvenientes, demora o fallas en la apertura, constitución o formalización del CDT',
      solicitud: 'Constitución formal, confirmación y activación del CDT solicitado',
      resumen: `Cliente reporta inconvenientes o solicita la formalización y apertura de su CDT.`,
      evidencia: ev,
      producto_detectado: 'CDT',
      requiere_revision: false
    };
  }

  // -------------------------------------------------------------------------
  // 1. RENDIMIENTOS / INTERESES
  // Inconformidad con intereses o rendimientos, diferencias entre pactados y liquidados,
  // tasa, o rendimientos durante el periodo de inversión.
  // -------------------------------------------------------------------------
  const isRendimientosCDT =
    full.includes('rendimiento') ||
    full.includes('rendimientos') ||
    full.includes('rendimientos de cdt') ||
    full.includes('rendimiento de cdt') ||
    full.includes('interes') ||
    full.includes('intereses') ||
    full.includes('tasa de interes') ||
    full.includes('tasa pactada') ||
    full.includes('liquidacion de rendimientos') ||
    full.includes('liquidacion de intereses') ||
    full.includes('calculo de rendimientos') ||
    full.includes('calculo de intereses') ||
    full.includes('ganancia') ||
    full.includes('ganancias') ||
    full.includes('rentabilidad') ||
    full.includes('capitalizacion') ||
    full.includes('tasa');

  if (isRendimientosCDT) {
    const ev = extractEvidence([
      'rendimiento',
      'rendimientos',
      'intereses',
      'interes',
      'tasa de interes',
      'tasa pactada',
      'liquidacion',
      'calculo de rendimientos'
    ]);
    return {
      matches: true,
      subcategoria: 'RENDIMIENTOS / INTERESES',
      intencion: 'Inconformidad o reclamación sobre intereses o rendimientos liquidados de CDT',
      problema: 'Inconformidad con la liquidación de rendimientos, tasa de interés o intereses generados por el CDT vigente',
      solicitud: 'Revisión, aclaración y reliquidación de los intereses o rendimientos pactados del CDT',
      resumen: `Cliente expresa inconformidad con los rendimientos, tasa pactada o liquidación de intereses de su CDT.`,
      evidencia: ev,
      producto_detectado: 'CDT',
      requiere_revision: false
    };
  }

  // -------------------------------------------------------------------------
  // REGLA OBLIGATORIA: PREVENCIÓN DE REVISIÓN HUMANA O OTRAS PARA CDT
  // Si la descripción del cliente menciona CDT, la categoría principal debe ser CDT.
  // No clasificar como REVISIÓN HUMANA si el texto permite inferir el motivo.
  // Asignar la subcategoría más cercana según el contexto general (por ejemplo, si
  // hace una consulta general sobre su CDT, su estado o certificado, asignar
  // CERTIFICADO DE SALDO O DECEVAL o RENDIMIENTOS / INTERESES en lugar de mandarlo a REVISIÓN HUMANA).
  // Solo usar REVISIÓN HUMANA si el texto es ruido puro o carece por completo de sentido interpretable.
  // -------------------------------------------------------------------------
  const meaningfulWords = lower.replace(/[^a-z0-9áéíóúüñ\s]/gi, ' ').split(/\s+/).filter(w => w.length > 2);
  const cleanTrimmed = lower.replace(/[^a-z0-9áéíóúüñ\s]/gi, ' ').replace(/\s+/g, ' ').trim();
  const isNoiseOrEmpty =
    meaningfulWords.length <= 2 ||
    cleanTrimmed === 'tengo un cdt en el banco' ||
    cleanTrimmed === 'tengo un cdt' ||
    cleanTrimmed === 'mi cdt' ||
    cleanTrimmed === 'cdt';

  if (isNoiseOrEmpty) {
    return {
      matches: true,
      subcategoria: 'INFORMACIÓN INSUFICIENTE',
      intencion: 'Requerimiento sobre CDT con información insuficiente para identificar el motivo',
      problema: 'El expediente menciona CDT pero no proporciona información suficiente para determinar el motivo de la reclamación',
      solicitud: 'Contacto con el cliente para aclarar el requerimiento específico sobre su CDT',
      resumen: `Expediente de CDT requiere revisión humana por descripción insuficiente.`,
      evidencia: extractCleanEvidence(text || '', 180),
      producto_detectado: 'CDT',
      requiere_revision: true,
      motivo_revision: 'El expediente menciona CDT pero no proporciona información suficiente para determinar el motivo específico de la reclamación.'
    };
  }

  // If text has financial, yield, investment or monetary terms, assign RENDIMIENTOS / INTERESES
  if (
    lower.includes('dinero') ||
    lower.includes('plata') ||
    lower.includes('recursos') ||
    lower.includes('valor') ||
    lower.includes('cuanto') ||
    lower.includes('inversion') ||
    lower.includes('ganar') ||
    lower.includes('liquid')
  ) {
    return {
      matches: true,
      subcategoria: 'RENDIMIENTOS / INTERESES',
      intencion: 'Consulta o requerimiento sobre valores, rendimientos o liquidación de CDT',
      problema: 'Consulta o aclaración sobre los valores, rendimientos o liquidación de su CDT',
      solicitud: 'Aclaración detallada sobre los valores, rendimientos o estado de liquidación de su CDT',
      resumen: generateConciseSummary(text, 'CDT', 'RENDIMIENTOS / INTERESES', 'CDT', 'Consulta o solicita aclaración sobre valores o rendimientos de su CDT.'),
      evidencia: extractEvidence(['cdt', 'inversion', 'dinero', 'plata', 'recursos', 'valor']),
      producto_detectado: 'CDT',
      requiere_revision: false
    };
  }

  // Otherwise, default contextual assignment is CERTIFICADO DE SALDO O DECEVAL
  return {
    matches: true,
    subcategoria: 'CERTIFICADO DE SALDO O DECEVAL',
    intencion: 'Consulta o solicitud de información, certificado o soporte de su CDT',
    problema: 'Solicitud de información general, certificado o soporte sobre el estado de su CDT',
    solicitud: 'Suministro de información, certificado de saldo o soporte correspondiente al CDT',
    resumen: generateConciseSummary(text, 'CDT', 'CERTIFICADO DE SALDO O DECEVAL', 'CDT', 'Consulta o solicita información o soporte sobre su CDT.'),
    evidencia: extractEvidence(['cdt', 'certificado', 'titulo', 'deposito']),
    producto_detectado: 'CDT',
    requiere_revision: false
  };
}

/**
 * Deep contextual detection and subcategorization for CONDICIONES (CARTERA / CRÉDITOS)
 */
export function detectCondicionesCredito(
  text: string,
  submotivo: string,
  detectedProduct: string
): {
  matches: boolean;
  subcategoria: string;
  intencion: string;
  problema: string;
  solicitud: string;
  resumen: string;
  evidencia: string;
  producto_detectado: string;
} {
  const cleanText = cleanTextForClassification(text || '');
  const lower = cleanText.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const submotivoLower = (submotivo || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const full = `${lower} ${submotivoLower}`;

  // Helper to extract clean, word-safe evidence without CRM headers
  const extractEvidence = (keywords: string[]): string => extractCleanKeywordEvidence(text || '', keywords, 180);

  // 1. DISAMBIGUATIONS & EXCLUSIONS
  // Neutralizar "compra(s) de cartera", "oferta de compra de cartera" y "consolidación de deuda/cartera"
  // como operación de Tarjeta de Crédito (se clasifica en TARJETAS > DIFERIDOS Y FINANCIACIÓN),
  // salvo que el expediente declare expresamente un crédito de cartera distinto.
  const isCompraCarteraTC =
    /\b(?:oferta\s+de\s+)?compras?\s+de\s+cartera\b|\bconsolidacion\s+de\s+(?:deuda|cartera)\b/i.test(full) &&
    !/\b(?:credito\s+(?:hipotecario|de\s+vivienda|de\s+vehiculo|de\s+consumo|libre\s+(?:inversion|destino)|libranza)|leasing|libranza|crediservice)\b/i.test(
      sanitizeNonCarteraMentions(full)
    );
  if (isCompraCarteraTC) {
    return { matches: false, subcategoria: '', intencion: '', problema: '', solicitud: '', resumen: '', evidencia: '', producto_detectado: '' };
  }

  // Pure request for contract copy without dispute
  const isContractCopyOnly =
    (full.includes('copia de mi contrato') ||
     full.includes('copia del contrato') ||
     full.includes('copia de contrato') ||
     full.includes('copia pagare') ||
     full.includes('solicito mi contrato') ||
     full.includes('envio de mi contrato') ||
     full.includes('copia de pagare') ||
     full.includes('copia del pagare')) &&
    !(
      full.includes('no acepto') ||
      full.includes('no estoy de acuerdo') ||
      full.includes('inconform') ||
      full.includes('reclamo') ||
      full.includes('cambiaron') ||
      full.includes('modificaron') ||
      full.includes('no es la que') ||
      full.includes('no coincide') ||
      full.includes('no corresponde') ||
      full.includes('distint') ||
      full.includes('diferente') ||
      full.includes('no respetaron') ||
      full.includes('sin autorizacion')
    );

  if (isContractCopyOnly) {
    return { matches: false, subcategoria: '', intencion: '', problema: '', solicitud: '', resumen: '', evidencia: '', producto_detectado: '' };
  }

  // Pure request for credit information without dispute
  const isInfoOnly =
    (full.includes('solicito informacion sobre mi credito') ||
     full.includes('solicito informacion de mi credito') ||
     full.includes('informacion sobre como funciona') ||
     full.includes('como funciona un credito') ||
     full.includes('como funciona el credito') ||
     full.includes('solicito informacion sobre') ||
     full.includes('certificado de deuda') ||
     full.includes('certificado de saldo')) &&
    !(
      full.includes('no acepto') ||
      full.includes('no estoy de acuerdo') ||
      full.includes('inconform') ||
      full.includes('reclamo') ||
      full.includes('cambiaron') ||
      full.includes('modificaron') ||
      full.includes('no corresponde') ||
      full.includes('no coinciden') ||
      full.includes('no son las') ||
      full.includes('no respetaron') ||
      full.includes('diferente') ||
      full.includes('superior')
    );

  if (isInfoOnly) {
    return { matches: false, subcategoria: '', intencion: '', problema: '', solicitud: '', resumen: '', evidencia: '', producto_detectado: '' };
  }

  // Pure late interest without rate/contract grievance
  const isLateInterestOnly =
    (full.includes('intereses de mora') ||
     full.includes('interes de mora') ||
     full.includes('intereses moratorios') ||
     full.includes('interes moratorio') ||
     full.includes('cobro de mora')) &&
    !(
      full.includes('tasa') ||
      full.includes('condicion') ||
      full.includes('plazo') ||
      full.includes('pactad') ||
      full.includes('ofrecid') ||
      full.includes('migrac')
    );

  if (isLateInterestOnly) {
    return { matches: false, subcategoria: '', intencion: '', problema: '', solicitud: '', resumen: '', evidencia: '', producto_detectado: '' };
  }

  // Pure credit card management fee without credit conditions grievance
  const isCuotaManejoPure =
    (full.includes('cuota de manejo') || full.includes('cuotas de manejo')) &&
    !(
      full.includes('tasa') ||
      full.includes('condiciones de mi credito') ||
      full.includes('condiciones del credito') ||
      full.includes('plazo del credito') ||
      full.includes('condiciones del leasing')
    );

  if (isCuotaManejoPure) {
    return { matches: false, subcategoria: '', intencion: '', problema: '', solicitud: '', resumen: '', evidencia: '', producto_detectado: '' };
  }

  // REGLA OBLIGATORIA (TARJETAS DE CRÉDITO):
  // PROHIBIDO clasificar solicitudes de cancelación de tarjeta de crédito o cierre de plástico como CONDICIONES,
  // incluso cuando el cliente mencione inconformidad o desacuerdo con las condiciones como antecedente.
  const cardCancelCheck = detectCancelacionProductoOTarjeta(text, submotivo, detectedProduct);
  if (cardCancelCheck.matches) {
    return { matches: false, subcategoria: '', intencion: '', problema: '', solicitud: '', resumen: '', evidencia: '', producto_detectado: '' };
  }

  // Operational credit card issues (blocking, plastic delivery, activation, cupo, LATAM/miles) belong to TARJETAS/PRODUCTOS, not CONDICIONES
  const isCardOperationalIssue =
    (full.includes('tarjeta') || full.includes('plastico') || detectedProduct === 'TARJETA DE CRÉDITO') &&
    (
      full.includes('bloqueo') ||
      full.includes('bloquear') ||
      full.includes('desbloqueo') ||
      full.includes('no me ha llegado la tarjeta') ||
      full.includes('no he recibido mi tarjeta') ||
      full.includes('entrega de tarjeta') ||
      full.includes('reposicion de tarjeta') ||
      full.includes('activar mi tarjeta') ||
      full.includes('activacion de tarjeta') ||
      full.includes('millas') ||
      full.includes('socio latam') ||
      full.includes('latam') ||
      full.includes('aumento de cupo') ||
      full.includes('avances')
    ) &&
    !full.includes('tasa') &&
    !full.includes('condiciones comerciales') &&
    !full.includes('condiciones pactadas');

  if (isCardOperationalIssue) {
    return { matches: false, subcategoria: '', intencion: '', problema: '', solicitud: '', resumen: '', evidencia: '', producto_detectado: '' };
  }

  // Rule 3c: If migration/integration is mentioned ONLY as historical background while client requests extracts/certificates/payments/etc., do NOT hijack as CONDICIONES
  if (isMigrationHistoricalBackgroundOnly(text)) {
    return { matches: false, subcategoria: '', intencion: '', problema: '', solicitud: '', resumen: '', evidencia: '', producto_detectado: '' };
  }

  // Product resolution (Rule 3a: whole-word vehicle check, never substring "auto")
  let prod = 'CRÉDITO / CARTERA';
  if (full.includes('leasing')) prod = 'LEASING';
  else if (full.includes('vivienda') || full.includes('hipotecari')) prod = 'CRÉDITO DE VIVIENDA';
  else if (full.includes('libre inversion') || full.includes('libre inversión')) prod = 'CRÉDITO DE LIBRE INVERSIÓN';
  else if (full.includes('rotativo')) prod = 'CRÉDITO ROTATIVO';
  else if (hasVehicleCreditMention(full)) prod = 'CRÉDITO DE VEHÍCULO';
  else if (full.includes('consumo')) prod = 'CRÉDITO DE CONSUMO';
  else if (full.includes('libranza')) prod = 'LIBRANZA';
  else if (detectedProduct && detectedProduct !== 'NO ESPECIFICADO') prod = normalizeProductName(detectedProduct);

  // 2. DETECTOR TRIGGERS

  // A. Tasa de Interés / Cambio de Tasa signals
  const hasRateKeywords =
    full.includes('tasa de interes') ||
    full.includes('tasa de mi credito') ||
    full.includes('tasa de mi obligacion') ||
    full.includes('tasa asignada') ||
    full.includes('tasa que me colocaron') ||
    full.includes('tasa que me asignaron') ||
    full.includes('tasa que le asignaron') ||
    full.includes('tasa que tenia') ||
    full.includes('esa tasa no es la acordada') ||
    full.includes('tasa no es la acordada') ||
    full.includes('tasa diferente') ||
    full.includes('tasa incorrecta') ||
    full.includes('tasa errada') ||
    full.includes('tasa superior') ||
    full.includes('tasa del contrato') ||
    full.includes('tasa preferencial') ||
    full.includes('tasa fija') ||
    full.includes('tasa variable') ||
    full.includes('tasa efectiva anual') ||
    full.includes('tasa nominal') ||
    full.includes('cambio de tasa') ||
    full.includes('cambiaron la tasa') ||
    full.includes('cambio la tasa') ||
    full.includes('modificaron la tasa') ||
    full.includes('aumentaron la tasa') ||
    full.includes('aumento de tasa') ||
    full.includes('aumento la tasa') ||
    full.includes('subieron la tasa') ||
    full.includes('incrementaron la tasa') ||
    full.includes('revisar la tasa') ||
    full.includes('revisen la tasa') ||
    full.includes('no acepto la tasa') ||
    full.includes('no acepto esa tasa') ||
    full.includes('no acepto esta tasa') ||
    full.includes('no estoy de acuerdo con la tasa') ||
    full.includes('desacuerdo con la tasa') ||
    full.includes('inconforme con la tasa') ||
    full.includes('intereses no corresponde a la tasa') ||
    full.includes('intereses no corresponden a la tasa') ||
    (full.includes('tasa') && (
      full.includes('no es la que') ||
      full.includes('no corresponde') ||
      full.includes('otra') ||
      full.includes('cobrando de mas') ||
      full.includes('muy alta') ||
      full.includes('pactada') ||
      full.includes('ofrecida') ||
      full.includes('acordada')
    ));

  // B. Plazo del crédito signals
  const hasTermKeywords =
    full.includes('plazo asignado') ||
    full.includes('plazo del credito') ||
    full.includes('plazo de mi credito') ||
    full.includes('modificaron el plazo') ||
    full.includes('cambiaron el plazo') ||
    full.includes('plazo diferente') ||
    full.includes('tiempo de financiacion') ||
    full.includes('mas cuotas de las pactadas') ||
    full.includes('mas cuotas de las acordadas') ||
    full.includes('ampliacion o modificacion del plazo') ||
    full.includes('modificacion del plazo') ||
    (full.includes('plazo') && (
      full.includes('no estoy de acuerdo') ||
      full.includes('no acepto') ||
      full.includes('inconforme') ||
      full.includes('acordado') ||
      full.includes('pactado') ||
      full.includes('ofrecido')
    ));

  // C. Valor de cuota por condiciones signals
  const hasInstallmentConditionKeywords =
    full.includes('cuota mensual quedo mas alta de lo informado') ||
    full.includes('cuota mas alta de lo informado') ||
    full.includes('cuota mas alta de lo pactado') ||
    full.includes('cuota mas alta de lo ofrecido') ||
    full.includes('valor de la cuota no corresponde a lo acordado') ||
    full.includes('cuota no corresponde a lo acordado') ||
    full.includes('cuota no corresponde a lo pactado') ||
    full.includes('cuota quedo diferente a la pactada') ||
    full.includes('cuota diferente a la pactada') ||
    full.includes('cuota diferente a la acordada') ||
    full.includes('modificaron la cuota despues de cambiar las condiciones') ||
    full.includes('ofrecieron una cuota diferente') ||
    full.includes('plan de pagos no respeta las condiciones') ||
    full.includes('plan de pago no respeta las condiciones') ||
    (full.includes('cuota') && (
      full.includes('diferente a la pactada') ||
      full.includes('distinta a la pactada') ||
      full.includes('no corresponde a lo pactado') ||
      full.includes('no corresponde a lo acordado') ||
      full.includes('no es la pactada') ||
      full.includes('no es la acordada') ||
      full.includes('no es la que me ofrecieron')
    ));

  // D. Modalidad de financiación signals
  const hasModalityKeywords =
    full.includes('modalidad del credito') ||
    full.includes('modalidad de credito') ||
    full.includes('modalidad diferente') ||
    full.includes('condiciones de financiacion') ||
    full.includes('forma de financiacion') ||
    full.includes('financiacion aplicada no corresponde') ||
    full.includes('forma de liquidar mi credito') ||
    full.includes('condiciones del producto contratado');

  // E. Migración signals (Rule 3c: require actual change/dispute in conditions/rate/quota/term after migration, NEVER historical background alone)
  const hasConditionChangeCueWithMigration =
    full.includes('condicion') ||
    full.includes('tasa') ||
    full.includes('plazo') ||
    full.includes('cambiaron') ||
    full.includes('cambio') ||
    full.includes('modificaron') ||
    full.includes('aumentaron') ||
    full.includes('subieron') ||
    full.includes('diferente') ||
    full.includes('inconform') ||
    full.includes('no respetaron');

  const hasMigrationKeywords =
    !isMigrationHistoricalBackgroundOnly(text) &&
    hasConditionChangeCueWithMigration &&
    (full.includes('despues de la migracion') ||
      full.includes('tras la migracion') ||
      full.includes('proceso de migracion') ||
      full.includes('migracion cambiaron') ||
      full.includes('cambio despues de una migracion') ||
      ((full.includes('migrac') || full.includes('integrac')) &&
        (full.includes('condicion') ||
          full.includes('tasa') ||
          full.includes('cuota') ||
          full.includes('plazo'))));

  // F. Condiciones comerciales signals
  const hasCommercialKeywords =
    full.includes('condiciones comerciales') ||
    full.includes('no respetaron las condiciones comerciales') ||
    full.includes('no cumplieron las condiciones comerciales') ||
    full.includes('condiciones al momento de la solicitud') ||
    (full.includes('beneficios') && (full.includes('no aplicaron') || full.includes('no cumplieron') || full.includes('ofrecieron beneficios')));

  // G. Condiciones pactadas no respetadas signals
  const hasBrokenPactKeywords =
    full.includes('no respetaron lo que me habian informado') ||
    full.includes('no respetaron lo informado') ||
    full.includes('las condiciones que me aplicaron no son las que me ofrecieron') ||
    full.includes('condiciones que me aplicaron no son') ||
    full.includes('condiciones distintas a las pactadas') ||
    full.includes('condiciones diferentes a las pactadas') ||
    full.includes('no respetaron lo pactado') ||
    full.includes('no respetaron lo acordado') ||
    full.includes('no respetaron la negociacion inicial') ||
    full.includes('condiciones aprobadas no coinciden') ||
    full.includes('condiciones aprobadas distintas') ||
    full.includes('condiciones que me ofrecieron') ||
    full.includes('ofrecieron unas condiciones diferentes') ||
    full.includes('condiciones distintas a las acordadas');

  // H. Cambio de condiciones signals
  const hasConditionChangeKeywords =
    full.includes('cambiaron las condiciones') ||
    full.includes('cambio de condiciones') ||
    full.includes('cambiaron condiciones') ||
    full.includes('modificaron unilateralmente') ||
    full.includes('modificacion unilateral') ||
    full.includes('modificaron las condiciones') ||
    full.includes('no acepto las nuevas condiciones') ||
    full.includes('nuevas condiciones') ||
    full.includes('no fui informado del cambio') ||
    full.includes('tenia unas condiciones y ahora aparecen otras') ||
    full.includes('aparecen otras condiciones') ||
    full.includes('respeten las condiciones originales') ||
    full.includes('modificacion aplicada');

  // I. General credit conditions dissatisfaction
  const hasGeneralConditionsKeywords =
    full.includes('no estoy de acuerdo con las condiciones de mi credito') ||
    full.includes('no acepto las condiciones de mi producto') ||
    full.includes('no estoy conforme con mi credito') ||
    full.includes('no estoy de acuerdo con las condiciones del leasing') ||
    full.includes('no estoy conforme con las condiciones') ||
    full.includes('no estoy de acuerdo con las condiciones') ||
    full.includes('desacuerdo con las condiciones') ||
    full.includes('inconforme con las condiciones') ||
    (full.includes('condiciones') && (
      full.includes('credito') ||
      full.includes('prestamo') ||
      full.includes('leasing') ||
      full.includes('obligacion') ||
      full.includes('libranza')
    ) && (
      full.includes('no estoy de acuerdo') ||
      full.includes('no acepto') ||
      full.includes('inconform') ||
      full.includes('reclamo') ||
      full.includes('disconform')
    ));

  const isCondicionesMatch =
    hasMigrationKeywords ||
    hasRateKeywords ||
    hasTermKeywords ||
    hasInstallmentConditionKeywords ||
    hasModalityKeywords ||
    hasCommercialKeywords ||
    hasBrokenPactKeywords ||
    hasConditionChangeKeywords ||
    hasGeneralConditionsKeywords;

  if (!isCondicionesMatch) {
    return { matches: false, subcategoria: '', intencion: '', problema: '', solicitud: '', resumen: '', evidencia: '', producto_detectado: '' };
  }

  // 3. SUBCATEGORY DETERMINATION (Hierarchical / Exact)
  let sub = 'OTRAS CONDICIONES DEL CRÉDITO';
  let intencion = 'Revisión y aclaración de condiciones pactadas del crédito';
  let problema = 'Discrepancia o inconformidad con condiciones del crédito';
  let solicitud = 'Revisión y ajuste a las condiciones ofrecidas y pactadas';
  let matchedKws: string[] = ['condiciones'];

  if (hasMigrationKeywords) {
    sub = 'CONDICIONES DESPUÉS DE MIGRACIÓN';
    intencion = 'Inconformidad con cambio de tasa, cuota o condiciones tras migración de la obligación';
    problema = 'Modificación de condiciones del crédito posterior a proceso de migración o cesión';
    solicitud = 'Restablecer condiciones originales previas a la migración de la obligación';
    matchedKws = ['migracion', 'tras la migracion', 'despues de la migracion'];
  } else if (
    full.includes('aumentaron la tasa') ||
    full.includes('aumento de tasa') ||
    full.includes('aumento la tasa') ||
    full.includes('subieron la tasa') ||
    full.includes('incrementaron la tasa') ||
    full.includes('cambiaron la tasa') ||
    full.includes('cambio de tasa') ||
    full.includes('tasa no es la que tenia') ||
    full.includes('tasa que tenia anteriormente') ||
    full.includes('tasa fija se convirtio en variable') ||
    full.includes('tasa fija y me aplicaron una variable') ||
    full.includes('tasa fija a variable') ||
    full.includes('no me explicaron el cambio de tasa')
  ) {
    sub = 'CAMBIO DE TASA';
    intencion = 'Reclamo por incremento, modificación o conversión de tasa fija a variable';
    problema = 'Aumento o cambio unilateral de la tasa de interés de la obligación';
    solicitud = 'Ajustar la tasa de interés a la pactada y reliquidar valores cobrados en exceso';
    matchedKws = ['aumentaron la tasa', 'cambiaron la tasa', 'tasa fija', 'variable', 'cambio de tasa', 'tasa no es la que tenia'];
  } else if (hasRateKeywords) {
    sub = 'TASA DE INTERÉS';
    intencion = 'Inconformidad con la tasa de interés asignada o aplicada al crédito';
    problema = 'Tasa de interés aplicada diferente o superior a la pactada u ofrecida';
    solicitud = 'Revisión y aplicación de la tasa de interés acordada en la adquisición del crédito';
    matchedKws = ['tasa de interes', 'no acepto la tasa', 'tasa que me colocaron', 'tasa incorrecta', 'tasa superior', 'tasa acordada'];
  } else if (hasTermKeywords) {
    sub = 'PLAZO DEL CRÉDITO';
    intencion = 'Inconformidad por modificación del plazo o número de cuotas del crédito';
    problema = 'Plazo asignado o número de cuotas no corresponde al tiempo acordado';
    solicitud = 'Ajuste del plazo y número de cuotas a los términos pactados';
    matchedKws = ['modificaron el plazo', 'plazo asignado', 'plazo del credito', 'mas cuotas de las pactadas'];
  } else if (hasInstallmentConditionKeywords) {
    sub = 'VALOR DE CUOTA POR CONDICIONES';
    intencion = 'Inconformidad con valor de cuota mensual que no respeta las condiciones acordadas';
    problema = 'Cuota mensual liquidada por valor superior o diferente al pactado según condiciones';
    solicitud = 'Ajustar el valor de la cuota mensual a las condiciones pactadas';
    matchedKws = ['cuota quedo diferente a la pactada', 'cuota mas alta de lo informado', 'plan de pagos no respeta las condiciones'];
  } else if (hasModalityKeywords) {
    sub = 'MODALIDAD DE FINANCIACIÓN';
    intencion = 'Desacuerdo con la modalidad de crédito o forma de liquidación aplicada';
    problema = 'Modalidad de crédito o condiciones de financiación distintas a las ofrecidas';
    solicitud = 'Ajustar la modalidad y forma de liquidación a lo ofrecido inicialmente';
    matchedKws = ['modalidad del credito', 'condiciones de financiacion', 'forma de liquidar'];
  } else if (hasCommercialKeywords) {
    sub = 'CONDICIONES COMERCIALES';
    intencion = 'Reclamo por incumplimiento de condiciones comerciales o beneficios ofrecidos';
    problema = 'No aplicación de beneficios o condiciones comerciales informadas en la solicitud';
    solicitud = 'Cumplimiento de las condiciones comerciales y beneficios ofrecidos';
    matchedKws = ['condiciones comerciales', 'beneficios que no aplicaron', 'oferta comercial'];
  } else if (hasBrokenPactKeywords) {
    sub = 'CONDICIONES PACTADAS NO RESPETADAS';
    intencion = 'Inconformidad porque las condiciones aplicadas no corresponden a las acordadas';
    problema = 'Incumplimiento de las condiciones acordadas o negociación inicial del crédito';
    solicitud = 'Respetar las condiciones aprobadas y pactadas al adquirir la obligación';
    matchedKws = ['no respetaron lo que me habian informado', 'condiciones distintas a las pactadas', 'no respetaron lo pactado'];
  } else if (hasConditionChangeKeywords) {
    sub = 'CAMBIO DE CONDICIONES';
    intencion = 'Inconformidad por modificación unilateral de las condiciones de la obligación';
    problema = 'Cambio unilateral de condiciones del crédito sin previo aviso o autorización';
    solicitud = 'Restablecer las condiciones contractuales originales de la obligación';
    matchedKws = ['cambiaron las condiciones', 'modificaron unilateralmente', 'nuevas condiciones'];
  } else {
    sub = 'OTRAS CONDICIONES DEL CRÉDITO';
    intencion = 'Inconformidad o desacuerdo general con las condiciones del crédito';
    problema = `Inconformidad con las condiciones aplicadas en ${prod.toLowerCase()}`;
    solicitud = 'Revisión y aclaración integral de las condiciones del crédito';
    matchedKws = ['condiciones de mi credito', 'condiciones del leasing', 'condiciones'];
  }

  const evidencia = extractEvidence(matchedKws);

  return {
    matches: true,
    subcategoria: sub,
    intencion,
    problema,
    solicitud,
    resumen: generateConciseSummary(text, 'CONDICIONES', sub, prod, `Cliente manifiesta inconformidad con ${sub.toLowerCase()} en su obligación crediticia.`),
    evidencia,
    producto_detectado: prod
  };
}

/**
 * Deep contextual detection for voluntary or pending cancellation of Credit Cards & Products.
 * Strictly distinguishes:
 * - Card / product cancellation & pending cancellation -> PRODUCTOS > CANCELACIÓN DE PRODUCTOS
 * - Debt / obligation payoff ("cancelación de deuda/obligación") -> NOT card closure
 * - Card blocking without cancellation ("bloqueo temporal/preventivo") -> TARJETAS > PLÁSTICO Y BLOQUEO
 * - Management fee charged after prior cancellation -> CUOTAS DE MANEJO > COBRO POSTERIOR A CANCELACIÓN
 */
export function detectCancelacionProductoOTarjeta(
  text: string,
  submotivo: string,
  detectedProduct: string
): {
  matches: boolean;
  isPendingCancellation: boolean;
  producto_detectado: string;
  resumen: string;
  intencion: string;
  problema: string;
  solicitud: string;
  evidencia: string;
} {
  const cleanText = cleanTextForClassification(text || '');
  const lower = cleanText.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const subLower = (submotivo || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const full = `${lower} ${subLower}`;

  // Exclusions: CDT, Seguros, and Cuota de manejo post-cancellation have their own dedicated rules
  if (
    /\bcdt\b/i.test(lower) ||
    lower.includes('certificado de deposito') ||
    lower.includes('certificado a termino') ||
    lower.includes('deceval')
  ) {
    return { matches: false, isPendingCancellation: false, producto_detectado: '', resumen: '', intencion: '', problema: '', solicitud: '', evidencia: '' };
  }

  const isSeguroCancel =
    (lower.includes('seguro') || lower.includes('poliza')) &&
    !lower.includes('cancelar mi tarjeta') &&
    !lower.includes('cancelar la tarjeta') &&
    !lower.includes('cerrar mi tarjeta') &&
    !lower.includes('dar de baja el plastico') &&
    !lower.includes('dar de baja mi tarjeta');
  if (isSeguroCancel) {
    return { matches: false, isPendingCancellation: false, producto_detectado: '', resumen: '', intencion: '', problema: '', solicitud: '', evidencia: '' };
  }

  // If the customer is complaining about a cuota de manejo charged AFTER cancelling, keep CUOTAS DE MANEJO
  const isPostCancelManagementFee =
    (lower.includes('cuota de manejo') || lower.includes('cuotas de manejo') || lower.includes('tarifa de manejo')) &&
    (lower.includes('cobr') || lower.includes('devol') || lower.includes('reintegr') || lower.includes('revers')) &&
    !lower.includes('quiero cancelar mi tarjeta') &&
    !lower.includes('solicito cancelar mi tarjeta') &&
    !lower.includes('deseo cerrar mi tarjeta') &&
    !lower.includes('dar de baja el plastico') &&
    !lower.includes('sigue activa despues de solicitar su cancelacion') &&
    !lower.includes('no me han realizado la cancelacion') &&
    !lower.includes('confirmar que mi tarjeta quedo cancelada');
  if (isPostCancelManagementFee) {
    return { matches: false, isPendingCancellation: false, producto_detectado: '', resumen: '', intencion: '', problema: '', solicitud: '', evidencia: '' };
  }

  // Exclude debt/obligation payoff ("cancelación de deuda / obligación / pago total del crédito")
  const isDebtPayoff =
    (lower.includes('cancelacion de la deuda') ||
      lower.includes('cancelacion de mi deuda') ||
      lower.includes('cancelacion de deuda') ||
      lower.includes('cancelacion de la obligacion') ||
      lower.includes('cancelacion de mi obligacion') ||
      lower.includes('cancelacion de obligacion') ||
      lower.includes('cancelacion total del credito') ||
      lower.includes('cancelar la deuda') ||
      lower.includes('cancelar mi deuda') ||
      lower.includes('cancelar la obligacion') ||
      lower.includes('cancelar el saldo total') ||
      lower.includes('cancelar la totalidad del credito') ||
      lower.includes('paz y salvo por cancelacion de la deuda')) &&
    !lower.includes('cancelar mi tarjeta') &&
    !lower.includes('cancelar la tarjeta') &&
    !lower.includes('cerrar mi tarjeta') &&
    !lower.includes('dar de baja el plastico');
  if (isDebtPayoff) {
    return { matches: false, isPendingCancellation: false, producto_detectado: '', resumen: '', intencion: '', problema: '', solicitud: '', evidencia: '' };
  }

  // Exclude automatic debit cancellation ("cancelar el débito automático") -> belongs to PAGOS / ABONOS > DÉBITOS AUTOMÁTICOS
  const isAutoDebitCancel =
    (lower.includes('debito automatico') || lower.includes('domiciliacion')) &&
    !lower.includes('cancelar mi tarjeta') &&
    !lower.includes('cancelar la tarjeta') &&
    !lower.includes('cancelar mi cuenta') &&
    !lower.includes('cancelar la cuenta') &&
    !lower.includes('cerrar mi cuenta') &&
    !lower.includes('cerrar la cuenta');
  if (isAutoDebitCancel) {
    return { matches: false, isPendingCancellation: false, producto_detectado: '', resumen: '', intencion: '', problema: '', solicitud: '', evidencia: '' };
  }

  // Exclude pure blocking without cancellation intent
  const hasCancelSignal =
    lower.includes('cancelar') ||
    lower.includes('cancelacion') ||
    lower.includes('cancelada') ||
    lower.includes('cancelado') ||
    lower.includes('cerrar mi tarjeta') ||
    lower.includes('cerrar la tarjeta') ||
    lower.includes('cerrar mi cuenta') ||
    lower.includes('cerrar la cuenta') ||
    lower.includes('cierre de tarjeta') ||
    lower.includes('cierre de mi tarjeta') ||
    lower.includes('cierre de cuenta') ||
    lower.includes('cierre de producto') ||
    lower.includes('dar de baja') ||
    lower.includes('no deseo continuar con el producto') ||
    lower.includes('no deseo continuar con la tarjeta') ||
    lower.includes('no quiero continuar con el producto') ||
    lower.includes('no quiero continuar con la tarjeta') ||
    lower.includes('no continuar con la tarjeta') ||
    lower.includes('no continuar con el producto') ||
    lower.includes('terminar el producto') ||
    lower.includes('terminar con el producto') ||
    lower.includes('terminar con mi tarjeta') ||
    lower.includes('terminar contrato') ||
    lower.includes('terminacion del producto') ||
    lower.includes('terminacion de tarjeta');

  if (!hasCancelSignal) {
    return { matches: false, isPendingCancellation: false, producto_detectado: '', resumen: '', intencion: '', problema: '', solicitud: '', evidencia: '' };
  }

  const mentionsCard =
    lower.includes('tarjeta') ||
    lower.includes('plastico') ||
    lower.includes('visa') ||
    lower.includes('mastercard') ||
    lower.includes('amex') ||
    subLower.includes('tarjeta') ||
    detectedProduct === 'TARJETA DE CRÉDITO' ||
    detectedProduct === 'TARJETA DÉBITO';

  const mentionsAccountOrProduct =
    lower.includes('cuenta') ||
    lower.includes('producto') ||
    lower.includes('contrato');

  // Explicit card cancellation expressions (even without repeating "tarjeta" when product context confirms card/product)
  const isExplicitCardOrProductCancel =
    lower.includes('quiero cancelar mi tarjeta') ||
    lower.includes('solicito cancelar mi tarjeta') ||
    lower.includes('solicito la cancelacion de mi tarjeta') ||
    lower.includes('solicito la cancelacion de la tarjeta') ||
    lower.includes('deseo cancelar mi tarjeta') ||
    lower.includes('deseo cerrar mi tarjeta') ||
    lower.includes('quiero cerrar mi tarjeta') ||
    lower.includes('cerrar mi tarjeta') ||
    lower.includes('cerrar la tarjeta') ||
    lower.includes('dar de baja el plastico') ||
    lower.includes('dar de baja mi tarjeta') ||
    lower.includes('dar de baja la tarjeta') ||
    lower.includes('dar de baja el producto') ||
    lower.includes('no deseo continuar con el producto') ||
    lower.includes('no quiero continuar con el producto') ||
    lower.includes('no deseo continuar con la tarjeta') ||
    lower.includes('no quiero continuar con la tarjeta') ||
    lower.includes('solicito terminar el producto') ||
    lower.includes('terminar el producto') ||
    lower.includes('terminar con mi tarjeta') ||
    lower.includes('llevo tiempo solicitando la cancelacion') ||
    lower.includes('sigue activa despues de solicitar su cancelacion') ||
    lower.includes('continua activa despues de solicitar su cancelacion') ||
    lower.includes('sigue activa') && lower.includes('cancelac') ||
    lower.includes('continua activa') && lower.includes('cancelac') ||
    lower.includes('no me han realizado la cancelacion') ||
    lower.includes('no han realizado la cancelacion') ||
    lower.includes('no me han cancelado la tarjeta') ||
    lower.includes('no han cancelado mi tarjeta') ||
    lower.includes('confirmar que mi tarjeta quedo cancelada') ||
    lower.includes('confirmacion de que mi tarjeta quedo cancelada') ||
    lower.includes('confirmacion de cancelacion') && (mentionsCard || mentionsAccountOrProduct) ||
    ((lower.includes('cancelar') || lower.includes('cancelacion') || lower.includes('cierre')) && (mentionsCard || mentionsAccountOrProduct));

  if (!isExplicitCardOrProductCancel) {
    return { matches: false, isPendingCancellation: false, producto_detectado: '', resumen: '', intencion: '', problema: '', solicitud: '', evidencia: '' };
  }

  // Avoid catching credit installment/payment complaints that happen to say "cancelar la cuota" (= pay the installment)
  const isPayInstallmentUsage =
    (lower.includes('cancelar la cuota') ||
      lower.includes('cancelar las cuotas') ||
      lower.includes('cancelar mi cuota') ||
      lower.includes('cancelar el valor') ||
      lower.includes('cancelar la factura') ||
      lower.includes('cancele la cuota') ||
      lower.includes('cancele el pago')) &&
    !lower.includes('cancelar mi tarjeta') &&
    !lower.includes('cancelar la tarjeta') &&
    !lower.includes('cerrar mi tarjeta') &&
    !lower.includes('dar de baja');
  if (isPayInstallmentUsage) {
    return { matches: false, isPendingCancellation: false, producto_detectado: '', resumen: '', intencion: '', problema: '', solicitud: '', evidencia: '' };
  }

  const isPending =
    lower.includes('llevo tiempo solicitando') ||
    lower.includes('sigue activa') ||
    lower.includes('continua activa') ||
    lower.includes('no me han realizado la cancelacion') ||
    lower.includes('no han realizado la cancelacion') ||
    lower.includes('no me han cancelado') ||
    lower.includes('no han cancelado') ||
    lower.includes('confirmar que mi tarjeta quedo cancelada') ||
    lower.includes('confirmacion de cancelacion');

  let prod = detectedProduct;
  if (lower.includes('tarjeta de credito') || lower.includes('tarjeta credito') || (mentionsCard && !lower.includes('debito'))) {
    prod = 'TARJETA DE CRÉDITO';
  } else if (lower.includes('tarjeta debito') || lower.includes('tarjeta de debito')) {
    prod = 'TARJETA DÉBITO';
  } else if (lower.includes('cuenta de ahorros')) {
    prod = 'CUENTA DE AHORROS';
  } else if (lower.includes('cuenta corriente')) {
    prod = 'CUENTA CORRIENTE';
  } else if (!prod || prod === 'NO ESPECIFICADO') {
    prod = mentionsCard ? 'TARJETA DE CRÉDITO' : 'PRODUCTO FINANCIERO';
  }

  const prodDesc = prod !== 'NO ESPECIFICADO' ? ` de ${prod.toLowerCase()}` : '';
  const problema = isPending
    ? `Cancelación pendiente o producto aún activo tras solicitud previa${prodDesc}`
    : `Solicitud de cancelación definitiva y cierre${prodDesc}`;
  const solicitud = isPending
    ? `Completar la cancelación definitiva y confirmar el cierre${prodDesc}`
    : `Ejecutar la cancelación definitiva y expedir constancia de cierre${prodDesc}`;
  const resumen = generateConciseSummary(
    text,
    'PRODUCTOS',
    'CANCELACIÓN DE PRODUCTOS',
    prod,
    isPending
      ? `Cliente reclama cancelación pendiente${prodDesc} que continúa activa y solicita confirmar su cierre.`
      : `Cliente solicita la cancelación definitiva y cierre${prodDesc}.`
  );

  // Extract targeted snippet around cancellation phrase
  const evidencia = extractCleanEvidence(text || '', 180);

  return {
    matches: true,
    isPendingCancellation: isPending,
    producto_detectado: prod,
    resumen,
    intencion: isPending
      ? `Completar y confirmar cancelación pendiente${prodDesc}`
      : `Cancelar o cerrar definitivamente${prodDesc}`,
    problema,
    solicitud,
    evidencia
  };
}

/**
 * Deep contextual detection and subcategorization for CRÉDITOS / CARTERA
 * Supporting all 10 official subcategories:
 * 1. PLAN DE PAGOS
 * 2. FRECH
 * 3. AUMENTO DE CUOTA
 * 4. ENDOSO
 * 5. REVERSIÓN
 * 6. REAPLICACIONES
 * 7. HÁBITO DE PAGO
 * 8. HISTÓRICO DE PAGO
 * 9. TITULARES
 * 10. CAMBIO DE FECHA
 * Plus backwards-compatible secondary subcategories:
 * - REFINANCIACIÓN Y ACUERDOS
 * - ESTADO DE OBLIGACIÓN / SALDOS
 */
/**
 * Backwards-compatible alias delegating to shared esTarjetaCredito (REGLA A).
 */
export function isCreditCardPrimaryContext(
  text: string,
  submotivo?: string,
  detectedProduct?: string
): boolean {
  return esTarjetaCredito(text, submotivo, detectedProduct);
}

/**
 * Backwards-compatible alias checking express reversion intent (Condition 3 of REGLA B).
 */
export function hasExpressCarteraReversionRequest(rawText: string): boolean {
  const lower = stripForCardAndCarteraChecks(rawText);
  return (
    /\brevers(ar|arlo|arla|arlos|arlas|en|e)\b/i.test(lower) ||
    /\bsea\s+reversad[oa]\b/i.test(lower) ||
    /\b(solicito|pido|requiero|necesito|quiero|deseo|exijo|favor|proceder\s+con)\b[^.;!?]{0,40}\b(reversion|devolucion|reintegro)\b/i.test(lower) ||
    /\b(anular|deshacer)\s+(el\s+|un\s+|ese\s+|este\s+|mi\s+)?(pago|abono|debito|cobro|descuento)\b/i.test(lower) ||
    /\b(devolver|devuelvan|devuelva|devuelvame|reintegr(ar|en|e)|retorn(ar|en|e))\b/i.test(lower) ||
    /\b(vuelva|regrese|retorne)\s+(a\s+mi\s+cuenta|el\s+dinero|los\s+recursos)\b/i.test(lower)
  );
}

export function detectCreditoCartera(
  text: string,
  submotivo: string,
  detectedProduct: string
): {
  matches: boolean;
  subcategoria: string;
  intencion: string;
  problema: string;
  solicitud: string;
  resumen: string;
  evidencia: string;
  producto_detectado: string;
} {
  const cleanText = cleanTextForClassification(text || '');
  const lower = cleanText.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const submotivoLower = (submotivo || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const full = `${lower} ${submotivoLower}`;

  // REGLA A (aplicada al inicio, antes de evaluar cualquier subcategoría):
  // - Si es Tarjeta de Crédito -> NUNCA puede ser CRÉDITOS / CARTERA.
  // - Si hay señales de tarjeta y cartera sin poder determinar sobre cuál se pide la acción -> no entra a CARTERA (irá a Revisión humana).
  const analisisProducto = analizarProductoTarjetaVsCartera(cleanText, submotivo, detectedProduct);
  if (esTarjetaCredito(cleanText, submotivo, detectedProduct) || analisisProducto.esAmbiguo) {
    return { matches: false, subcategoria: '', intencion: '', problema: '', solicitud: '', resumen: '', evidencia: '', producto_detectado: '' };
  }

  // Pure cuota de manejo belongs to CUOTAS DE MANEJO
  const hasCreditContext =
    full.includes('credito') ||
    full.includes('prestamo') ||
    full.includes('vivienda') ||
    full.includes('leasing') ||
    full.includes('libranza') ||
    full.includes('cartera') ||
    full.includes('plan de pagos') ||
    full.includes('plan de pago') ||
    full.includes('amortizacion') ||
    full.includes('aumentaron la cuota') ||
    full.includes('aumento la cuota') ||
    full.includes('aumento de cuota') ||
    full.includes('cuota del credito') ||
    full.includes('cuota de credito');

  const isPureCuotaManejo =
    (full.includes('cuota de manejo') || full.includes('cuotas de manejo') || full.includes('tarifa de manejo')) &&
    !hasCreditContext;

  if (isPureCuotaManejo) {
    return { matches: false, subcategoria: '', intencion: '', problema: '', solicitud: '', resumen: '', evidencia: '', producto_detectado: '' };
  }

  // Pure debt collection charges belong to HONORARIOS Y GASTOS DE COBRANZA
  const isPureCobranza =
    (full.includes('honorarios') || full.includes('gastos de cobranza') || full.includes('gasto de cobranza') || full.includes('gastos de cobro')) &&
    (full.includes('abogado') || full.includes('casa de cobro') || full.includes('prejuridic') || full.includes('juridic') || full.includes('cobranza') || full.includes('cobro'));

  if (isPureCobranza && !full.includes('reversion') && !full.includes('devolucion') && !full.includes('debito automatico') && !full.includes('minimo vital')) {
    return { matches: false, subcategoria: '', intencion: '', problema: '', solicitud: '', resumen: '', evidencia: '', producto_detectado: '' };
  }

  // Helper to extract clean, word-safe evidence without CRM headers
  const extractEvidence = (keywords: string[]): string => extractCleanKeywordEvidence(text || '', keywords, 180);

  // Determine specific credit product
  let prod = 'CRÉDITO / CARTERA';
  if (full.includes('vivienda') || full.includes('hipotecari') || full.includes('frech') || full.includes('fresh') || full.includes('french')) {
    prod = 'CRÉDITO DE VIVIENDA';
  } else if (full.includes('leasing')) {
    prod = 'LEASING';
  } else if (full.includes('libre inversion') || full.includes('libre inversión')) {
    prod = 'CRÉDITO DE LIBRE INVERSIÓN';
  } else if (full.includes('rotativo')) {
    prod = 'CRÉDITO ROTATIVO';
  } else if (hasVehicleCreditMention(full)) {
    prod = 'CRÉDITO DE VEHÍCULO';
  } else if (full.includes('consumo')) {
    prod = 'CRÉDITO DE CONSUMO';
  } else if (full.includes('libranza') || full.includes('nomina') || full.includes('descuento de nomina')) {
    prod = 'LIBRANZA';
  } else if (detectedProduct && detectedProduct !== 'NO ESPECIFICADO' && detectedProduct !== 'CUENTA DE AHORROS') {
    prod = normalizeProductName(detectedProduct);
  }

  // 1. ENDOSO
  const isEndoso =
    /\bendoso(s)?\b/i.test(full) ||
    full.includes('endoso') ||
    full.includes('endosar');
  if (isEndoso) {
    const kws = ['endoso de seguro', 'endoso de poliza', 'endoso hipotecario', 'endoso externo', 'endoso de vida', 'endoso de incendio', 'solicitud de endoso', 'endoso'];
    const evidencia = extractEvidence(kws);
    return {
      matches: true,
      subcategoria: 'ENDOSO',
      intencion: 'Solicitud o reclamación sobre el trámite de endoso de póliza asociada a la obligación crediticia',
      problema: `Trámite de endoso de póliza no aplicado, demorado o rechazado en ${prod.toLowerCase()}`,
      solicitud: 'Aplicación, actualización, aceptación o confirmación del endoso de la póliza',
      resumen: generateConciseSummary(text, 'CRÉDITOS / CARTERA', 'ENDOSO', prod, 'Solicita trámite, actualización o información sobre endoso de póliza.'),
      evidencia,
      producto_detectado: prod
    };
  }

  // 1.5 IMPUESTO PREDIAL (Vivienda / Leasing / Crédito Hipotecario)
  const isImpuestoPredial =
    full.includes('impuesto predial') ||
    (full.includes('predial') && (full.includes('leasing') || full.includes('vivienda') || full.includes('hipotecari') || full.includes('inmueble') || full.includes('credito')));
  if (isImpuestoPredial) {
    const kws = ['impuesto predial', 'predial'];
    const evidencia = extractEvidence(kws);
    const subPredial = (full.includes('plan de pagos') || full.includes('cuota')) ? 'PLAN DE PAGOS' : 'ESTADO DE OBLIGACIÓN / SALDOS';
    const prodPredial = full.includes('leasing') ? 'LEASING' : 'CRÉDITO DE VIVIENDA';
    return {
      matches: true,
      subcategoria: subPredial,
      intencion: 'Reclamación o solicitud sobre cobro, pago o aplicación de impuesto predial asociado al inmueble financiado',
      problema: `Inconveniente con impuesto predial asociado a ${prodPredial.toLowerCase()}`,
      solicitud: 'Verificación, soporte o ajuste del cobro o pago de impuesto predial de la obligación',
      resumen: generateConciseSummary(text, 'CRÉDITOS / CARTERA', subPredial, prodPredial, 'Reclama o solicita revisión sobre el impuesto predial asociado a su obligación.'),
      evidencia,
      producto_detectado: prodPredial
    };
  }

  // 2. FRECH
  const isFrech =
    /\b(frech|fresh|french|fresch)\b/i.test(full) ||
    full.includes('subsidio frech') ||
    full.includes('subsidio fresh') ||
    full.includes('subsidio french') ||
    full.includes('subsidio fresch') ||
    full.includes('subsidio de vivienda') ||
    full.includes('subsidio a la tasa de vivienda') ||
    full.includes('subsidio a la tasa') ||
    full.includes('subsidio de tasa') ||
    full.includes('cobertura de tasa de interes de vivienda') ||
    full.includes('cobertura de tasa de vivienda') ||
    full.includes('cobertura de tasa') ||
    full.includes('cobertura frech') ||
    full.includes('beneficio de cobertura frech') ||
    full.includes('beneficio frech') ||
    full.includes('beneficio fresh');
  if (isFrech) {
    const kws = ['frech', 'fresh', 'french', 'fresch', 'subsidio de vivienda', 'subsidio a la tasa', 'cobertura de tasa', 'cobertura frech', 'beneficio frech'];
    const evidencia = extractEvidence(kws);
    return {
      matches: true,
      subcategoria: 'FRECH',
      intencion: 'Solicitud de aplicación, revisión o aclaración del beneficio o subsidio FRECH de vivienda',
      problema: 'Subsidio o cobertura de tasa FRECH no aplicado, suspendido o no reflejado en la cuota',
      solicitud: 'Aplicación de la cobertura FRECH y ajuste o reliquidación de la cuota mensual',
      resumen: generateConciseSummary(text, 'CRÉDITOS / CARTERA', 'FRECH', 'CRÉDITO DE VIVIENDA', 'Reclama por no aplicación o suspensión del beneficio o subsidio FRECH de vivienda.'),
      evidencia,
      producto_detectado: 'CRÉDITO DE VIVIENDA'
    };
  }

  // 3. CAMBIO DE FECHA
  const isCambioFecha =
    full.includes('cambiar la fecha de pago') ||
    full.includes('cambiar fecha de pago') ||
    full.includes('cambio de fecha de pago') ||
    full.includes('cambio de fecha') ||
    full.includes('modificar la fecha de mi cuota') ||
    full.includes('modificar fecha de cuota') ||
    full.includes('modificar la fecha de pago') ||
    full.includes('modificar fecha de pago') ||
    full.includes('cambiar el dia de pago') ||
    full.includes('cambiar dia de pago') ||
    full.includes('cambiar la fecha de vencimiento') ||
    full.includes('cambiar fecha de vencimiento') ||
    full.includes('mi cuota venza otro dia') ||
    full.includes('vence otro dia') ||
    full.includes('trasladar la fecha de pago') ||
    full.includes('trasladar fecha de pago') ||
    full.includes('ajustar el calendario de pagos') ||
    full.includes('cambiar la fecha limite') ||
    full.includes('cambiar la fecha de debito') ||
    full.includes('despues de mi fecha de pago de nomina') ||
    full.includes('se cobre despues de mi nomina') ||
    full.includes('despues de mi nomina');
  if (isCambioFecha) {
    const kws = ['cambio de fecha de pago', 'cambiar la fecha de pago', 'cambiar fecha de pago', 'cambiar el dia de pago', 'cambiar fecha de vencimiento', 'trasladar la fecha de pago', 'fecha de pago'];
    const evidencia = extractEvidence(kws);
    return {
      matches: true,
      subcategoria: 'CAMBIO DE FECHA',
      intencion: 'Solicitud de modificación de la fecha de pago o vencimiento de la cuota del crédito',
      problema: `Necesidad de modificar o trasladar la fecha de pago o vencimiento de la cuota en ${prod.toLowerCase()}`,
      solicitud: 'Modificación y traslado de la fecha mensual de pago del crédito',
      resumen: generateConciseSummary(text, 'CRÉDITOS / CARTERA', 'CAMBIO DE FECHA', prod, 'Solicita cambio o traslado en la fecha de pago o vencimiento de la cuota.'),
      evidencia,
      producto_detectado: prod
    };
  }

  // 4. REAPLICACIONES (solo cuando un pago/abono/descuento YA aplicado requiere cambio de imputación o traslado;
  // si un abono a capital NO fue aplicado ni reconocido en el saldo -> corresponde a PAGOS / ABONOS > APLICACIÓN DE PAGO)
  const hasExplicitReallocationRequest =
    full.includes('reaplicar') ||
    full.includes('reaplicacion') ||
    full.includes('reaplicaciones') ||
    full.includes('cambiar la aplicacion') ||
    full.includes('modificar la aplicacion') ||
    full.includes('ajustar la aplicacion') ||
    full.includes('corregir la aplicacion') ||
    full.includes('corregir aplicacion') ||
    full.includes('trasladar el pago') ||
    full.includes('trasladar un pago') ||
    full.includes('trasladarlo') ||
    full.includes('traslado de pago') ||
    full.includes('mover el pago a otra obligacion') ||
    full.includes('aplicado a otra obligacion') ||
    full.includes('aplicado incorrectamente') ||
    full.includes('aplicaron incorrectamente') ||
    full.includes('mal aplicado') ||
    full.includes('aplicacion incorrecta') ||
    full.includes('reduccion de plazo') ||
    full.includes('reduccion de la cuota') ||
    full.includes('cobertura de cuota') ||
    full.includes('cuota equivocada') ||
    full.includes('imputacion del pago') ||
    full.includes('imputacion de pago');

  const isUnappliedPaymentCase = isPaymentUnappliedIssue(text);

  const isReaplicacion =
    hasExplicitReallocationRequest ||
    (!isUnappliedPaymentCase &&
      (full.includes('abono a capital') ||
        full.includes('pago a capital') ||
        full.includes('se aplique al capital') ||
        full.includes('se aplique a capital') ||
        full.includes('que el pago se aplique al capital'))) ||
    ((full.includes('abono') || full.includes('pago') || full.includes('descuento')) &&
      (full.includes('aplicado incorrectamente') ||
        full.includes('aplicaron incorrectamente') ||
        full.includes('mal aplicado') ||
        full.includes('aplicacion incorrecta') ||
        full.includes('aplicado a otra obligacion')) &&
      ((full.includes('credito') && !full.includes('tarjeta de credito') && !full.includes('tarjeta credito')) ||
        full.includes('prestamo') ||
        full.includes('vivienda') ||
        full.includes('leasing') ||
        full.includes('libranza') ||
        full.includes('cartera') ||
        full.includes('capital') ||
        full.includes('intereses') ||
        full.includes('cuota')));
  if (isReaplicacion && !(isUnappliedPaymentCase && !hasExplicitReallocationRequest)) {
    const kws = ['reaplicar', 'reaplicacion', 'reaplicaciones', 'abono a capital', 'pago a capital', 'reduccion de plazo', 'reduccion de la cuota', 'cobertura de cuota', 'imputacion del pago', 'corregir la aplicacion', 'aplicado a otra obligacion', 'trasladar'];
    const evidencia = extractEvidence(kws);
    return {
      matches: true,
      subcategoria: 'REAPLICACIONES',
      intencion: 'Solicitud de reaplicación, traslado o cambio en la imputación de pagos o abonos a capital o plazo',
      problema: `Solicitud de reaplicación, traslado o cambio en la imputación de pagos en ${prod.toLowerCase()}`,
      solicitud: 'Reaplicar o trasladar el pago o abono realizado a la obligación, capital, reducción de cuota o plazo pactado',
      resumen: generateConciseSummary(text, 'CRÉDITOS / CARTERA', 'REAPLICACIONES', prod, 'Solicita reaplicación, traslado o cambio en la imputación de su pago o descuento.'),
      evidencia,
      producto_detectado: prod
    };
  }

  // 5. HÁBITO DE PAGO (amortización recurrente donde pagos van a intereses; NO confundir con pago puntual debitado no aplicado)
  const isHabitoPago =
    !isUnappliedPaymentCase &&
    (full.includes('habito de pago') ||
      full.includes('por que mi pago no se aplica a capital') ||
      full.includes('mi pago no se aplica a capital') ||
      full.includes('todo mi pago se esta yendo a intereses') ||
      full.includes('todo se va a intereses') ||
      full.includes('la mayoria se va a intereses') ||
      full.includes('todo se aplica a intereses') ||
      full.includes('se aplica principalmente a intereses') ||
      full.includes('no disminuye el saldo de mi deuda') ||
      full.includes('el saldo de mi deuda no disminuye') ||
      full.includes('la deuda no disminuye') ||
      full.includes('mi obligacion no disminuye') ||
      full.includes('mi saldo no disminuye') ||
      full.includes('estoy pagando y debo lo mismo') ||
      full.includes('pago y sigo debiendo lo mismo') ||
      full.includes('pago mensualmente pero la deuda sigue igual') ||
      full.includes('debo lo mismo') ||
      full.includes('no veo que baje el capital') ||
      full.includes('el capital no baja') ||
      full.includes('no baja el capital') ||
      full.includes('pago que no disminuye capital') ||
      full.includes('no entiendo como se distribuyen mis pagos') ||
      full.includes('los abonos no estan reduciendo el capital') ||
      full.includes('no se refleja la reduccion de mi deuda') ||
      full.includes('solicito explicacion de la distribucion de mis cuotas') ||
      full.includes('distribucion de mis cuotas') ||
      full.includes('estoy pagando intereses y el capital no disminuye') ||
      full.includes('mi saldo no baja despues de pagar') ||
      full.includes('comportamiento de mi obligacion no corresponde'));
  if (isHabitoPago) {
    const kws = ['todo mi pago se esta yendo a intereses', 'todo se aplica a intereses', 'no disminuye el saldo', 'no disminuye capital', 'el capital no baja', 'estoy pagando y debo lo mismo', 'debo lo mismo', 'distribucion de mis cuotas', 'habito de pago'];
    const evidencia = extractEvidence(kws);
    return {
      matches: true,
      subcategoria: 'HÁBITO DE PAGO',
      intencion: 'Inconformidad con la amortización, distribución de pagos a intereses vs capital y saldo que no disminuye',
      problema: `Los pagos realizados en ${prod.toLowerCase()} se abonan predominantemente a intereses y no reducen el capital`,
      solicitud: 'Explicación de la amortización, revisión del saldo de capital y comportamiento de la deuda',
      resumen: generateConciseSummary(text, 'CRÉDITOS / CARTERA', 'HÁBITO DE PAGO', prod, 'Reclama porque los pagos efectuados no disminuyen el capital o se aplican a intereses.'),
      evidencia,
      producto_detectado: prod
    };
  }

  // 6. HISTÓRICO DE PAGO
  const isHistoricoPago =
    full.includes('historico de pagos') ||
    full.includes('historico de pago') ||
    full.includes('historial de pagos') ||
    full.includes('historial de pago') ||
    full.includes('registro historico de pagos') ||
    full.includes('relacion de pagos realizados') ||
    full.includes('relacion de mis pagos') ||
    full.includes('relacion de abonos') ||
    full.includes('conocer todos los pagos que he efectuado') ||
    full.includes('todos los pagos que he realizado') ||
    full.includes('detalle de los abonos de mi obligacion') ||
    full.includes('no aparecen mis pagos anteriores') ||
    full.includes('verificar los pagos realizados') ||
    full.includes('certificado historico de pagos') ||
    full.includes('reporte historico de pagos') ||
    full.includes('certificado o reporte historico de pagos') ||
    full.includes('fechas y valores de mis pagos anteriores') ||
    full.includes('registro de los pagos desde que adquiri el credito') ||
    full.includes('extracto de movimientos de mi credito') ||
    full.includes('detalle de pagos aplicados a capital e intereses');
  if (isHistoricoPago) {
    const kws = ['historico de pagos', 'historial de pagos', 'relacion de pagos realizados', 'certificado historico de pagos', 'reporte historico de pagos', 'historico de pago'];
    const evidencia = extractEvidence(kws);
    return {
      matches: true,
      subcategoria: 'HISTÓRICO DE PAGO',
      intencion: 'Solicitud de certificado, relación o reporte del histórico de pagos del crédito',
      problema: `Solicitud de consulta o verificación del histórico de pagos en ${prod.toLowerCase()}`,
      solicitud: 'Expedición y envío del reporte o certificado con el histórico y relación de pagos',
      resumen: generateConciseSummary(text, 'CRÉDITOS / CARTERA', 'HISTÓRICO DE PAGO', prod, 'Solicita histórico, relación o certificado de los pagos efectuados a su crédito.'),
      evidencia,
      producto_detectado: prod
    };
  }

  // 7. TITULARES
  const isTitulares =
    full.includes('ese credito no es mio') ||
    full.includes('este credito no es mio') ||
    full.includes('credito que no es mio') ||
    full.includes('no reconozco ser titular de ese credito') ||
    full.includes('no reconozco ser titular') ||
    full.includes('no soy titular de ese credito') ||
    full.includes('aparezco como titular de un credito que no reconozco') ||
    full.includes('aparezco como titular de un credito') ||
    full.includes('aparezco registrado como titular de un credito') ||
    full.includes('no aparezco como titular de mi obligacion') ||
    full.includes('no aparezco como titular') ||
    full.includes('no figura el segundo titular') ||
    full.includes('falta el segundo titular') ||
    full.includes('segundo titular del credito') ||
    full.includes('segundo titular') ||
    full.includes('no aparece el codeudor') ||
    full.includes('falta el codeudor') ||
    full.includes('codeudor') ||
    full.includes('no me incluyeron como cotitular') ||
    full.includes('cotitular') ||
    full.includes('titularidad compartida') ||
    full.includes('no se refleja la titularidad compartida') ||
    full.includes('el credito aparece a nombre de otra persona') ||
    full.includes('mi nombre no aparece en la obligacion') ||
    full.includes('corregir los titulares del credito') ||
    full.includes('actualizar la informacion de los titulares') ||
    full.includes('correccion de la titularidad') ||
    full.includes('no aparece mi pareja como segundo titular') ||
    full.includes('mi conyuge como segundo titular') ||
    full.includes('titulares del credito');
  if (isTitulares) {
    const kws = ['segundo titular', 'codeudor', 'cotitular', 'titularidad compartida', 'no es mio', 'no reconozco ser titular', 'titulares del credito', 'titular'];
    const evidencia = extractEvidence(kws);
    return {
      matches: true,
      subcategoria: 'TITULARES',
      intencion: 'Reclamación o solicitud sobre titularidad, cotitulares, codeudores o desvinculación de titularidad de la obligación',
      problema: `Inconsistencia en titulares registrados, falta de segundo titular/codeudor o inclusión errónea en ${prod.toLowerCase()}`,
      solicitud: 'Actualización, corrección o desvinculación de los titulares del crédito',
      resumen: generateConciseSummary(text, 'CRÉDITOS / CARTERA', 'TITULARES', prod, 'Reclama por inconsistencia en titulares, codeudores o titularidad del crédito.'),
      evidencia,
      producto_detectado: prod
    };
  }

  // 8. REVERSIÓN (REGLA B — SOLO si cumple las tres condiciones: producto de cartera, pago/abono/débito ya realizado, y solicitud expresa de reversar/anular/devolver/deshacer)
  const isReversion = cumpleReglaBReversionCartera(text, submotivo, detectedProduct);

  if (isReversion) {
    const kws = ['reversion', 'reversar', 'reversado', 'reversen', 'anular el abono', 'anular el pago', 'deshacer', 'vuelva a mi cuenta', 'devuelvan', 'devolucion', 'reintegro'];
    const evidencia = extractEvidence(kws);
    return {
      matches: true,
      subcategoria: 'REVERSIÓN',
      intencion: 'Solicitud expresa de reversión, anulación o devolución de un pago ya aplicado a una obligación de cartera',
      problema: `Solicitud de reversión o devolución de pago/débito aplicado en ${prod.toLowerCase()}`,
      solicitud: 'Reversión y devolución a la cuenta de origen del pago o débito aplicado al crédito',
      resumen: generateConciseSummary(text, 'CRÉDITOS / CARTERA', 'REVERSIÓN', prod, 'Solicita reversión o devolución de un pago o débito ya aplicado a su obligación de cartera.'),
      evidencia,
      producto_detectado: prod
    };
  }

  // 9. AUMENTO DE CUOTA (Highest priority when client complains they now pay more than before)
  const isAumentoCuota =
    full.includes('aumento la cuota') ||
    full.includes('aumentaron la cuota') ||
    full.includes('aumento de la cuota') ||
    full.includes('aumento mi cuota') ||
    full.includes('aumentaron mi cuota') ||
    full.includes('aumento de cuota') ||
    full.includes('incremento de cuota') ||
    full.includes('incremento en la cuota') ||
    full.includes('incrementaron la cuota') ||
    full.includes('subio la cuota') ||
    full.includes('subieron la cuota') ||
    full.includes('subio mi cuota') ||
    full.includes('subieron mi cuota') ||
    full.includes('cuota mensual subio') ||
    full.includes('por que estoy pagando mas') ||
    full.includes('estoy pagando mas que antes') ||
    full.includes('estoy pagando mas') ||
    full.includes('antes pagaba menos') ||
    full.includes('ahora pago mas') ||
    full.includes('ahora me cobran mas') ||
    full.includes('la cuota no corresponde a lo que pagaba anteriormente') ||
    full.includes('no corresponde a lo que pagaba') ||
    full.includes('no estoy de acuerdo con el incremento de mi cuota') ||
    full.includes('no estoy de acuerdo con el incremento') ||
    full.includes('no estoy de acuerdo con el aumento de mi cuota') ||
    full.includes('cuota mas alta') ||
    (full.includes('migracion') && (full.includes('cuota') || full.includes('pagaba')) && !isUnappliedPaymentCase) ||
    full.includes('eso no era lo que pagaba en itau') ||
    full.includes('en itau pagaba un valor diferente') ||
    full.includes('mi cuota era de un valor y ahora me cobran otro') ||
    full.includes('no me informaron que iba a aumentar la cuota') ||
    full.includes('me cambiaron el valor mensual de la obligacion') ||
    full.includes('cambiaron el valor de la cuota') ||
    full.includes('cuota de vivienda aumento') ||
    full.includes('el valor de mi cuota subio') ||
    full.includes('el valor de la cuota subio') ||
    full.includes('solicito revisar el incremento de mi cuota') ||
    full.includes('solicito revisar el aumento de mi cuota') ||
    full.includes('no reconozco el nuevo valor de mi cuota');

  if (isAumentoCuota) {
    const kws = ['aumentaron la cuota', 'aumento la cuota', 'aumento de cuota', 'incremento de cuota', 'subio la cuota', 'estoy pagando mas', 'antes pagaba menos', 'mas alta despues de la migracion', 'cuota'];
    const evidencia = extractEvidence(kws);
    return {
      matches: true,
      subcategoria: 'AUMENTO DE CUOTA',
      intencion: 'Inconformidad o reclamación por incremento o aumento no informado en el valor de la cuota del crédito',
      problema: `Aumento o incremento no reconocido en el valor de la cuota mensual en ${prod.toLowerCase()}`,
      solicitud: 'Explicación del incremento, revisión y ajuste del valor de la cuota al pactado',
      resumen: generateConciseSummary(text, 'CRÉDITOS / CARTERA', 'AUMENTO DE CUOTA', prod, 'Reclama por incremento o aumento no reconocido en el valor de la cuota de su crédito.'),
      evidencia,
      producto_detectado: prod
    };
  }

  // 10. PLAN DE PAGOS
  const isPlanPagos =
    full.includes('plan de pagos') ||
    full.includes('plan de pago') ||
    full.includes('planes de pago') ||
    full.includes('planes de pagos') ||
    full.includes('amortizacion') ||
    full.includes('tabla de amortizacion') ||
    full.includes('cuadro de amortizacion') ||
    full.includes('cronograma de pagos') ||
    full.includes('cronograma de pago') ||
    full.includes('inconsistencias en el plan') ||
    full.includes('inconsistencia en el plan') ||
    full.includes('inconsistencias en la amortizacion') ||
    full.includes('inconsistencia en la amortizacion') ||
    full.includes('no entiendo como liquidaron mi credito') ||
    full.includes('explicacion de las cuotas del credito') ||
    full.includes('valores incorrectos en el plan') ||
    full.includes('valores incorrectos') ||
    full.includes('corregir mi plan de pagos') ||
    full.includes('distribucion de las cuotas en el plan') ||
    full.includes('copia del plan de pagos') ||
    full.includes('actualizacion del plan de pagos');

  if (isPlanPagos) {
    const kws = ['plan de pagos', 'plan de pago', 'amortizacion', 'tabla de amortizacion', 'cronograma de pagos', 'valores incorrectos'];
    const evidencia = extractEvidence(kws);
    return {
      matches: true,
      subcategoria: 'PLAN DE PAGOS',
      intencion: 'Inconformidad o solicitud de entrega/corrección del plan de amortización o pagos del crédito',
      problema: `Inconsistencia, diferencias o solicitud del plan de pagos y amortización en ${prod.toLowerCase()}`,
      solicitud: 'Entrega, revisión o corrección del plan de amortización y cronograma de pagos',
      resumen: generateConciseSummary(text, 'CRÉDITOS / CARTERA', 'PLAN DE PAGOS', prod, 'Reclama inconsistencias o solicita entrega/corrección de su plan de pagos y amortización.'),
      evidencia,
      producto_detectado: prod
    };
  }

  // Secondary: Acuerdos de pago y reestructuración
  const isAcuerdoDePago =
    full.includes('acuerdo de pago') ||
    full.includes('acuerdos de pago') ||
    full.includes('llegar a un acuerdo') ||
    full.includes('propuesta de acuerdo') ||
    (full.includes('acuerdo') && !full.includes('de acuerdo')) ||
    full.includes('refinanc') ||
    full.includes('reestructur') ||
    full.includes('alivio');

  if (isAcuerdoDePago) {
    const kws = ['acuerdo de pago', 'refinanciacion', 'reestructuracion', 'alivio'];
    const evidencia = extractEvidence(kws);
    return {
      matches: true,
      subcategoria: 'REFINANCIACIÓN Y ACUERDOS',
      intencion: 'Solicitud de acuerdo de pago, refinanciación o alivio financiero',
      problema: `Solicitud de acuerdo o reestructuración de obligación crediticia en ${prod.toLowerCase()}`,
      solicitud: 'Gestión de acuerdo de pago o refinanciación de cartera',
      resumen: generateConciseSummary(text, 'CRÉDITOS / CARTERA', 'REFINANCIACIÓN Y ACUERDOS', prod, 'Solicita acuerdo de pago o reestructuración de su crédito.'),
      evidencia,
      producto_detectado: prod
    };
  }

  // General credit installment or obligation inquiry
  const hasGenericCreditTerm =
    full.includes('credito de vivienda') ||
    full.includes('credito hipotecario') ||
    full.includes('hipotecario') ||
    full.includes('vivienda') ||
    full.includes('credito de leasing') ||
    full.includes('leasing') ||
    full.includes('libranza') ||
    full.includes('prestamo') ||
    full.includes('libre inversion') ||
    full.includes('microcredito') ||
    full.includes('cartera') ||
    full.includes('obligacion crediticia') ||
    (full.includes('credito') && !full.includes('tarjeta de credito') && !full.includes('tarjeta credito')) ||
    detectedProduct === 'CRÉDITO / CARTERA';

  const hasGenericInstallment =
    full.includes('cuota') ||
    full.includes('cuotas') ||
    full.includes('cuotas pendientes') ||
    full.includes('cuotas vencidas') ||
    full.includes('cuotas de financiacion') ||
    full.includes('revisar las cuotas') ||
    full.includes('revisar cuotas');

  // Secondary 1.5: Libranza - Descuento de nómina NO realizado (no hubo pago realizado, no va a PAGOS / ABONOS)
  const isLibranzaDescuentoNoRealizado =
    prod === 'LIBRANZA' &&
    (full.includes('no me realizaron el descuento') ||
      full.includes('no me descontaron') ||
      full.includes('no se realizo el descuento') ||
      full.includes('descuento no realizado') ||
      full.includes('no se desconto'));

  if (isLibranzaDescuentoNoRealizado) {
    const evidencia = extractEvidence(['no me realizaron el descuento', 'no me descontaron', 'descuento no realizado', 'libranza', 'nomina']);
    return {
      matches: true,
      subcategoria: 'ESTADO DE OBLIGACIÓN / SALDOS',
      intencion: 'Consulta sobre descuento de nómina no realizado para cuota de libranza',
      problema: 'Descuento de nómina no realizado para la cuota de libranza (no existe pago aplicado pendiente)',
      solicitud: 'Verificar el estado de la cuota de libranza y el motivo por el cual no se efectuó el descuento de nómina',
      resumen: generateConciseSummary(text, 'CRÉDITOS / CARTERA', 'ESTADO DE OBLIGACIÓN / SALDOS', 'LIBRANZA', 'Reporta que no le realizaron el descuento de nómina para su libranza.'),
      evidencia,
      producto_detectado: 'LIBRANZA'
    };
  }

  // Secondary 2: Reliquidación, aclaración o ajuste de saldo de obligación de cartera
  const isReliquidacionSaldoCartera =
    hasGenericCreditTerm &&
    (full.includes('reliquidacion') ||
      full.includes('reliquidar') ||
      full.includes('aclaracion de saldo') ||
      full.includes('aclarar saldo') ||
      full.includes('aclarar el saldo') ||
      full.includes('ajuste de saldo') ||
      full.includes('ajuste en el saldo') ||
      full.includes('ajustar el saldo') ||
      full.includes('estado de la obligacion') ||
      full.includes('estado de mi obligacion'));

  if (isReliquidacionSaldoCartera && !isUnappliedPaymentCase) {
    const kws = ['reliquidacion', 'reliquidar', 'aclaracion de saldo', 'ajuste de saldo', 'ajuste en el saldo', 'estado de la obligacion', 'saldo'];
    const evidencia = extractEvidence(kws);
    return {
      matches: true,
      subcategoria: 'ESTADO DE OBLIGACIÓN / SALDOS',
      intencion: 'Solicitud de reliquidación, aclaración o ajuste de saldo de la obligación crediticia',
      problema: `Solicitud de reliquidación o aclaración de saldo en ${prod.toLowerCase()}`,
      solicitud: 'Reliquidación, revisión y aclaración del saldo actual de la obligación',
      resumen: generateConciseSummary(text, 'CRÉDITOS / CARTERA', 'ESTADO DE OBLIGACIÓN / SALDOS', prod, 'Solicita reliquidación, aclaración o ajuste de saldo de su crédito.'),
      evidencia,
      producto_detectado: prod
    };
  }

  const isInformationalPaymentQuery =
    full.includes('canales disponibles para pagar') ||
    full.includes('canales para pagar') ||
    full.includes('donde puedo pagar') ||
    full.includes('como puedo pagar') ||
    full.includes('valor del pago minimo') ||
    (full.includes('fecha limite de pago') && (full.includes('informacion') || full.includes('consultar') || full.includes('cual es')));

  if (hasGenericCreditTerm && hasGenericInstallment && !isUnappliedPaymentCase && !isInformationalPaymentQuery) {
    const kws = ['cuota del credito', 'cuota mensual', 'cuotas', 'cuota', 'credito'];
    const evidencia = extractEvidence(kws);
    return {
      matches: true,
      subcategoria: 'PLAN DE PAGOS',
      intencion: 'Solicitud de revisión, aclaración o consulta sobre cuotas de la obligación crediticia',
      problema: `Revisión o consulta sobre cuotas del crédito en ${prod.toLowerCase()}`,
      solicitud: 'Revisión y explicación del valor de las cuotas o estado del crédito',
      resumen: generateConciseSummary(text, 'CRÉDITOS / CARTERA', 'PLAN DE PAGOS', prod, 'Consulta o solicita revisión de cuotas de su crédito.'),
      evidencia,
      producto_detectado: prod
    };
  }

  return { matches: false, subcategoria: '', intencion: '', problema: '', solicitud: '', resumen: '', evidencia: '', producto_detectado: '' };
}

/**
 * Backwards compatibility alias for detectCreditoCartera
 */
export function detectCreditoCarteraCuotas(
  text: string,
  submotivo: string,
  detectedProduct: string
) {
  return detectCreditoCartera(text, submotivo, detectedProduct);
}

/**
 * Deep contextual detection and subcategorization for CUOTAS DE MANEJO
 */
export function detectCuotasDeManejo(
  text: string,
  submotivo: string,
  detectedProduct: string
): {
  matches: boolean;
  subcategoria: string;
  intencion: string;
  problema: string;
  solicitud: string;
  resumen: string;
} {
  const lower = text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const submotivoLower = (submotivo || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

  const hasCuotaWord =
    lower.includes('cuota de manejo') ||
    lower.includes('cuotas de manejo') ||
    lower.includes('cuota manejo') ||
    lower.includes('cuotas manejo') ||
    submotivoLower.includes('cuota de manejo') ||
    submotivoLower.includes('cuotas de manejo') ||
    submotivoLower.includes('cuota manejo');

  const hasAdminWord =
    lower.includes('administracion de la tarjeta') ||
    lower.includes('administracion de mi tarjeta') ||
    lower.includes('administracion de tarjeta') ||
    lower.includes('administracion tarjeta') ||
    lower.includes('administracion del producto') ||
    lower.includes('administracion de producto') ||
    lower.includes('administracion producto') ||
    lower.includes('administracion de mi cuenta') ||
    lower.includes('administracion de la cuenta') ||
    lower.includes('valor cobrado por administracion') ||
    lower.includes('cobrado por administracion') ||
    lower.includes('cobro por administracion') ||
    lower.includes('cobro de administracion') ||
    lower.includes('tarifa de manejo') ||
    lower.includes('tarifa manejo') ||
    lower.includes('valor de manejo') ||
    lower.includes('valor del manejo') ||
    lower.includes('valor por manejo') ||
    lower.includes('cargo de manejo') ||
    lower.includes('cargos de manejo') ||
    lower.includes('cargo por manejo');

  const hasHoldCardWord =
    lower.includes('por mantener la tarjeta') ||
    lower.includes('por mantener el plastico') ||
    lower.includes('por tener la tarjeta') ||
    lower.includes('por tener el plastico') ||
    lower.includes('por tener mi tarjeta') ||
    lower.includes('cobro por tener') ||
    lower.includes('cobran por tener') ||
    lower.includes('cobro por mantener') ||
    lower.includes('cobran por mantener');

  // Strict: monthly fee words ONLY apply if context confirms management/maintenance
  const hasMonthlyFeeWord =
    (lower.includes('cargo mensual de manejo') || lower.includes('cobro mensual de manejo') || lower.includes('tarifa mensual de manejo') || lower.includes('cobro periodico de manejo')) ||
    ((lower.includes('cargo mensual') || lower.includes('cobro mensual') || lower.includes('tarifa mensual') || lower.includes('cobro periodico') || lower.includes('cargo periodico')) &&
     (lower.includes('manejo') || lower.includes('administracion') || lower.includes('por mantener') || lower.includes('por tener')));

  const hasExonerationWord =
    (lower.includes('sin cuota de manejo') || lower.includes('cuota de manejo gratis') || lower.includes('exoneracion de cuota de manejo') || lower.includes('exencion de cuota de manejo') || lower.includes('sin cuota de manejo de por vida')) ||
    ((lower.includes('exoneracion') || lower.includes('exencion') || lower.includes('cuota gratis') || lower.includes('gratuidad')) &&
     (lower.includes('cuota de manejo') || lower.includes('cuota manejo') || lower.includes('manejo') || lower.includes('administracion')));

  const hasCancelledCardFee =
    (lower.includes('cancelad') || lower.includes('cerrad') || lower.includes('bloquead') || lower.includes('inactiv') || lower.includes('no utiliz') || lower.includes('no la uso') || lower.includes('no la he usado') || lower.includes('ya no tengo') || lower.includes('despues de cancelar')) &&
    (lower.includes('cuota de manejo') || lower.includes('cuotas de manejo') || lower.includes('cuota manejo') || lower.includes('manejo') || lower.includes('administracion'));

  // Disambiguation: loan installments (cuotas de crédito, vivienda, leasing, plan de pagos, etc.)
  // MUST NEVER be confused with cuota de manejo.
  const isLoanOrCreditContext =
    lower.includes('credito') ||
    lower.includes('prestamo') ||
    lower.includes('vivienda') ||
    lower.includes('leasing') ||
    lower.includes('libranza') ||
    lower.includes('hipotecari') ||
    lower.includes('plan de pagos') ||
    lower.includes('plan de pago') ||
    lower.includes('amortizacion') ||
    lower.includes('cuota del credito') ||
    lower.includes('cuota mensual del credito') ||
    lower.includes('cuota mensual de mi credito') ||
    lower.includes('cuotas de mi credito') ||
    lower.includes('cuota de vivienda') ||
    lower.includes('cuota de leasing') ||
    lower.includes('cuotas pendientes') ||
    lower.includes('cuotas de financiacion');

  const hasExplicitManejoEvidence =
    hasCuotaWord ||
    hasAdminWord ||
    hasHoldCardWord ||
    lower.includes('cuota de manejo') ||
    lower.includes('cuotas de manejo') ||
    lower.includes('cuota manejo') ||
    lower.includes('tarifa de manejo') ||
    lower.includes('cargo de manejo');

  if (isLoanOrCreditContext && !hasExplicitManejoEvidence) {
    return { matches: false, subcategoria: '', intencion: '', problema: '', solicitud: '', resumen: '' };
  }

  const isMatch =
    hasCuotaWord ||
    hasAdminWord ||
    hasHoldCardWord ||
    hasMonthlyFeeWord ||
    hasExonerationWord ||
    hasCancelledCardFee;

  if (!isMatch) {
    return { matches: false, subcategoria: '', intencion: '', problema: '', solicitud: '', resumen: '' };
  }

  let sub = 'COBRO';
  let intencion = 'Inconformidad con cobro de cuota de manejo';
  let problema = 'Cobro de cuota de manejo';
  let solicitud = 'Revisión del cobro de cuota de manejo facturado';
  let resumen = 'Inconformidad con cobro de cuota de manejo en su producto.';

  if (hasCancelledCardFee || lower.includes('cancel') || lower.includes('bloquead') || lower.includes('inactiv') || lower.includes('cerrad') || lower.includes('no utiliz') || lower.includes('no la uso') || lower.includes('no la he usado') || lower.includes('ya no tengo') || lower.includes('despues de cancelar') || lower.includes('posterior a la cancelacion') || lower.includes('sin uso')) {
    sub = 'COBRO POSTERIOR A CANCELACIÓN';
    intencion = 'Inconformidad por cobro de cuota de manejo en tarjeta o producto cancelado, bloqueado o inactivo';
    problema = 'Cobro de cuota de manejo en producto cancelado, bloqueado o sin uso';
    solicitud = 'Eliminación del cobro y confirmación de cancelación o cierre del producto';
    resumen = 'Reclama cobro de cuota de manejo en tarjeta cancelada, bloqueada o sin uso.';
  } else if (
    (lower.includes('promet') || lower.includes('ofrec') || lower.includes('pactad') || lower.includes('de por vida') || lower.includes('gratuita') || lower.includes('gratis') || lower.includes('sin cuota de manejo') || lower.includes('beneficio no aplicado') || lower.includes('era sin cuota') || lower.includes('alianza') || lower.includes('convenio')) ||
    (hasExonerationWord && !lower.includes('solicito exoneracion') && !lower.includes('pido exoneracion') && !lower.includes('solicito exonerar'))
  ) {
    sub = 'EXONERACIÓN O BENEFICIO NO APLICADO';
    intencion = 'Reclamo por cobro de cuota de manejo a pesar de contar con condición de exoneración o beneficio de gratuidad';
    problema = 'Cobro de cuota de manejo a pesar de condición de exoneración prometida';
    solicitud = 'Aplicación de la exoneración prometida y reversión de los cobros efectuados';
    resumen = 'Reclama por cobro de cuota de manejo pese a exoneración o beneficio ofrecido.';
  } else if (lower.includes('duplicad') || lower.includes('doble cobro') || lower.includes('dos veces') || lower.includes('cobro doble') || lower.includes('dos cuotas') || lower.includes('cobrada dos veces')) {
    sub = 'COBRO DUPLICADO';
    intencion = 'Reclamo por cobro duplicado de cuota de manejo en el mismo periodo';
    problema = 'Cobro duplicado de cuota de manejo';
    solicitud = 'Devolución o reversión de la cuota de manejo duplicada';
    resumen = 'Reclama cobro duplicado de cuota de manejo en su producto.';
  } else if (lower.includes('devol') || lower.includes('reversion') || lower.includes('reintegr') || lower.includes('reembols') || lower.includes('eliminar') || lower.includes('retirar') || lower.includes('ajuste del extracto') || lower.includes('ajuste de extracto') || lower.includes('restitu') || lower.includes('quitar')) {
    sub = 'DEVOLUCIÓN O REVERSIÓN';
    intencion = 'Solicitud de devolución, reintegro o eliminación de valores cobrados por cuota de manejo';
    problema = 'Cobro de cuota de manejo cuya devolución o eliminación se solicita';
    solicitud = 'Reintegro o reversión del valor debitado por concepto de cuota de manejo';
    resumen = 'Solicita devolución o reversión de valores cobrados por cuota de manejo.';
  } else if (lower.includes('no reconoc') || lower.includes('desconoc') || lower.includes('no autoric') || lower.includes('no autorizo') || lower.includes('sin autorizacion') || lower.includes('no me informaron') || lower.includes('no informad') || lower.includes('nunca acepte') || lower.includes('no acepte') || lower.includes('no lo acepte') || lower.includes('nunca solicite') || lower.includes('no solicite') || lower.includes('indebid') || lower.includes('improcedente') || lower.includes('no debian cobrar')) {
    sub = 'COBRO NO RECONOCIDO';
    intencion = 'Inconformidad por cuota de manejo considerada no autorizada, no informada o no reconocida';
    problema = 'Cobro de cuota de manejo no autorizado o no informado';
    solicitud = 'Aclaración y anulación del cobro no reconocido de cuota de manejo';
    resumen = 'Cuestiona cobro de cuota de manejo que considera no autorizada o no pactada.';
  } else if (lower.includes('explicacion') || lower.includes('aclaracion') || lower.includes('diferencia') || lower.includes('no entiendo') || lower.includes('por que me cobran') || lower.includes('por que cobran') || lower.includes('superior a la esperada') || lower.includes('periodicidad') || lower.includes('condiciones') || lower.includes('revisar el valor') || lower.includes('valor facturado')) {
    sub = 'ACLARACIÓN DEL VALOR O LAS CONDICIONES';
    intencion = 'Solicitud de explicación o aclaración sobre el valor, periodicidad o condiciones de la cuota de manejo';
    problema = 'Diferencia o duda sobre el valor y condiciones de la cuota de manejo facturada';
    solicitud = 'Explicación detallada de las condiciones y valor facturado por manejo';
    resumen = 'Solicita aclaración del valor o condiciones de cobro de la cuota de manejo.';
  } else if (lower.includes('reposicion') || lower.includes('tarjeta adicional') || lower.includes('plastico adicional') || lower.includes('producto adicional') || lower.includes('amparada')) {
    sub = 'OTRO MOTIVO DE CUOTA DE MANEJO';
    intencion = 'Reclamación o solicitud sobre cuota de manejo por motivo específico';
    problema = 'Cobro de cuota de manejo por reposición o producto adicional';
    solicitud = 'Ajuste de cuota de manejo según condiciones especiales';
    resumen = 'Reclamo sobre cuota de manejo asociada a condiciones especiales del producto.';
  }

  const prodDesc = detectedProduct !== 'NO ESPECIFICADO' ? ` en ${detectedProduct.toLowerCase()}` : '';

  return {
    matches: true,
    subcategoria: sub,
    intencion,
    problema: `${problema}${prodDesc}`,
    solicitud,
    resumen: generateConciseSummary(text, 'CUOTAS DE MANEJO', sub, detectedProduct, resumen)
  };
}

/**
 * Deep contextual detection and subcategorization for HONORARIOS Y GASTOS DE COBRANZA
 */
export function detectHonorariosCobranza(
  text: string,
  submotivo: string,
  detectedProduct: string
): {
  matches: boolean;
  subcategoria: string;
  intencion: string;
  problema: string;
  solicitud: string;
  resumen: string;
} {
  const lower = text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const submotivoLower = (submotivo || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

  const hasHonorariosWord =
    lower.includes('honorarios de cobranza') ||
    lower.includes('honorario de cobranza') ||
    lower.includes('honorarios de cobro') ||
    lower.includes('honorario de cobro') ||
    lower.includes('honorarios cobranza') ||
    lower.includes('honorarios cobro') ||
    lower.includes('honorarios juridicos') ||
    lower.includes('honorarios prejuridicos') ||
    lower.includes('honorarios pre-juridicos') ||
    lower.includes('honorarios de abogado') ||
    lower.includes('honorarios de abogada') ||
    lower.includes('honorarios de recuperacion') ||
    lower.includes('cargo por honorarios') ||
    lower.includes('cargo de honorarios') ||
    lower.includes('servicios de cobranza') ||
    lower.includes('cobro prejuridico') ||
    lower.includes('cobranza prejuridica');

  const hasGastosCobranzaWord =
    lower.includes('gastos de cobranza') ||
    lower.includes('gasto de cobranza') ||
    lower.includes('gastos cobranza') ||
    lower.includes('gasto cobranza') ||
    lower.includes('gastos de cobro') ||
    lower.includes('gasto de cobro') ||
    lower.includes('gastos cobro') ||
    lower.includes('gasto cobro') ||
    lower.includes('gestion de cobranza') ||
    lower.includes('gestion de cobro') ||
    lower.includes('recuperacion de cartera') ||
    lower.includes('cargo por cobranza') ||
    lower.includes('cargos por cobranza') ||
    lower.includes('cargos de cobranza') ||
    lower.includes('gastos de recuperacion') ||
    lower.includes('gasto de recuperacion');

  const hasSubmotivoSignal =
    submotivoLower.includes('cobranza') ||
    submotivoLower.includes('honorarios') ||
    submotivoLower.includes('prejuridico') ||
    submotivoLower.includes('gastos cobro');

  const hasNotOverdueClaim =
    lower.includes('no estaba en mora') ||
    lower.includes('no me encontraba en mora') ||
    lower.includes('estaba al dia') ||
    lower.includes('al dia con mis pagos') ||
    lower.includes('al dia con mis obligaciones') ||
    lower.includes('al dia en mis pagos') ||
    lower.includes('pague antes de la fecha') ||
    lower.includes('pague oportunamente') ||
    lower.includes('a tiempo') ||
    lower.includes('al tiempo') ||
    lower.includes('pagado a tiempo') ||
    lower.includes('pague a tiempo') ||
    lower.includes('pagada a tiempo') ||
    lower.includes('no tenia cuotas vencidas') ||
    lower.includes('no tenia mora') ||
    lower.includes('sin mora') ||
    lower.includes('sin estar en mora') ||
    lower.includes('mora inexistente') ||
    lower.includes('retraso que no existio') ||
    lower.includes('mora fue causada por') ||
    lower.includes('mora causada por') ||
    lower.includes('aplicaron el pago tarde') ||
    lower.includes('aplicaron un pago tarde') ||
    lower.includes('aplicacion tardia del pago');

  const hasPaidDebtClaim =
    lower.includes('despues de pagar') ||
    lower.includes('despues del pago') ||
    lower.includes('despues de haber pagado') ||
    lower.includes('habiendo pagado') ||
    lower.includes('ya estaba pagada') ||
    lower.includes('ya habia pagado') ||
    lower.includes('ya habia realizado el pago') ||
    lower.includes('deuda pagada') ||
    lower.includes('obligacion pagada') ||
    lower.includes('pago total') ||
    lower.includes('ya habia cancelado') ||
    lower.includes('cancelada en su totalidad');

  const hasCollectionChargeContext =
    hasHonorariosWord ||
    hasGastosCobranzaWord ||
    hasSubmotivoSignal ||
    lower.includes('cobranza') ||
    lower.includes('casa de cobro') ||
    lower.includes('agencia de cobro') ||
    lower.includes('abogado') ||
    lower.includes('prejuridic') ||
    (hasNotOverdueClaim && (lower.includes('cobro') || lower.includes('cargo') || lower.includes('facturaron') || lower.includes('gastos')));

  // Disambiguation: interest alone is NOT honorarios/gastos de cobranza
  const isOnlyInterestDispute =
    (lower.includes('intereses de mora') || lower.includes('intereses corrientes') || lower.includes('interes de mora') || lower.includes('tasa de interes')) &&
    !hasHonorariosWord &&
    !hasGastosCobranzaWord &&
    !hasSubmotivoSignal &&
    !lower.includes('cobranza');

  if (isOnlyInterestDispute) {
    return { matches: false, subcategoria: '', intencion: '', problema: '', solicitud: '', resumen: '' };
  }

  // Disambiguation: loan requests without collection claims
  if (!hasHonorariosWord && !hasGastosCobranzaWord && !hasSubmotivoSignal && !lower.includes('cobranza')) {
    if (lower.includes('extracto') || lower.includes('paz y salvo') || lower.includes('certificado') || lower.includes('derecho de peticion')) {
      return { matches: false, subcategoria: '', intencion: '', problema: '', solicitud: '', resumen: '' };
    }
  }

  const isMatch =
    hasHonorariosWord ||
    hasGastosCobranzaWord ||
    hasSubmotivoSignal ||
    ((hasNotOverdueClaim || hasPaidDebtClaim) && hasCollectionChargeContext);

  if (!isMatch) {
    return { matches: false, subcategoria: '', intencion: '', problema: '', solicitud: '', resumen: '' };
  }

  let sub = 'GASTOS DE COBRANZA';
  let intencion = 'Inconformidad con cobro de gastos de cobranza en su obligación';
  let problema = 'Cobro de gastos de cobranza';
  let solicitud = 'Revisión y aclaración de los gastos de cobranza';
  let resumen = 'Inconformidad con cobro de gastos de cobranza en su obligación.';

  if (hasNotOverdueClaim) {
    sub = 'COBRO CUESTIONADO POR NO ESTAR EN MORA';
    intencion = 'Cuestiona cobro de gastos de cobranza u honorarios manifestando no haber incurrido en mora o haber pagado oportunamente';
    problema = 'Cobro de gastos de cobranza u honorarios a pesar de estar al día';
    solicitud = 'Verificación de fechas de pago y eliminación o reintegro del cobro de cobranza';
    resumen = 'Cuestiona gastos de cobranza porque manifiesta estar al día en sus pagos.';
  } else if (hasPaidDebtClaim) {
    sub = 'COBRO DESPUÉS DEL PAGO';
    intencion = 'Reclamo por cobro de honorarios o gastos de cobranza aplicados con posterioridad al pago de la obligación';
    problema = 'Cargo de cobranza aplicado tras el pago o cancelación de la deuda';
    solicitud = 'Eliminación o devolución de gastos de cobranza aplicados tras el pago';
    resumen = 'Reclama por gastos de cobranza aplicados después de haber pagado la obligación.';
  } else if (lower.includes('normaliz') || lower.includes('reestructur') || lower.includes('acuerdo de pago') || lower.includes('alivio')) {
    sub = 'COBRO POSTERIOR A NORMALIZACIÓN';
    intencion = 'Inconformidad por cargos de cobranza u honorarios aplicados tras normalización o acuerdo sobre la obligación';
    problema = 'Cobro de honorarios o gastos de cobro tras acuerdo de normalización';
    solicitud = 'Retiro de los honorarios de cobranza en cumplimiento del acuerdo';
    resumen = 'Reclama cobro de honorarios tras haber normalizado la obligación.';
  } else if (lower.includes('devol') || lower.includes('reversion') || lower.includes('reintegr') || lower.includes('eliminar') || lower.includes('retirar') || lower.includes('ajuste del saldo') || lower.includes('quitar')) {
    sub = 'DEVOLUCIÓN O REVERSIÓN';
    intencion = 'Solicitud de devolución, reintegro o eliminación de valores cobrados por cobranza u honorarios';
    problema = 'Cobro de cobranza u honorarios cuya devolución o eliminación se solicita';
    solicitud = 'Reintegro o anulación de los valores cargados por honorarios o cobranza';
    resumen = 'Solicita devolución o eliminación de honorarios y gastos de cobranza.';
  } else if (lower.includes('duplicad') || lower.includes('doble') || lower.includes('repetid') || lower.includes('dos veces')) {
    sub = 'COBRO DUPLICADO';
    intencion = 'Reclamo por cargos de cobranza u honorarios cobrados de manera repetida o duplicada';
    problema = 'Cobro duplicado de honorarios o gastos de cobranza';
    solicitud = 'Devolución o anulación del cobro duplicado de cobranza';
    resumen = 'Reclama cobro duplicado de gastos de cobranza u honorarios.';
  } else if (lower.includes('excesiv') || lower.includes('desproporcionad') || lower.includes('porcentaje') || lower.includes('calculo') || lower.includes('como calcularon') || lower.includes('no corresponde a la deuda') || lower.includes('mas de lo debido') || lower.includes('muy alto')) {
    sub = 'VALOR O CÁLCULO NO CONFORME';
    intencion = 'Desacuerdo con el porcentaje, cálculo o valor liquidado por honorarios y gastos de cobranza';
    problema = 'Valor o cálculo de honorarios de cobranza considerado excesivo';
    solicitud = 'Revisión y ajuste del porcentaje o valor liquidado por gastos de cobranza';
    resumen = 'Solicita aclaración o reducción del valor cobrado por honorarios de cobranza.';
  } else if (lower.includes('soporte') || lower.includes('sin comunic') || lower.includes('no recibi llamada') || lower.includes('no recibi comunicacion') || lower.includes('que gestion') || lower.includes('factura') || lower.includes('no me informaron') || lower.includes('no reconozco la gestion') || lower.includes('no hubo gestion')) {
    sub = 'FALTA DE INFORMACIÓN O SOPORTES';
    intencion = 'Solicitud de soportes o aclaración de gestiones que originaron el cobro de cobranza u honorarios';
    problema = 'Falta de soportes o comunicación previa sobre gestión de cobranza';
    solicitud = 'Envío de soportes y justificación de la gestión de cobro facturada';
    resumen = 'Solicita soportes de la gestión que originó los honorarios de cobranza.';
  } else if (hasHonorariosWord || lower.includes('abogado') || lower.includes('prejuridic')) {
    sub = 'COBRO DE HONORARIOS';
    intencion = 'Inconformidad o reclamación por cobro de honorarios de cobranza o abogado';
    problema = 'Cobro de honorarios de abogado o cobranza';
    solicitud = 'Aclaración o ajuste de honorarios de cobranza facturados';
    resumen = 'Inconformidad con cobro de honorarios jurídicos o prejurídicos de cobranza.';
  } else {
    sub = 'GASTOS DE COBRANZA';
    intencion = 'Inconformidad o reclamación por cargo de gastos de cobranza o gestión de cobro';
    problema = 'Cargo de gastos de cobranza en estado de cuenta';
    solicitud = 'Revisión y aclaración de los gastos de cobranza cargados a su saldo';
    resumen = 'Inconformidad con cobro de gastos de cobranza en su obligación.';
  }

  if (lower.includes('cuota de manejo') || lower.includes('cuotas de manejo')) {
    problema = `${problema} y cuota de manejo`;
    solicitud = `${solicitud} y revisión de cuota de manejo`;
  }

  const prodDesc = detectedProduct !== 'NO ESPECIFICADO' ? ` en ${detectedProduct.toLowerCase()}` : '';

  return {
    matches: true,
    subcategoria: sub,
    intencion,
    problema: `${problema}${prodDesc}`,
    solicitud,
    resumen: generateConciseSummary(text, 'HONORARIOS Y GASTOS DE COBRANZA', sub, detectedProduct, resumen)
  };
}

/**
 * Deterministic business rules engine prioritizing explicit business rules
 * over general statistical or semantic similarity.
 */
export function classifyPQRDeterministic(
  record: PQRInputRecord,
  internalOpts?: { skipParenthetical?: boolean; skipMinLengthCheck?: boolean }
): PQRClassificationResult {
  const expediente = String(record.numero_expediente || '').trim();
  const rawOriginal = String(record.descripcion_original || '').trim();

  // Texto original conservado intacto vs. texto limpio exclusivamente para clasificación
  const cleanForClass = cleanTextForClassification(rawOriginal);
  const crmPrep = preprocessCrmDescription(cleanForClass);
  const rawText = crmPrep.cleanedText;
  const lower = rawText.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const cleanAlpha = lower.replace(/[^a-z0-9]/g, '');

  const submotivoLower = String(record.submotivo_original || record.resumen_original || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  const cleanedRecord: PQRInputRecord = {
    ...record,
    descripcion_original: rawText
  };
  const fullContextText =
    preprocessCrmDescription(cleanTextForClassification(extractFullContextText(cleanedRecord))).cleanedText || rawText;
  const fullLower = fullContextText.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

  const declaredCrmProduct = extractDeclaredCrmProduct(rawOriginal);
  let detectedProduct = normalizeProductName(
    crmPrep.checkedProduct ||
      declaredCrmProduct?.normalized ||
      detectProduct(fullContextText, record.submotivo_original || record.resumen_original, record.producto_original)
  );

  // =========================================================================
  // REVISIÓN HUMANA (PROTOCOLO PASO 1 / FILTRO PREVIO OBLIGATORIO)
  // Si la descripción está vacía, dice literalmente "Descripción", tiene < 20
  // caracteres útiles, queda con < 4 palabras con significado al quitar ruido/
  // referencias, solo remite a anexo/derecho de petición o menciona únicamente
  // el nombre aislado del producto.
  // =========================================================================
  const isEssentiallyEmpty =
    cleanAlpha.length === 0 ||
    cleanAlpha === 'descripcion' ||
    cleanAlpha === 'descrip' ||
    cleanAlpha === 'sindescripcion' ||
    cleanAlpha === 'na' ||
    cleanAlpha === 'null' ||
    cleanAlpha === 'none' ||
    cleanAlpha === 'noaplica' ||
    cleanAlpha === 'revisar' ||
    cleanAlpha === 'revision' ||
    cleanAlpha === 'revisarmicaso' ||
    cleanAlpha === 'solicitorevisarmicaso' ||
    cleanAlpha === 'solicitorevision' ||
    cleanAlpha === 'favorrevisar' ||
    cleanAlpha === 'revisionhumana' ||
    cleanAlpha === 'revisarcaso' ||
    cleanAlpha === 'ayuda' ||
    cleanAlpha === 'caso' ||
    cleanAlpha === 'informacion' ||
    cleanAlpha === 'cobro' ||
    cleanAlpha === 'cobros' ||
    cleanAlpha === 'comision' ||
    cleanAlpha === 'honorario' ||
    cleanAlpha === 'honorarios' ||
    cleanAlpha === 'gastos' ||
    (!internalOpts?.skipMinLengthCheck && crmPrep.isInsufficientOrLiteralDescription);

  if (isEssentiallyEmpty) {
    return {
      expediente,
      categoria_principal: 'REVISIÓN HUMANA',
      subcategoria: 'INFORMACIÓN INSUFICIENTE',
      resumen_requerimiento: 'Descripción vacía, literal "Descripción" o menor a 20 caracteres útiles.',
      intencion_cliente: 'Sin información de solicitud identificable',
      confianza: 30,
      requiere_revision_humana: true,
      motivo_de_revision: 'La descripción útil tras limpiar ruido CRM está vacía, dice literalmente "Descripción" o tiene menos de 20 caracteres útiles.',
      motivo_revision_estandar: 'Sin contenido (revisar adjunto o CRM)',
      producto_detectado: detectedProduct,
      problema_principal: 'Descripción insuficiente para determinar el tema',
      solicitud_cliente: 'Información insuficiente',
      evidencia_textual: rawText || rawOriginal
    };
  }

  // Referencia exclusiva a adjunto, "se adjunta derecho de petición", soporte o correo sin contexto ni requerimiento descrito
  if (isAttachmentWithoutContext(rawOriginal)) {
    return {
      expediente,
      categoria_principal: 'REVISIÓN HUMANA',
      subcategoria: 'INFORMACIÓN INSUFICIENTE',
      resumen_requerimiento: 'Solo remite a adjunto, anexo o derecho de petición sin explicar el fondo.',
      intencion_cliente: 'Información insuficiente para identificar el motivo sin consultar el anexo',
      confianza: 35,
      requiere_revision_humana: true,
      motivo_de_revision: 'La descripción únicamente remite a un documento adjunto, anexo o derecho de petición sin explicar producto, hecho ni solicitud de fondo.',
      motivo_revision_estandar: 'Sin contenido (revisar adjunto o CRM)',
      producto_detectado: detectedProduct,
      problema_principal: 'Remisión exclusiva a adjunto o anexo sin descripción del caso',
      solicitud_cliente: 'No especificada en el texto (requiere revisar adjunto)',
      evidencia_textual: rawText || rawOriginal
    };
  }

  // Separación explícita de "Sin contenido": al quitar referencias/ruido (RE:, RV:, "Damos respuesta a su...",
  // EXP ANT, radicados, adjunto/se anexa, Documentos: *.pdf/.jpg, Producto asociado, Detalle de tu solicitud)
  // quedan menos de 4 palabras con significado.
  if (!internalOpts?.skipMinLengthCheck && isSinContenidoParaClasificar(rawOriginal)) {
    return {
      expediente,
      categoria_principal: 'REVISIÓN HUMANA',
      subcategoria: 'INFORMACIÓN INSUFICIENTE',
      resumen_requerimiento: 'Sin contenido sustantivo tras quitar referencias, adjuntos o ruido CRM.',
      intencion_cliente: 'Sin información suficiente en el texto (revisar adjunto o CRM)',
      confianza: 35,
      requiere_revision_humana: true,
      motivo_de_revision: 'Sin contenido: al quitar referencias, adjuntos y ruido CRM quedan menos de 4 palabras con significado.',
      motivo_revision_estandar: 'Sin contenido (revisar adjunto o CRM)',
      producto_detectado: detectedProduct,
      problema_principal: 'Texto sin contenido sustantivo tras filtrar referencias y ruido CRM',
      solicitud_cliente: 'Revisar adjunto o detalle completo en CRM',
      evidencia_textual: rawText || rawOriginal
    };
  }

  // Mención aislada de producto sin acción, sin reclamo y sin verbo
  const isIsolatedProduct =
    cleanAlpha === 'cuentadeahorros' ||
    cleanAlpha === 'cuentacorriente' ||
    cleanAlpha === 'cuenta' ||
    cleanAlpha === 'micuenta' ||
    cleanAlpha === 'problemaconcuenta' ||
    cleanAlpha === 'tarjetadecredito' ||
    cleanAlpha === 'mitarjetadecredito' ||
    cleanAlpha === 'tarjetadecreditovisa' ||
    cleanAlpha === 'tarjetadecreditomastercard' ||
    cleanAlpha === 'tarjetadecreditoamex' ||
    cleanAlpha === 'tarjetadecreditoamericanexpress' ||
    cleanAlpha === 'tarjetasdecredito' ||
    cleanAlpha === 'tarjetacredito' ||
    cleanAlpha === 'tarjeta' ||
    cleanAlpha === 'mitarjeta' ||
    cleanAlpha === 'tarjetadebito' ||
    cleanAlpha === 'problemacontarjeta' ||
    cleanAlpha === 'cdt' ||
    cleanAlpha === 'seguro' ||
    cleanAlpha === 'credito' ||
    cleanAlpha === 'prestamo' ||
    (!rawText.includes(' ') && (cleanAlpha.includes('tarjeta') || cleanAlpha.includes('cuenta') || cleanAlpha.includes('credito'))) ||
    (rawText.trim().split(/\s+/).length <= 4 && (lower.includes('tarjeta') || lower.includes('cuenta')) && !(
      lower.includes('pago') || lower.includes('cobro') || lower.includes('error') || lower.includes('falla') ||
      lower.includes('cupo') || lower.includes('avance') || /\brobo\b/i.test(lower) || lower.includes('hurto') ||
      lower.includes('fraude') || lower.includes('reconozco') || lower.includes('desconozco') || lower.includes('autorice') ||
      lower.includes('extracto') || lower.includes('cuota') || lower.includes('interes') || lower.includes('devolucion') ||
      lower.includes('diferid') || lower.includes('cancel') || lower.includes('activ') || lower.includes('bloque') ||
      lower.includes('reposic') || lower.includes('entrega') || lower.includes('milla') || lower.includes('punto') ||
      isValidEmbargoContext(rawText) || lower.includes('seguro') || lower.includes('no aparece') ||
      lower.includes('pse') || lower.includes('cdt') || lower.includes('transferencia') || lower.includes('movimiento')
    ));

  if (isIsolatedProduct) {
    const prodName = detectedProduct !== 'NO ESPECIFICADO' ? detectedProduct : 'producto';
    return {
      expediente,
      categoria_principal: 'REVISIÓN HUMANA',
      subcategoria: 'INFORMACIÓN INSUFICIENTE',
      resumen_requerimiento: `Solo menciona ${prodName.toLowerCase()} sin especificar la solicitud o inconveniente.`,
      intencion_cliente: 'Información insuficiente para determinar el motivo de reclamación',
      confianza: 30,
      requiere_revision_humana: true,
      motivo_de_revision: `El caso únicamente menciona ${prodName.toLowerCase()} sin describir ningún hecho, inconveniente o solicitud específica.`,
      motivo_revision_estandar: 'Sin contenido (revisar adjunto o CRM)',
      producto_detectado: detectedProduct,
      problema_principal: 'Mención de producto sin problema específico',
      solicitud_cliente: 'No especificada',
      evidencia_textual: rawText || rawOriginal
    };
  }

  // PROTOCOLO PASO 3d: Inconformidad con respuesta anterior / radicado anterior / expediente SAC o queja contra asesor
  // Si existe motivo de fondo indicado entre paréntesis, clasifica por ese motivo de fondo.
  const priorRespCtx = extractPriorResponseOrAdvisorContext(rawText);
  if (
    !internalOpts?.skipParenthetical &&
    priorRespCtx.isPriorResponseOrAdvisorDissatisfaction &&
    priorRespCtx.parentheticalMotifs.length > 0
  ) {
    for (const motif of priorRespCtx.parentheticalMotifs) {
      const motifRes = classifyPQRDeterministic(
        {
          numero_expediente: expediente,
          descripcion_original: motif,
          resumen_original: '',
          submotivo_original: '',
          producto_original: detectedProduct !== 'NO ESPECIFICADO' ? detectedProduct : record.producto_original
        },
        { skipParenthetical: true, skipMinLengthCheck: true }
      );
      if (
        motifRes.categoria_principal !== 'REVISIÓN HUMANA' &&
        motifRes.categoria_principal !== 'OTRAS' &&
        motifRes.categoria_principal !== 'SERVICIO / ATENCIÓN'
      ) {
        const resolvedProd = normalizeProductName(
          detectedProduct !== 'NO ESPECIFICADO' ? detectedProduct : motifRes.producto_detectado
        );
        return {
          ...motifRes,
          producto_detectado: resolvedProd,
          evidencia_textual: extractCoreEvidence(rawOriginal, rawText)
        };
      }
    }
  }

  // Pre-run deep contextual detectors for Cuotas de Crédito, Condiciones, Cuotas de Manejo, Honorarios/Gastos de Cobranza and CDT
  const creditoRes = detectCreditoCarteraCuotas(fullContextText, record.submotivo_original || '', detectedProduct);
  const condicionesRes = detectCondicionesCredito(fullContextText, record.submotivo_original || '', detectedProduct);
  const cuotaRes = detectCuotasDeManejo(fullContextText, record.submotivo_original || '', detectedProduct);
  const cobranzaRes = detectHonorariosCobranza(fullContextText, record.submotivo_original || '', detectedProduct);
  const cdtRes = detectCDT(rawText, record.submotivo_original || record.resumen_original, crmPrep.checkedProduct || record.producto_original);

  // Clean "tarjeta de credito" from matching generic loan "credito"
  const textWithoutTarjetaCredito = lower.replace(/tarjeta(s)?\s+(de\s+)?credito/g, ' ');

  // =========================================================================
  // PRIORIDAD 1: FRAUDES
  // Si el cliente manifiesta que NO reconoce una operación, compra, producto o movimiento.
  // Exception: insurance enrollment disputes, condiciones, cuotas de manejo disputes, cobranza disputes,
  // and CDT operational disputes (such as unauthorized automatic renewal) belong to their specific categories.
  // =========================================================================
  const isInsuranceDispute = lower.includes('seguro') || lower.includes('poliza');
  const isCondicionesDispute = condicionesRes.matches;
  const isCuotaManejoDispute = cuotaRes.matches;
  const isCobranzaDispute = cobranzaRes.matches;
  const isCreditoDispute = creditoRes.matches && (
    creditoRes.subcategoria === 'REVERSIÓN' ||
    creditoRes.subcategoria === 'TITULARES' ||
    creditoRes.subcategoria === 'AUMENTO DE CUOTA' ||
    creditoRes.subcategoria === 'ENDOSO' ||
    creditoRes.subcategoria === 'FRECH' ||
    creditoRes.subcategoria === 'REAPLICACIONES' ||
    creditoRes.subcategoria === 'HÁBITO DE PAGO' ||
    creditoRes.subcategoria === 'HISTÓRICO DE PAGO' ||
    creditoRes.subcategoria === 'CAMBIO DE FECHA' ||
    creditoRes.subcategoria === 'PLAN DE PAGOS'
  );
  const isCDTOperationalDispute = cdtRes.matches && (
    cdtRes.subcategoria === 'RENOVACIÓN' ||
    cdtRes.subcategoria === 'RENDIMIENTOS / INTERESES' ||
    cdtRes.subcategoria === 'CANCELACIÓN' ||
    cdtRes.subcategoria === 'PAGO' ||
    cdtRes.subcategoria === 'CERTIFICADO DE SALDO O DECEVAL' ||
    cdtRes.subcategoria === 'CERTIFICADOS TRIBUTARIOS' ||
    cdtRes.subcategoria === 'VISUALIZACIÓN' ||
    (cdtRes.subcategoria === 'APERTURA' && !lower.includes('suplant') && !lower.includes('robaron'))
  );

  const isClarificationWithoutFraudDenial =
    lower.includes('no entiendo') ||
    lower.includes('no conozco la procedencia') ||
    lower.includes('solicito aclaracion') ||
    lower.includes('pedir aclaracion') ||
    lower.includes('solicito explicacion') ||
    lower.includes('detalle de transacciones') ||
    lower.includes('detalle de movimientos') ||
    lower.includes('consolidacion y detalle') ||
    lower.includes('tengo dudas con');

  const isNonFraudContext = hasNonFraudDesconoceOrConfirmedUnblock(
    rawText,
    crmPrep.confirmedRecognitionByCheckbox
  );

  const hasExpressFraudDenial =
    !isNonFraudContext &&
    (lower.includes('no reconozco') ||
      lower.includes('no reconoce') ||
      lower.includes('no reconocid') ||
      lower.includes('desconozco') ||
      lower.includes('desconoce') ||
      lower.includes('desconocemos') ||
      lower.includes('yo no hice') ||
      lower.includes('no fui yo') ||
      lower.includes('no lo hice') ||
      lower.includes('no realice') ||
      lower.includes('no he realizado') ||
      lower.includes('no he hecho') ||
      lower.includes('no autorice') ||
      lower.includes('no autorizo') ||
      lower.includes('no autoriza') ||
      lower.includes('no autorizada') ||
      lower.includes('sin autorizacion') ||
      lower.includes('sin mi autorizacion') ||
      lower.includes('sin consentimiento') ||
      lower.includes('nunca hice') ||
      lower.includes('nunca realice') ||
      lower.includes('no recuerdo haber realizado') ||
      lower.includes('me robaron') ||
      lower.includes('me hurtaron') ||
      /\bhurto\b/i.test(lower) ||
      /\brobo\b/i.test(lower) ||
      lower.includes('clonacion') ||
      lower.includes('clonada') ||
      lower.includes('clonaron') ||
      lower.includes('suplantacion') ||
      lower.includes('suplantaron') ||
      lower.includes('uso no autorizado') ||
      lower.includes('operacion desconocida') ||
      lower.includes('movimiento desconocido') ||
      lower.includes('compra desconocida') ||
      lower.includes('debito desconocido') ||
      lower.includes('retiro desconocido') ||
      lower.includes('transaccion desconocida') ||
      lower.includes('consumo desconocido') ||
      lower.includes('compra que no hice') ||
      lower.includes('debito que no hice') ||
      lower.includes('retiro que no hice') ||
      lower.includes('pago que no hice') ||
      lower.includes('no reconozco el producto') ||
      lower.includes('no reconozco esta tarjeta') ||
      lower.includes('no reconozco esta cuenta') ||
      /\bfraude\b/i.test(lower) ||
      lower.includes('fraudulenta') ||
      submotivoLower.includes('no reconoce') ||
      /\bfraude\b/i.test(submotivoLower));

  const hasSoftUnknownFraudCue =
    !isNonFraudContext &&
    (lower.includes('desconocid') ||
      lower.includes('no tengo conocimiento') ||
      lower.includes('no se que es') ||
      lower.includes('no se de donde salio') ||
      lower.includes('no se de que es') ||
      lower.includes('cargo desconocido'));

  const isMerchandiseDisputeTemplate =
    /\b(?:transacciones?\s+asociad[oa]s?\s+a\s*\[?\s*mercancia\s+no\s+recibida(?:\s+o\s+defectuosa)?\s*\]?|mercancia\s+no\s+recibida\s+o\s+defectuosa)\b/i.test(
      lower
    );

  const hasNeverHadProductCue =
    /\b(?:no\s+(?:haber|ha|he)\s+tenido\s+nunca|nunca\s+(?:haber|ha|he)\s+tenido|nunca\s+(?:tuvo|tuve)\s+(?:ese|esa|este|esta|el|la|un|una)?\s*(?:producto|tarjeta|tc|credito|cuenta|cdt|prestamo|obligacion|leasing|libranza))\b/i.test(
      lower
    );

  const isFraudManifestation =
    !isNonFraudContext &&
    !isMerchandiseDisputeTemplate &&
    !isInsuranceDispute &&
    !isCondicionesDispute &&
    !isCuotaManejoDispute &&
    !isCobranzaDispute &&
    !isCreditoDispute &&
    !isCDTOperationalDispute &&
    (hasExpressFraudDenial ||
      hasNeverHadProductCue ||
      (hasSoftUnknownFraudCue && !isClarificationWithoutFraudDenial));

  if (isFraudManifestation) {
    const isTheft =
      hasNeverHadProductCue ||
      lower.includes('suplantacion') ||
      lower.includes('suplantaron') ||
      lower.includes('clonacion') ||
      lower.includes('clonada') ||
      lower.includes('clonaron') ||
      lower.includes('me robaron') ||
      /\bhurto\b/i.test(lower) ||
      lower.includes('me hurtaron');

    const sub = isTheft ? 'SUPLANTACIÓN O ROBO' : 'OPERACIÓN NO RECONOCIDA';
    const prodDesc = detectedProduct !== 'NO ESPECIFICADO' ? ` en ${detectedProduct.toLowerCase()}` : '';
    const fraudConf = hasNeverHadProductCue && !hasExpressFraudDenial ? 85 : 98;
    return {
      expediente,
      categoria_principal: 'FRAUDES',
      subcategoria: sub,
      resumen_requerimiento: generateConciseSummary(rawText, 'FRAUDES', sub, detectedProduct, hasNeverHadProductCue ? `Cliente manifiesta no haber tenido nunca el producto reportado${prodDesc}.` : `Cliente no reconoce compra u operación registrada${prodDesc}.`),
      intencion_cliente: hasNeverHadProductCue ? 'Cliente niega haber tenido o contratado el producto (posible suplantación)' : 'Cliente manifiesta desconocimiento o no autorización de operación o producto',
      confianza: fraudConf,
      requiere_revision_humana: false,
      producto_detectado: detectedProduct,
      problema_principal: hasNeverHadProductCue ? `Posible suplantación: cliente afirma no haber tenido nunca el producto${prodDesc}` : `Operación o compra no reconocida por el cliente${prodDesc}`,
      solicitud_cliente: 'Bloqueo, investigación y reverso de la transacción o producto desconocido',
      evidencia_textual: extractCoreEvidence(rawOriginal, rawText)
    };
  }

  // =========================================================================
  // PRIORIDAD 2: PSE
  // Si el caso hace referencia a PSE (pago, error, soporte de PSE)
  // Conserva el producto detectado (ej: TARJETA DE CRÉDITO)
  // =========================================================================
  const isPSE = /\bpse\b/i.test(lower) || lower.includes('pasarela pse') || /\bpse\b/i.test(submotivoLower);

  if (isPSE) {
    let sub = 'PAGO PSE';
    let intencion = 'Gestión o reclamación sobre transacción PSE';
    let problema = 'Operación o pago a través de pasarela PSE';
    if (lower.includes('error') || lower.includes('rechaz') || lower.includes('no funciona') || lower.includes('fall') || lower.includes('no aplicado') || lower.includes('declinad')) {
      sub = 'ERROR / FALLA PSE';
      intencion = 'Falla técnica o rechazo en operación por pasarela PSE';
      problema = 'Falla o rechazo al pagar mediante pasarela PSE';
    } else if (lower.includes('soporte') || lower.includes('compra') || lower.includes('comprobante')) {
      sub = 'SOPORTE TRANSACCIONAL';
      intencion = 'Consulta o soporte transaccional de pago PSE';
      problema = 'Confirmación y soporte de comprobante de pago PSE';
    }
    return {
      expediente,
      categoria_principal: 'PSE',
      subcategoria: sub,
      resumen_requerimiento: generateConciseSummary(rawText, 'PSE', sub, detectedProduct, `Cliente reporta inconveniente con pago o transacción a través de PSE.`),
      intencion_cliente: intencion,
      confianza: 98,
      requiere_revision_humana: false,
      producto_detectado: detectedProduct,
      problema_principal: problema,
      solicitud_cliente: 'Acreditación, confirmación o soporte de pago PSE',
      evidencia_textual: extractCleanEvidence(rawOriginal)
    };
  }

  // =========================================================================
  // PRIORIDAD 3: CDT
  // Únicamente si hace referencia explícita e inequívoca a un Certificado de Depósito a Término.
  // La palabra "cuenta" NUNCA es CDT.
  // =========================================================================
  if (cdtRes.matches) {
    if (cdtRes.requiere_revision) {
      return {
        expediente,
        categoria_principal: 'REVISIÓN HUMANA',
        subcategoria: 'INFORMACIÓN INSUFICIENTE',
        resumen_requerimiento: generateConciseSummary(rawText, 'REVISIÓN HUMANA', 'INFORMACIÓN INSUFICIENTE', 'CDT', `Requerimiento sobre CDT requiere revisión humana por información insuficiente.`),
        intencion_cliente: cdtRes.intencion,
        confianza: 65,
        requiere_revision_humana: true,
        motivo_de_revision: cdtRes.motivo_revision || 'El expediente menciona CDT pero no proporciona información suficiente para determinar el motivo específico de la reclamación.',
        producto_detectado: 'CDT',
        problema_principal: cdtRes.problema,
        solicitud_cliente: cdtRes.solicitud,
        evidencia_textual: cdtRes.evidencia
      };
    }

    return {
      expediente,
      categoria_principal: 'CDT',
      subcategoria: cdtRes.subcategoria,
      resumen_requerimiento: generateConciseSummary(rawText, 'CDT', cdtRes.subcategoria, 'CDT', cdtRes.resumen),
      intencion_cliente: cdtRes.intencion,
      confianza: 98,
      requiere_revision_humana: false,
      producto_detectado: 'CDT',
      problema_principal: cdtRes.problema,
      solicitud_cliente: cdtRes.solicitud,
      evidencia_textual: cdtRes.evidencia
    };
  }

  // =========================================================================
  // PRIORIDAD 4: GT5
  // =========================================================================
  const isGT5 =
    lower.includes('cargo a cuenta en oficina') ||
    lower.includes('cargo cuenta dia') ||
    lower.includes('cargo transaccion no aplicada') ||
    lower.includes('transaccion no aplicada') ||
    lower.includes('recup tranx') ||
    lower.includes('recuper tranx') ||
    lower.includes('recuperacion de transaccion') ||
    lower.includes('recuperacion transaccion') ||
    submotivoLower.includes('gt5') ||
    submotivoLower.includes('recup tranx') ||
    submotivoLower.includes('cargo cuenta dia');

  if (isGT5) {
    let sub = 'TRANSACCIÓN NO APLICADA';
    let intencion = 'Movimiento especial GT5 registrado en cuenta';
    if (lower.includes('en oficina')) {
      sub = 'CARGO A CUENTA EN OFICINA';
      intencion = 'Cargo a cuenta realizado en oficina';
    } else if (lower.includes('cuenta dia')) {
      sub = 'CARGO CUENTA DÍA';
      intencion = 'Movimiento de cargo cuenta día';
    } else if (lower.includes('recup tranx') || lower.includes('recuper')) {
      sub = 'RECUP TRANX';
      intencion = 'Ajuste transaccional RECUP TRANX';
    }
    return {
      expediente,
      categoria_principal: 'GT5',
      subcategoria: sub,
      resumen_requerimiento: generateConciseSummary(rawText, 'GT5', sub, detectedProduct, `Cliente solicita revisión de movimiento especial o ajuste GT5 en su cuenta.`),
      intencion_cliente: intencion,
      confianza: 98,
      requiere_revision_humana: false,
      producto_detectado: detectedProduct,
      problema_principal: 'Ajuste operativo especial GT5 en cuenta',
      solicitud_cliente: intencion,
      evidencia_textual: extractCleanEvidence(rawOriginal)
    };
  }

  // =========================================================================
  // PRIORIDAD 5: GMF (4x1000)
  // =========================================================================
  const isGMF =
    lower.includes('4x1000') ||
    lower.includes('4*1000') ||
    lower.includes('cuatro por mil') ||
    lower.includes('gmf') ||
    lower.includes('gravamen') ||
    ((lower.includes('marcar') || lower.includes('marcacion') || lower.includes('desmarcar')) && (lower.includes('cuenta') || lower.includes('exenta') || lower.includes('exento'))) ||
    submotivoLower.includes('4x1000') ||
    submotivoLower.includes('gmf');

  if (isGMF) {
    let sub = 'COBRO';
    let intencion = 'Inconformidad con cobro del gravamen 4x1000';
    if (lower.includes('desmarca') || lower.includes('retirar marcacion') || lower.includes('quitar marcacion')) {
      sub = 'DESMARCACIÓN';
      intencion = 'Solicitud de desmarcación de cuenta';
    } else if (lower.includes('marca') || lower.includes('exen') || lower.includes('solicito marcacion')) {
      sub = 'MARCACIÓN';
      intencion = 'Solicitud de marcación de cuenta como exenta de 4x1000';
    } else if (lower.includes('devol') || lower.includes('reintegro') || lower.includes('reversion')) {
      sub = 'DEVOLUCIÓN';
      intencion = 'Solicitud de devolución de 4x1000 debitado';
    }
    return {
      expediente,
      categoria_principal: 'GMF',
      subcategoria: sub,
      resumen_requerimiento: generateConciseSummary(rawText, 'GMF', sub, detectedProduct, `Cliente solicita gestión del impuesto 4x1000 GMF en su cuenta.`),
      intencion_cliente: intencion,
      confianza: 98,
      requiere_revision_humana: false,
      producto_detectado: detectedProduct,
      problema_principal: 'Cobro o estado de exención del impuesto 4x1000 GMF',
      solicitud_cliente: intencion,
      evidencia_textual: extractCleanEvidence(rawOriginal)
    };
  }

  // =========================================================================
  // PRIORIDAD 6: CONDICIONES / CUOTAS DE CRÉDITO / CUOTAS DE MANEJO / COBRANZA
  // Detección profunda y contextual con desambiguación y soporte concurrente
  // =========================================================================

  // 6.0 Concurrencia entre Cuotas de Crédito / Cartera y Cuotas de Manejo (ej. Caso 8)
  if (creditoRes.matches && cuotaRes.matches) {
    const creditoKeywords = ['credito', 'prestamo', 'vivienda', 'leasing', 'libranza', 'plan de pagos', 'amortizacion', 'cuota del credito', 'cuota de credito', 'aumento la cuota', 'aumento de cuota', 'cuota'];
    const cuotaKeywords = ['cuota de manejo', 'cuotas de manejo', 'cuota manejo', 'administracion de la tarjeta', 'administracion de mi tarjeta'];

    let firstCreditoPos = 999999;
    for (const kw of creditoKeywords) {
      const idx = fullLower.indexOf(kw);
      if (idx !== -1 && idx < firstCreditoPos) firstCreditoPos = idx;
    }
    let firstCuotaPos = 999999;
    for (const kw of cuotaKeywords) {
      const idx = fullLower.indexOf(kw);
      if (idx !== -1 && idx < firstCuotaPos) firstCuotaPos = idx;
    }

    if (firstCreditoPos <= firstCuotaPos) {
      return {
        expediente,
        categoria_principal: 'CRÉDITOS / CARTERA',
        subcategoria: creditoRes.subcategoria,
        resumen_requerimiento: `${creditoRes.resumen} Adicionalmente reclama por cuota de manejo.`,
        intencion_cliente: `${creditoRes.intencion}. Incluye reclamo concurrente sobre cuota de manejo.`,
        confianza: 98,
        requiere_revision_humana: false,
        producto_detectado: creditoRes.producto_detectado || 'CRÉDITO / CARTERA',
        problema_principal: `${creditoRes.problema} y cobro de cuota de manejo`,
        solicitud_cliente: `${creditoRes.solicitud} y revisión de cuota de manejo facturada`,
        evidencia_textual: creditoRes.evidencia || extractCleanEvidence(rawOriginal)
      };
    } else {
      return {
        expediente,
        categoria_principal: 'CUOTAS DE MANEJO',
        subcategoria: cuotaRes.subcategoria,
        resumen_requerimiento: `${cuotaRes.resumen} Adicionalmente reclama por cuota de crédito.`,
        intencion_cliente: `${cuotaRes.intencion}. Incluye reclamo concurrente sobre cuota de crédito.`,
        confianza: 98,
        requiere_revision_humana: false,
        producto_detectado: detectedProduct !== 'NO ESPECIFICADO' ? detectedProduct : 'TARJETA DE CRÉDITO',
        problema_principal: `${cuotaRes.problema} y cuota de crédito`,
        solicitud_cliente: `${cuotaRes.solicitud} y revisión de cuota de crédito`,
        evidencia_textual: extractCleanEvidence(rawOriginal)
      };
    }
  }

  // 6.1 CRÉDITOS / CARTERA (Plan de pagos, FRECH, Aumento de cuota, Endoso, Reversión, Reaplicaciones, Hábito de pago, Histórico de pago, Titulares, Cambio de fecha)
  if (creditoRes.matches) {
    return {
      expediente,
      categoria_principal: 'CRÉDITOS / CARTERA',
      subcategoria: creditoRes.subcategoria,
      resumen_requerimiento: creditoRes.resumen,
      intencion_cliente: creditoRes.intencion,
      confianza: 98,
      requiere_revision_humana: false,
      producto_detectado: creditoRes.producto_detectado || (detectedProduct !== 'NO ESPECIFICADO' ? detectedProduct : 'CRÉDITO / CARTERA'),
      problema_principal: creditoRes.problema,
      solicitud_cliente: creditoRes.solicitud,
      evidencia_textual: creditoRes.evidencia || extractCleanEvidence(rawOriginal)
    };
  }

  // 6.2 Concurrencia entre Condiciones y Cuotas de Manejo
  if (condicionesRes.matches && cuotaRes.matches) {
    const condicionKeywords = ['tasa', 'condicion', 'plazo', 'pactad', 'migrac'];
    const cuotaKeywords = ['cuota de manejo', 'cuotas de manejo', 'cuota manejo', 'administracion de la tarjeta'];

    let firstCondicionPos = 999999;
    for (const kw of condicionKeywords) {
      const idx = fullLower.indexOf(kw);
      if (idx !== -1 && idx < firstCondicionPos) firstCondicionPos = idx;
    }
    let firstCuotaPos = 999999;
    for (const kw of cuotaKeywords) {
      const idx = fullLower.indexOf(kw);
      if (idx !== -1 && idx < firstCuotaPos) firstCuotaPos = idx;
    }

    if (firstCondicionPos <= firstCuotaPos) {
      return {
        expediente,
        categoria_principal: 'CONDICIONES',
        subcategoria: condicionesRes.subcategoria,
        resumen_requerimiento: `${condicionesRes.resumen} Adicionalmente reclama por cuota de manejo.`,
        intencion_cliente: `${condicionesRes.intencion}. Incluye reclamo concurrente sobre cuota de manejo.`,
        confianza: 98,
        requiere_revision_humana: false,
        producto_detectado: condicionesRes.producto_detectado,
        problema_principal: `${condicionesRes.problema} y cobro de cuota de manejo`,
        solicitud_cliente: `${condicionesRes.solicitud} y revisión de cuota de manejo facturada`,
        evidencia_textual: condicionesRes.evidencia
      };
    } else {
      return {
        expediente,
        categoria_principal: 'CUOTAS DE MANEJO',
        subcategoria: cuotaRes.subcategoria,
        resumen_requerimiento: `${cuotaRes.resumen} Adicionalmente reclama por condiciones del crédito.`,
        intencion_cliente: `${cuotaRes.intencion}. Incluye reclamo concurrente sobre condiciones del crédito.`,
        confianza: 98,
        requiere_revision_humana: false,
        producto_detectado: detectedProduct !== 'NO ESPECIFICADO' ? detectedProduct : 'TARJETA DE CRÉDITO',
        problema_principal: `${cuotaRes.problema} y condiciones de crédito`,
        solicitud_cliente: `${cuotaRes.solicitud} y revisión de condiciones`,
        evidencia_textual: extractCleanEvidence(rawOriginal)
      };
    }
  }

  // 6.25 REGLA PRIORITARIA TARJETAS / PRODUCTOS: CANCELACIÓN DE TARJETA DE CRÉDITO O PRODUCTO
  // Tiene prioridad absoluta sobre CONDICIONES cuando el cliente solicita cancelar, cerrar o dar de baja la tarjeta/producto,
  // incluso si menciona inconformidad con condiciones como antecedente.
  const cancelProductoRes = detectCancelacionProductoOTarjeta(
    rawText,
    record.submotivo_original || record.resumen_original || '',
    detectedProduct
  );
  if (cancelProductoRes.matches && !cuotaRes.matches && !cobranzaRes.matches) {
    return {
      expediente,
      categoria_principal: 'PRODUCTOS',
      subcategoria: 'CANCELACIÓN DE PRODUCTOS',
      resumen_requerimiento: cancelProductoRes.resumen,
      intencion_cliente: cancelProductoRes.intencion,
      confianza: 97,
      requiere_revision_humana: false,
      producto_detectado: cancelProductoRes.producto_detectado,
      problema_principal: cancelProductoRes.problema,
      solicitud_cliente: cancelProductoRes.solicitud,
      evidencia_textual: cancelProductoRes.evidencia
    };
  }

  // 6.3 CONDICIONES (CARTERA / CRÉDITOS)
  if (condicionesRes.matches) {
    return {
      expediente,
      categoria_principal: 'CONDICIONES',
      subcategoria: condicionesRes.subcategoria,
      resumen_requerimiento: condicionesRes.resumen,
      intencion_cliente: condicionesRes.intencion,
      confianza: 98,
      requiere_revision_humana: false,
      producto_detectado: condicionesRes.producto_detectado,
      problema_principal: condicionesRes.problema,
      solicitud_cliente: condicionesRes.solicitud,
      evidencia_textual: condicionesRes.evidencia
    };
  }

  // 6.3 Concurrencia entre Cuotas de Manejo y Gastos de Cobranza
  if (cuotaRes.matches && cobranzaRes.matches) {
    const cuotaKeywords = ['cuota de manejo', 'cuotas de manejo', 'cuota manejo', 'administracion de la tarjeta', 'cargo mensual', 'tarifa de manejo'];
    const cobranzaKeywords = ['honorarios', 'cobranza', 'gastos de cobro', 'gasto de cobro', 'prejuridic', 'casa de cobro'];

    let firstCuotaPos = 999999;
    for (const kw of cuotaKeywords) {
      const idx = fullLower.indexOf(kw);
      if (idx !== -1 && idx < firstCuotaPos) firstCuotaPos = idx;
    }
    let firstCobranzaPos = 999999;
    for (const kw of cobranzaKeywords) {
      const idx = fullLower.indexOf(kw);
      if (idx !== -1 && idx < firstCobranzaPos) firstCobranzaPos = idx;
    }

    if (firstCuotaPos <= firstCobranzaPos) {
      return {
        expediente,
        categoria_principal: 'CUOTAS DE MANEJO',
        subcategoria: cuotaRes.subcategoria,
        resumen_requerimiento: `${cuotaRes.resumen} Adicionalmente reclama por gastos de cobranza u honorarios.`,
        intencion_cliente: `${cuotaRes.intencion}. Incluye reclamo concurrente sobre honorarios o gastos de cobranza.`,
        confianza: 98,
        requiere_revision_humana: false,
        producto_detectado: detectedProduct,
        problema_principal: `${cuotaRes.problema} y gastos de cobranza`,
        solicitud_cliente: `${cuotaRes.solicitud} y revisión de gastos de cobranza facturados`,
        evidencia_textual: extractCleanEvidence(rawOriginal)
      };
    } else {
      return {
        expediente,
        categoria_principal: 'HONORARIOS Y GASTOS DE COBRANZA',
        subcategoria: cobranzaRes.subcategoria,
        resumen_requerimiento: `${cobranzaRes.resumen} Adicionalmente reclama por cuota de manejo.`,
        intencion_cliente: `${cobranzaRes.intencion}. Incluye reclamo concurrente sobre cuota de manejo.`,
        confianza: 98,
        requiere_revision_humana: false,
        producto_detectado: detectedProduct,
        problema_principal: `${cobranzaRes.problema} y cobro de cuota de manejo`,
        solicitud_cliente: `${cobranzaRes.solicitud} y revisión de cuota de manejo`,
        evidencia_textual: extractCleanEvidence(rawOriginal)
      };
    }
  }

  // 6.4 Cuotas de Manejo genuinas
  if (cuotaRes.matches) {
    return {
      expediente,
      categoria_principal: 'CUOTAS DE MANEJO',
      subcategoria: cuotaRes.subcategoria,
      resumen_requerimiento: cuotaRes.resumen,
      intencion_cliente: cuotaRes.intencion,
      confianza: 98,
      requiere_revision_humana: false,
      producto_detectado: detectedProduct,
      problema_principal: cuotaRes.problema,
      solicitud_cliente: cuotaRes.solicitud,
      evidencia_textual: extractCleanEvidence(rawOriginal)
    };
  }

  // 6.5 Honorarios y Gastos de Cobranza
  if (cobranzaRes.matches) {
    return {
      expediente,
      categoria_principal: 'HONORARIOS Y GASTOS DE COBRANZA',
      subcategoria: cobranzaRes.subcategoria,
      resumen_requerimiento: cobranzaRes.resumen,
      intencion_cliente: cobranzaRes.intencion,
      confianza: 98,
      requiere_revision_humana: false,
      producto_detectado: detectedProduct,
      problema_principal: cobranzaRes.problema,
      solicitud_cliente: cobranzaRes.solicitud,
      evidencia_textual: extractCleanEvidence(rawOriginal)
    };
  }

  // 6.6 Caso ambiguo de cuota sin contexto (ej. "Mi cuota mensual aumentó y no entiendo por qué")
  const isAmbiguousQuotaIssue =
    (fullLower.includes('cuota') || fullLower.includes('cuotas')) &&
    (fullLower.includes('aumento') || fullLower.includes('aumentaron') || fullLower.includes('incremento') || fullLower.includes('subio') || fullLower.includes('cambio en el valor') || fullLower.includes('valor de la cuota') || fullLower.includes('cuota mensual')) &&
    !cuotaRes.matches &&
    !creditoRes.matches &&
    detectedProduct === 'NO ESPECIFICADO';

  if (isAmbiguousQuotaIssue) {
    return {
      expediente,
      categoria_principal: 'REVISIÓN HUMANA',
      subcategoria: 'INFORMACIÓN INSUFICIENTE',
      resumen_requerimiento: 'Aumento de cuota mensual sin producto ni concepto especificado.',
      intencion_cliente: 'Aclaración de aumento de cuota (requiere información complementaria)',
      confianza: 40,
      requiere_revision_humana: true,
      motivo_de_revision: 'El expediente menciona un aumento de cuota mensual pero no especifica si corresponde a una cuota de crédito, amortización, compra diferida o cargo de manejo, ni indica el producto asociado.',
      producto_detectado: 'NO ESPECIFICADO',
      problema_principal: 'Aumento de cuota mensual sin producto ni concepto especificado',
      solicitud_cliente: 'Aclaración del motivo de aumento de la cuota',
      evidencia_textual: rawText
    };
  }

  // =========================================================================
  // PRIORIDAD 7: SEGUROS (Asociados a tarjeta o individuales)
  // =========================================================================
  if (isInsuranceDispute) {
    const isCancel = lower.includes('cancel') || lower.includes('devol') || lower.includes('desistir') || lower.includes('no autorice');
    const sub = isCancel ? 'CANCELACIÓN Y DEVOLUCIÓN' : 'PÓLIZAS Y COBROS';
    const prodDesc = detectedProduct !== 'NO ESPECIFICADO' ? ` vinculado a ${detectedProduct.toLowerCase()}` : '';
    return {
      expediente,
      categoria_principal: 'SEGUROS',
      subcategoria: sub,
      resumen_requerimiento: generateConciseSummary(rawText, 'SEGUROS', sub, detectedProduct, `Cliente solicita revisión o cancelación de póliza de seguro${prodDesc}.`),
      intencion_cliente: 'Reclamación o trámite referente a pólizas de seguro',
      confianza: 96,
      requiere_revision_humana: false,
      producto_detectado: detectedProduct,
      problema_principal: `Cobro o vinculación de seguro${prodDesc}`,
      solicitud_cliente: isCancel ? 'Cancelación y devolución del seguro' : 'Aclaración de póliza de seguro',
      evidencia_textual: extractCleanEvidence(rawOriginal)
    };
  }

  // =========================================================================
  // PRIORIDAD 8: REGLAS ESPECÍFICAS DE TARJETAS, PAGOS, EMBARGOS Y OPERATIVAS
  // =========================================================================

  // 8.1 EMBARGOS (Medidas judiciales o financieras reales: embargo, desembargo, levantamiento)
  // ¡NUNCA confundir el conector gramatical "sin embargo", bloqueos operativos/seguridad ni "pignorado" con embargo!
  const embargoEvalText = [rawText, record.submotivo_original, record.resumen_original]
    .filter(Boolean)
    .join(' ');
  const isRealEmbargo = isValidEmbargoContext(embargoEvalText);

  if (isRealEmbargo) {
    const isDesembargo = isDesembargoContext(embargoEvalText);
    const sub = isDesembargo ? 'DESEMBARGO' : 'APLICACIÓN DE EMBARGO';
    return {
      expediente,
      categoria_principal: 'EMBARGOS',
      subcategoria: sub,
      resumen_requerimiento: generateConciseSummary(rawText, 'EMBARGOS', sub, detectedProduct, `Cliente solicita trámite de ${sub.toLowerCase()} por oficio judicial.`),
      intencion_cliente: 'Gestión u oficio referente a medida cautelar de embargo',
      confianza: 96,
      requiere_revision_humana: false,
      producto_detectado: detectedProduct,
      problema_principal: 'Medida cautelar de embargo sobre cuenta bancaria',
      solicitud_cliente: isDesembargo ? 'Levantamiento de embargo y desembargo de cuenta' : 'Información sobre aplicación de embargo',
      evidencia_textual: extractCleanEvidence(rawOriginal)
    };
  }

  // 8.15 REGLA A: Ambigüedad real entre TARJETA DE CRÉDITO y CRÉDITOS / CARTERA
  // Solo marca ambiguo cuando haya señales reales de ambos productos Y la categoría cambiaría según cuál sea.
  // Si el pedido no depende del producto (extractos, historial, certificados, paz y salvo, etc.),
  // clasifica por el pedido y asigna producto_detectado = "VARIOS".
  const productoTcCartera = analizarProductoTarjetaVsCartera(
    rawOriginal,
    record.submotivo_original || record.resumen_original || '',
    detectedProduct
  );
  const isMultiProductAgnostic = productoTcCartera.esAmbiguo && isProductAgnosticRequest(rawText);
  if (isMultiProductAgnostic) {
    detectedProduct = 'VARIOS';
  } else if (productoTcCartera.esAmbiguo) {
    return {
      expediente,
      categoria_principal: 'REVISIÓN HUMANA',
      subcategoria: 'INFORMACIÓN INSUFICIENTE',
      resumen_requerimiento: generateConciseSummary(
        rawText,
        'REVISIÓN HUMANA',
        'INFORMACIÓN INSUFICIENTE',
        'NO ESPECIFICADO',
        'Menciona tarjeta de crédito y cartera sin precisar sobre cuál producto solicita la gestión.'
      ),
      intencion_cliente: 'Aclaración del producto involucrado (tarjeta de crédito vs. cartera)',
      confianza: 45,
      requiere_revision_humana: true,
      motivo_de_revision:
        'Producto ambiguo: el expediente menciona señales reales tanto de tarjeta de crédito como de crédito/cartera y la categoría depende del producto.',
      motivo_revision_estandar: 'Producto ambiguo',
      producto_detectado: 'NO ESPECIFICADO',
      problema_principal: 'Ambigüedad de producto entre tarjeta de crédito y obligación de cartera',
      solicitud_cliente: 'Confirmar el producto específico sobre el cual aplica la solicitud',
      evidencia_textual: extractCleanEvidence(rawOriginal)
    };
  }

  // Plantilla explícita de mercancía no recibida o defectuosa (antes de PAGOS y FRAUDES)
  if (isMerchandiseDisputeTemplate) {
    return {
      expediente,
      categoria_principal: 'TARJETAS',
      subcategoria: 'COMPRAS Y DEVOLUCIONES',
      resumen_requerimiento: generateConciseSummary(
        rawText,
        'TARJETAS',
        'COMPRAS Y DEVOLUCIONES',
        detectedProduct !== 'NO ESPECIFICADO' ? detectedProduct : 'TARJETA DE CRÉDITO',
        'Cliente reporta transacciones asociadas a mercancía no recibida o defectuosa.'
      ),
      intencion_cliente: 'Disputa comercial por mercancía no recibida o defectuosa en tarjeta',
      confianza: 85,
      requiere_revision_humana: false,
      producto_detectado: detectedProduct !== 'NO ESPECIFICADO' ? detectedProduct : 'TARJETA DE CRÉDITO',
      problema_principal: 'Transacción comercial asociada a mercancía no recibida o defectuosa',
      solicitud_cliente: 'Gestión de contracargo o devolución por mercancía no recibida o defectuosa',
      evidencia_textual: extractCleanEvidence(rawOriginal)
    };
  }

  // 8.2 TARJETA / TODOS LOS PRODUCTOS – PAGOS / ABONOS:
  // Analiza PRODUCTO -> MOVIMIENTO -> NOVEDAD -> SOLICITUD con exclusiones estrictas.
  const isCardPrimary = esTarjetaCredito(
    rawText,
    record.submotivo_original || record.resumen_original || '',
    detectedProduct
  );
  const effectiveProduct = isCardPrimary ? 'TARJETA DE CRÉDITO' : detectedProduct;
  const payCtx = analyzePaymentContext(rawText, record.submotivo_original || '', effectiveProduct);

  // Sec. 11: Si pide reversar una "operación/transacción/movimiento" sin aclarar si fue pago o compra -> Revisión humana
  if (payCtx.esReversionOperacionAmbigua) {
    return {
      expediente,
      categoria_principal: 'REVISIÓN HUMANA',
      subcategoria: 'INFORMACIÓN INSUFICIENTE',
      resumen_requerimiento: generateConciseSummary(
        rawText,
        'REVISIÓN HUMANA',
        'INFORMACIÓN INSUFICIENTE',
        effectiveProduct,
        'Solicita reversar una operación sin aclarar si corresponde a un pago o a una compra.'
      ),
      intencion_cliente: 'Aclarar naturaleza de la operación a reversar (pago vs. compra)',
      confianza: 45,
      requiere_revision_humana: true,
      motivo_de_revision:
        'El cliente solicita reversar una operación pero no aporta información suficiente para determinar si corresponde a un pago realizado o a una compra comercial.',
      producto_detectado: effectiveProduct,
      problema_principal: 'Solicitud de reversión de operación ambigua sin definir si corresponde a pago o compra',
      solicitud_cliente: 'Confirmar si la operación a reversar es un pago a obligación o una compra comercial',
      evidencia_textual: rawText.trim()
    };
  }

  const hasObligationTarget =
    isCardPrimary ||
    effectiveProduct === 'CRÉDITO DE VIVIENDA' ||
    effectiveProduct === 'CRÉDITO DE CONSUMO' ||
    effectiveProduct === 'CRÉDITO DE VEHÍCULO' ||
    effectiveProduct === 'CRÉDITO DE LIBRE INVERSIÓN' ||
    effectiveProduct === 'CRÉDITO ROTATIVO' ||
    effectiveProduct === 'CRÉDITO / CARTERA' ||
    effectiveProduct === 'LEASING' ||
    effectiveProduct === 'LIBRANZA';

  const isTransferOnly =
    (lower.includes('transferencia') || lower.includes('transferi')) &&
    !hasObligationTarget;

  const hasPaymentWord =
    lower.includes('pago') ||
    lower.includes('pague') ||
    lower.includes('pagos') ||
    lower.includes('abono') ||
    lower.includes('abone') ||
    lower.includes('prepago') ||
    lower.includes('canon') ||
    lower.includes('canones');

  const hasCommerceOrNonPaymentExclusion =
    lower.includes('comercio') ||
    lower.includes('establecimiento') ||
    lower.includes('datafono') ||
    lower.includes('mercado pago') ||
    lower.includes('devolucion de compra') ||
    lower.includes('reversion de compra') ||
    lower.includes('reembolso') ||
    lower.includes('cashback') ||
    lower.includes('milla') ||
    lower.includes('latam') ||
    lower.includes('puntos') ||
    (lower.includes('compra') && !lower.includes('pague mi tarjeta') && !lower.includes('pago de mi tarjeta')) ||
    lower.includes('restaurante') ||
    lower.includes('aerolinea') ||
    payCtx.esConsultaInformativaPago ||
    payCtx.esDescuentoNominaNoRealizado;

  const hasReflectionOrDuplicateIssue =
    lower.includes('no se ve reflejado') ||
    lower.includes('no se ve reflejada') ||
    lower.includes('no veo reflejado') ||
    lower.includes('no se refleja') ||
    lower.includes('no se reflejo') ||
    lower.includes('no aplicado') ||
    lower.includes('no aplicada') ||
    lower.includes('no fue aplicado') ||
    lower.includes('no fue aplicada') ||
    lower.includes('no ha sido aplicado') ||
    lower.includes('no ha sido aplicada') ||
    lower.includes('no aparece aplicado') ||
    lower.includes('no aparece aplicada') ||
    lower.includes('no aparece acreditado') ||
    lower.includes('no aparece acreditada') ||
    lower.includes('no fue reconocido') ||
    lower.includes('no fue reconocida') ||
    lower.includes('no aparece el pago') ||
    lower.includes('pendiente de reflejar') ||
    lower.includes('rastrear') ||
    lower.includes('rastreo') ||
    lower.includes('donde quedo aplicado') ||
    lower.includes('validar donde quedo') ||
    lower.includes('verificar donde quedo') ||
    lower.includes('dos veces') ||
    lower.includes('duplicado') ||
    lower.includes('doble pago') ||
    lower.includes('doble cobro') ||
    lower.includes('pago incorrecto') ||
    lower.includes('abono mal aplicado') ||
    lower.includes('aplicado a otra tarjeta') ||
    lower.includes('aplicado incorrectamente') ||
    lower.includes('aplicaron incorrectamente') ||
    lower.includes('mal aplicado') ||
    lower.includes('aplicacion incorrecta') ||
    payCtx.esPagoParcial ||
    payCtx.esPagoReversadoInesperado;

  const isCardPaymentReversal =
    isCardPrimary &&
    hasPaymentWord &&
    !hasCommerceOrNonPaymentExclusion &&
    (lower.includes('revers') || lower.includes('devolucion') || lower.includes('devuelv') || lower.includes('devolv') || lower.includes('reintegro') || lower.includes('anular'));

  const isDebitoAutomaticoPago =
    lower.includes('debito automatico') ||
    lower.includes('debitaron automaticamente') ||
    lower.includes('debitado automaticamente') ||
    lower.includes('debita automaticamente') ||
    lower.includes('domiciliacion') ||
    lower.includes('domiciliar');

  const isPagoRecaudoConvenio =
    lower.includes('convenio') ||
    lower.includes('servicio publico') ||
    lower.includes('servicios publicos') ||
    lower.includes('recaudo') ||
    (lower.includes('factura') &&
      (lower.includes('energia') ||
        lower.includes('agua') ||
        lower.includes('gas') ||
        lower.includes('internet') ||
        lower.includes('celular') ||
        lower.includes('telefono') ||
        lower.includes('servicio')));

  const isPaymentIssue =
    (!hasCommerceOrNonPaymentExclusion && hasPaymentWord && hasReflectionOrDuplicateIssue) ||
    isCardPaymentReversal ||
    (!isTransferOnly && !hasCommerceOrNonPaymentExclusion && isPaymentUnappliedIssue(rawText)) ||
    isDebitoAutomaticoPago ||
    (!hasCommerceOrNonPaymentExclusion && hasPaymentWord && isPagoRecaudoConvenio) ||
    (!hasCommerceOrNonPaymentExclusion && lower.includes('pago no aplicado')) ||
    (!hasCommerceOrNonPaymentExclusion && lower.includes('pago duplicado')) ||
    lower.includes('debito duplicado del pago');

  if (isPaymentIssue) {
    const prodDesc = effectiveProduct !== 'NO ESPECIFICADO' ? ` de ${effectiveProduct.toLowerCase()}` : '';
    const channelSuffix = payCtx.canal !== 'No especificado' ? ` vía ${payCtx.canal.toLowerCase()}` : '';
    const subPago = isDebitoAutomaticoPago
      ? 'DÉBITOS AUTOMÁTICOS'
      : isPagoRecaudoConvenio
        ? 'PAGOS Y RECAUDOS'
        : 'APLICACIÓN DE PAGO';

    let problemaPago = `Pago${prodDesc} no aplicado o pendiente de reflejar${channelSuffix}`;
    if (isCardPaymentReversal && !payCtx.esPagoReversadoInesperado) {
      problemaPago = `Solicitud de reversión o ajuste de pago realizado${prodDesc}`;
    } else if (subPago === 'DÉBITOS AUTOMÁTICOS') {
      problemaPago = `Gestión o novedad en débito automático${prodDesc}`;
    } else if (subPago === 'PAGOS Y RECAUDOS') {
      problemaPago = `Inconveniente con pago de factura, convenio o servicio público${prodDesc}`;
    } else if (payCtx.esPagoReversadoInesperado) {
      problemaPago = `Pago${prodDesc} reversado inesperadamente tras haber sido registrado${channelSuffix}`;
    } else if (payCtx.esPagoParcial) {
      problemaPago = `Pago parcialmente aplicado${prodDesc} con diferencia pendiente de aplicar${channelSuffix}`;
    } else if (payCtx.esPagoMalAplicado) {
      problemaPago = `Pago${prodDesc} aplicado incorrectamente o acreditado a otro producto${channelSuffix}`;
    } else if (payCtx.esPagoDuplicado) {
      problemaPago = `Pago duplicado${prodDesc}${channelSuffix} pendiente de verificación y ajuste`;
    } else if (payCtx.canal === 'Descuento de nómina') {
      problemaPago = `Descuento de nómina manifestado por el cliente no acreditado${prodDesc}`;
    }

    const solicitudPago =
      isCardPaymentReversal && !payCtx.esPagoReversadoInesperado
        ? 'Revisión, reversión o ajuste del pago realizado a la tarjeta de crédito'
        : subPago === 'DÉBITOS AUTOMÁTICOS'
          ? 'Inscripción, cancelación o revisión del débito automático'
          : subPago === 'PAGOS Y RECAUDOS'
            ? 'Validación y aplicación del pago de convenio o factura realizada'
            : payCtx.esPagoParcial
              ? 'Validar el valor total pagado y aplicar la diferencia pendiente en el producto'
              : payCtx.esPagoReversadoInesperado
                ? 'Verificar el motivo de la reversión del pago y gestionar su aplicación en la obligación'
                : 'Verificar la recepción y aplicación del pago para actualizar el saldo del producto';

    // Build concise summary preserving separate dates/amounts (never summing multiple values)
    const detailBits: string[] = [];
    if (effectiveProduct !== 'NO ESPECIFICADO') detailBits.push(effectiveProduct.toLowerCase());
    if (payCtx.valores.length === 1) detailBits.push(payCtx.valores[0]);
    else if (payCtx.valores.length > 1) detailBits.push(`${payCtx.valores.slice(0, 2).join(' y ')}`);
    if (payCtx.fechas.length === 1) detailBits.push(payCtx.fechas[0]);
    else if (payCtx.fechas.length > 1) detailBits.push(`${payCtx.fechas.slice(0, 2).join(' y ')}`);
    if (payCtx.canal !== 'No especificado') detailBits.push(`por ${payCtx.canal.toLowerCase()}`);

    const summaryBase =
      detailBits.length > 0
        ? `Reporta ${payCtx.estadoPago.toLowerCase()} (${detailBits.join(', ')}); solicita verificación y aplicación.`
        : `Cliente reporta novedad en ${subPago.toLowerCase()}${prodDesc}.`;

    // Graduated confidence: ALTO (97) when product + payment + novelty are clear; MEDIO (78) when product is unspecified
    const confPago = effectiveProduct !== 'NO ESPECIFICADO' ? 97 : 78;

    return {
      expediente,
      categoria_principal: 'PAGOS / ABONOS',
      subcategoria: subPago,
      resumen_requerimiento: generateConciseSummary(rawText, 'PAGOS / ABONOS', subPago, effectiveProduct, summaryBase),
      intencion_cliente: solicitudPago,
      confianza: confPago,
      requiere_revision_humana: false,
      producto_detectado: effectiveProduct,
      problema_principal: problemaPago,
      solicitud_cliente: solicitudPago,
      evidencia_textual: payCtx.evidenciaPago
    };
  }

  // 8.3 TARJETA / CRÉDITO: Cobro de intereses de mora y corrientes
  const isInterestsIssue =
    lower.includes('interes de mora') ||
    lower.includes('intereses de mora') ||
    lower.includes('intereses moratorios') ||
    lower.includes('interes moratorio') ||
    lower.includes('interes corriente') ||
    lower.includes('intereses corrientes') ||
    lower.includes('cobro de intereses') ||
    lower.includes('intereses cobrados') ||
    lower.includes('interes cobrado') ||
    lower.includes('cobrando intereses') ||
    lower.includes('cobran intereses') ||
    lower.includes('liquidacion de intereses') ||
    lower.includes('tasa de interes incorrecta') ||
    (isCardPrimary && (lower.includes('intereses') || lower.includes('interes')));

  if (isInterestsIssue) {
    const prodDesc = effectiveProduct !== 'NO ESPECIFICADO' ? ` en ${effectiveProduct.toLowerCase()}` : '';
    return {
      expediente,
      categoria_principal: 'COMISIONES Y COBROS',
      subcategoria: 'INTERESES',
      resumen_requerimiento: generateConciseSummary(rawText, 'COMISIONES Y COBROS', 'INTERESES', effectiveProduct, `Cliente reclama cobro de intereses moratorios o corrientes${prodDesc}.`),
      intencion_cliente: 'Revisión y reliquidación de cobro de intereses',
      confianza: 96,
      requiere_revision_humana: false,
      producto_detectado: effectiveProduct,
      problema_principal: `Cobro o liquidación errónea de intereses${prodDesc}`,
      solicitud_cliente: 'Reliquidación y devolución de cobro indebido de intereses',
      evidencia_textual: extractCleanEvidence(rawOriginal)
    };
  }

  // 8.4 TARJETA: Cupo, avances y disponibilidad
  const isCupoOrAvances =
    lower.includes('aumento de cupo') ||
    lower.includes('aumentar el cupo') ||
    lower.includes('aumentar cupo') ||
    lower.includes('solicitud de cupo') ||
    lower.includes('incremento de cupo') ||
    lower.includes('ampliacion de cupo') ||
    lower.includes('ampliar el cupo') ||
    lower.includes('disminucion de cupo') ||
    lower.includes('disminuir el cupo') ||
    lower.includes('disminuir cupo') ||
    lower.includes('reducir el cupo') ||
    lower.includes('reducir cupo') ||
    lower.includes('redujeron el cupo') ||
    lower.includes('bajaron el cupo') ||
    lower.includes('disminuyeron el cupo') ||
    lower.includes('bajar cupo') ||
    lower.includes('sobrecupo') ||
    lower.includes('cupo no disponible') ||
    lower.includes('cupo disponible') ||
    lower.includes('cupo asignado') ||
    lower.includes('diferencia en cupo') ||
    lower.includes('cupo de la tarjeta') ||
    lower.includes('cupo de mi tarjeta') ||
    lower.includes('avance') ||
    lower.includes('avances') ||
    lower.includes('disponibilidad de cupo') ||
    (isCardPrimary &&
      (lower.includes('reducir el limite') ||
        lower.includes('bajar el limite') ||
        lower.includes('disminuir el limite') ||
        lower.includes('aumentar el limite') ||
        lower.includes('ampliar el limite') ||
        lower.includes('ajuste de limite') ||
        lower.includes('limite de mi tarjeta') ||
        lower.includes('limite de la tarjeta') ||
        lower.includes('limite de credito')));

  if (isCupoOrAvances) {
    return {
      expediente,
      categoria_principal: 'TARJETAS',
      subcategoria: 'CUPO Y AVANCES',
      resumen_requerimiento: generateConciseSummary(rawText, 'TARJETAS', 'CUPO Y AVANCES', 'TARJETA DE CRÉDITO', `Cliente solicita ajuste de cupo o gestión de avances en su tarjeta de crédito.`),
      intencion_cliente: 'Gestión de cupo, límite, disponibilidad o avances de tarjeta de crédito',
      confianza: 97,
      requiere_revision_humana: false,
      producto_detectado: 'TARJETA DE CRÉDITO',
      problema_principal: 'Límite de crédito, disponibilidad de cupo o avances en tarjeta',
      solicitud_cliente: 'Aumento, reducción, ajuste de cupo o habilitación para realizar avances',
      evidencia_textual: extractCleanEvidence(rawOriginal)
    };
  }

  // 8.4b TARJETA: Compra de cartera / Oferta de compra de cartera / Consolidación de deuda o cartera
  // Neutraliza "compra(s) de cartera" y "consolidación de deuda/cartera" como producto de tarjeta -> DIFERIDOS Y FINANCIACIÓN.
  const isCompraDeCarteraTC =
    /\b(?:oferta\s+de\s+)?compras?\s+de\s+cartera\b/i.test(lower) ||
    /\bconsolidacion\s+de\s+(?:deuda|cartera)\b/i.test(lower);

  if (isCompraDeCarteraTC) {
    return {
      expediente,
      categoria_principal: 'TARJETAS',
      subcategoria: 'DIFERIDOS Y FINANCIACIÓN',
      resumen_requerimiento: generateConciseSummary(
        rawText,
        'TARJETAS',
        'DIFERIDOS Y FINANCIACIÓN',
        'TARJETA DE CRÉDITO',
        'Cliente solicita información o gestión sobre compra de cartera o consolidación de deuda en tarjeta.'
      ),
      intencion_cliente: 'Gestión de compra de cartera o consolidación de deuda con tarjeta de crédito',
      confianza: 94,
      requiere_revision_humana: false,
      producto_detectado: 'TARJETA DE CRÉDITO',
      problema_principal: 'Compra de cartera o consolidación de deuda/cartera en tarjeta de crédito',
      solicitud_cliente: 'Gestión, aplicación o aclaración de oferta de compra de cartera en tarjeta',
      evidencia_textual: extractCleanEvidence(rawOriginal)
    };
  }

  // 8.5 TARJETA: Devolución de compras, reembolsos, cobros y transacciones comerciales con tarjeta
  const hasRefundWord =
    lower.includes('devolucion') ||
    lower.includes('devuelv') ||
    lower.includes('devolv') ||
    lower.includes('reembols') ||
    lower.includes('reintegro') ||
    lower.includes('reversion') ||
    lower.includes('reversar');
  const hasCommerceWord =
    lower.includes('compra') ||
    lower.includes('comercio') ||
    lower.includes('establecimiento') ||
    lower.includes('datafono') ||
    lower.includes('mercado pago') ||
    (isCardPrimary &&
      (lower.includes('restaurante') ||
        lower.includes('almacen') ||
        lower.includes('tienda') ||
        lower.includes('supermercado') ||
        lower.includes('hotel') ||
        lower.includes('aerolinea')));
  const hasDoubleChargeWord =
    lower.includes('cobro doble') ||
    lower.includes('doble cobro') ||
    lower.includes('cobraron doble') ||
    lower.includes('cobrado doble') ||
    lower.includes('cobro duplicado') ||
    lower.includes('cobrado dos veces') ||
    lower.includes('cobraron dos veces') ||
    lower.includes('cargo doble') ||
    lower.includes('cargo duplicado') ||
    lower.includes('cargaron doble') ||
    lower.includes('cargaron dos veces') ||
    lower.includes('cargado dos veces') ||
    lower.includes('duplicado') ||
    lower.includes('dos veces');

  const isPurchaseRefund =
    (hasRefundWord && hasCommerceWord) ||
    (hasCommerceWord && hasDoubleChargeWord) ||
    (isCardPrimary && hasDoubleChargeWord && !hasPaymentWord) ||
    (isCardPrimary && hasRefundWord && (lower.includes('cobro') || lower.includes('cargo') || lower.includes('transaccion'))) ||
    lower.includes('compra duplicada en comercio') ||
    lower.includes('doble cobro en datafono') ||
    lower.includes('transaccion declinada pero cobrada');

  if (isPurchaseRefund) {
    return {
      expediente,
      categoria_principal: 'TARJETAS',
      subcategoria: 'COMPRAS Y DEVOLUCIONES',
      resumen_requerimiento: generateConciseSummary(rawText, 'TARJETAS', 'COMPRAS Y DEVOLUCIONES', 'TARJETA DE CRÉDITO', `Cliente solicita devolución o revisión de compra o cobro en comercio con tarjeta.`),
      intencion_cliente: 'Acreditación de reintegro, devolución o revisión de cobro comercial en tarjeta',
      confianza: 96,
      requiere_revision_humana: false,
      producto_detectado: effectiveProduct !== 'NO ESPECIFICADO' ? effectiveProduct : 'TARJETA DE CRÉDITO',
      problema_principal: 'Devolución de compra o cobro comercial registrado en la tarjeta de crédito',
      solicitud_cliente: 'Acreditación del dinero o devolución del cobro realizado en la tarjeta',
      evidencia_textual: extractCleanEvidence(rawOriginal)
    };
  }

  // 8.6 TARJETA: Compras diferidas y financiación
  const isDeferredPurchase =
    lower.includes('compra diferida') ||
    lower.includes('compras diferidas') ||
    lower.includes('diferido a cuotas') ||
    lower.includes('diferir a cuotas') ||
    lower.includes('diferir compra') ||
    lower.includes('cambio de cuotas') ||
    lower.includes('rediferir') ||
    lower.includes('rediferido') ||
    lower.includes('plazo de cuotas') ||
    lower.includes('financiacion de compras') ||
    (isCardPrimary &&
      !lower.includes('cuota de manejo') &&
      (lower.includes('diferir') ||
        lower.includes('pasar a cuotas') ||
        /pasar\s+a\s+\d+\s+cuotas/.test(lower) ||
        /diferir\s+a\s+\d+\s+cuotas/.test(lower) ||
        /cambiar\s+(?:a\s+)?\d+\s+cuotas/.test(lower) ||
        lower.includes('una sola cuota') ||
        lower.includes('a 1 cuota') ||
        lower.includes('numero de cuotas') ||
        lower.includes('financiacion de mi compra')));

  if (isDeferredPurchase) {
    return {
      expediente,
      categoria_principal: 'TARJETAS',
      subcategoria: 'DIFERIDOS Y FINANCIACIÓN',
      resumen_requerimiento: generateConciseSummary(rawText, 'TARJETAS', 'DIFERIDOS Y FINANCIACIÓN', 'TARJETA DE CRÉDITO', `Cliente solicita rediferir o ajustar número de cuotas en compra diferida.`),
      intencion_cliente: 'Ajuste de cuotas o plazo de compra diferida',
      confianza: 96,
      requiere_revision_humana: false,
      producto_detectado: 'TARJETA DE CRÉDITO',
      problema_principal: 'Plazo o cuotas de compra diferida en tarjeta de crédito',
      solicitud_cliente: 'Modificación del número de cuotas o rediferido de compra',
      evidencia_textual: extractCleanEvidence(rawOriginal)
    };
  }

  // 8.7 INFORMACIÓN Y DOCUMENTOS: Extractos, detalle de transacciones, consolidación y fechas de corte
  const isCardChargeClarificationOverride =
    isCardPrimary &&
    (lower.includes('aclaracion del valor') ||
      lower.includes('valor total facturado') ||
      lower.includes('conceptos facturados') ||
      lower.includes('aclaracion de la deuda'));

  const isStatementIssue =
    lower.includes('diferencia en extracto') ||
    lower.includes('saldo en extracto') ||
    lower.includes('inconsistencia en el extracto') ||
    lower.includes('no me llega el extracto') ||
    lower.includes('fecha de corte') ||
    lower.includes('fecha limite de pago') ||
    lower.includes('extracto de mi tarjeta') ||
    lower.includes('copia de extracto') ||
    lower.includes('detalle de transacciones') ||
    lower.includes('detalle de mis transacciones') ||
    lower.includes('detalle de las transacciones') ||
    lower.includes('consolidacion de transacciones') ||
    lower.includes('consolidacion y detalle') ||
    lower.includes('consolidacion de movimientos') ||
    lower.includes('relacion de transacciones') ||
    lower.includes('relacion de movimientos') ||
    (lower.includes('detalle de movimientos') && !isCardChargeClarificationOverride);

  if (isStatementIssue) {
    const prodDesc = effectiveProduct !== 'NO ESPECIFICADO' ? ` de ${effectiveProduct.toLowerCase()}` : '';
    return {
      expediente,
      categoria_principal: 'INFORMACIÓN Y DOCUMENTOS',
      subcategoria: 'EXTRACTOS Y DOCUMENTOS',
      resumen_requerimiento: generateConciseSummary(rawText, 'INFORMACIÓN Y DOCUMENTOS', 'EXTRACTOS Y DOCUMENTOS', effectiveProduct, `Cliente solicita extracto, consolidación o detalle de movimientos${prodDesc}.`),
      intencion_cliente: 'Consulta o entrega de extractos, detalle de movimientos o fechas de facturación',
      confianza: 96,
      requiere_revision_humana: false,
      producto_detectado: effectiveProduct,
      problema_principal: `Solicitud de extracto, consolidación o detalle de transacciones${prodDesc}`,
      solicitud_cliente: 'Entrega de extractos, detalle de movimientos o aclaración de fechas',
      evidencia_textual: extractCleanEvidence(rawOriginal)
    };
  }

  // 8.8 PRODUCTOS: CANCELACIÓN VOLUNTARIA O PENDIENTE
  const cancelFallbackRes = detectCancelacionProductoOTarjeta(
    rawText,
    record.submotivo_original || record.resumen_original || '',
    detectedProduct
  );
  if (cancelFallbackRes.matches) {
    return {
      expediente,
      categoria_principal: 'PRODUCTOS',
      subcategoria: 'CANCELACIÓN DE PRODUCTOS',
      resumen_requerimiento: cancelFallbackRes.resumen,
      intencion_cliente: cancelFallbackRes.intencion,
      confianza: 96,
      requiere_revision_humana: false,
      producto_detectado: cancelFallbackRes.producto_detectado,
      problema_principal: cancelFallbackRes.problema,
      solicitud_cliente: cancelFallbackRes.solicitud,
      evidencia_textual: cancelFallbackRes.evidencia
    };
  }

  // 8.9 PRODUCTOS: ACTIVACIÓN DE PRODUCTOS
  if (lower.includes('activar') || lower.includes('activacion') || lower.includes('habilitar uso') || lower.includes('habilitar tarjeta')) {
    const prodDesc = detectedProduct !== 'NO ESPECIFICADO' ? ` de ${detectedProduct.toLowerCase()}` : '';
    return {
      expediente,
      categoria_principal: 'PRODUCTOS',
      subcategoria: 'ACTIVACIÓN DE PRODUCTOS',
      resumen_requerimiento: generateConciseSummary(rawText, 'PRODUCTOS', 'ACTIVACIÓN DE PRODUCTOS', detectedProduct, `Cliente solicita activación${prodDesc} para su uso.`),
      intencion_cliente: 'Solicitud de activación o habilitación operativa del producto',
      confianza: 95,
      requiere_revision_humana: false,
      producto_detectado: detectedProduct,
      problema_principal: `Activación de producto${prodDesc}`,
      solicitud_cliente: 'Habilitación operativa para uso del producto',
      evidencia_textual: extractCleanEvidence(rawOriginal)
    };
  }

  // 8.10 TARJETAS: Plástico, entrega, reposición, renovación, no migrada/expedida y bloqueo/desbloqueo
  if (
    lower.includes('entrega de tarjeta') ||
    lower.includes('envio de tarjeta') ||
    lower.includes('no me ha llegado la tarjeta') ||
    lower.includes('no me ha llegado mi tarjeta') ||
    lower.includes('no he recibido mi tarjeta') ||
    lower.includes('no he recibido la tarjeta') ||
    lower.includes('no me entregaron la tarjeta') ||
    lower.includes('no me han entregado la tarjeta') ||
    lower.includes('tarjeta deteriorada') ||
    lower.includes('reposicion de tarjeta') ||
    lower.includes('reposicion del plastico') ||
    lower.includes('renovacion de tarjeta') ||
    lower.includes('renovacion del plastico') ||
    lower.includes('reexpedicion de plastico') ||
    lower.includes('reemplazo de tarjeta') ||
    lower.includes('bloqueo de tarjeta') ||
    lower.includes('bloqueo de plastico') ||
    lower.includes('bloqueo preventivo') ||
    lower.includes('bloqueo temporal') ||
    lower.includes('bloquear mi tarjeta') ||
    lower.includes('bloquear la tarjeta') ||
    lower.includes('desbloquear mi tarjeta') ||
    lower.includes('desbloquear la tarjeta') ||
    lower.includes('desbloqueo de tarjeta') ||
    lower.includes('tarjeta bloqueada') ||
    lower.includes('plastico') ||
    (isNonFraudContext &&
      (lower.includes('desbloqueo') ||
        lower.includes('desbloquear') ||
        lower.includes('levantar el bloqueo') ||
        lower.includes('quitar el bloqueo')) &&
      !/\bapp\b/i.test(lower) &&
      !lower.includes('portal') &&
      !lower.includes('banca virtual') &&
      !lower.includes('clave') &&
      !lower.includes('token')) ||
    (isCardPrimary &&
      (lower.includes('no fue migrada') ||
        lower.includes('no migrada') ||
        lower.includes('no ha sido migrada') ||
        lower.includes('no me migraron') ||
        lower.includes('no fue expedida') ||
        lower.includes('no expedida') ||
        lower.includes('no ha sido expedida') ||
        lower.includes('sin expedir') ||
        lower.includes('sigo sin recibirla') ||
        lower.includes('no la he recibido') ||
        lower.includes('sin recibir mi tarjeta') ||
        lower.includes('no ha llegado la tarjeta') ||
        lower.includes('no ha llegado mi tarjeta') ||
        lower.includes('quedo inhabilitada') ||
        lower.includes('tarjeta inhabilitada') ||
        lower.includes('inhabilitada') ||
        lower.includes('desbloqueo') ||
        lower.includes('desbloquear') ||
        lower.includes('bloqueada') ||
        lower.includes('rechazada al intentar pagar')))
  ) {
    return {
      expediente,
      categoria_principal: 'TARJETAS',
      subcategoria: 'PLÁSTICO Y BLOQUEO',
      resumen_requerimiento: generateConciseSummary(rawText, 'TARJETAS', 'PLÁSTICO Y BLOQUEO', effectiveProduct, `Cliente solicita gestión física, entrega, expedición, bloqueo o reposición de tarjeta.`),
      intencion_cliente: 'Gestión física de plástico, entrega, expedición, renovación, bloqueo o reposición',
      confianza: 95,
      requiere_revision_humana: false,
      producto_detectado: effectiveProduct !== 'NO ESPECIFICADO' ? effectiveProduct : 'TARJETA DE CRÉDITO',
      problema_principal: 'Novedad con plástico de tarjeta (entrega, expedición, deterioro o bloqueo)',
      solicitud_cliente: 'Envío, expedición, reposición, bloqueo o desbloqueo del plástico de tarjeta',
      evidencia_textual: extractCoreEvidence(rawOriginal, rawText)
    };
  }

  // 8.11 TARJETAS: Millas, Socio LATAM, Millas LATAM y programas de lealtad
  if (
    lower.includes('milla') ||
    lower.includes('latam') ||
    lower.includes('socio latam') ||
    lower.includes('millas latam') ||
    lower.includes('latampass') ||
    lower.includes('tuplus') ||
    lower.includes('tu plus') ||
    lower.includes('puntos') ||
    lower.includes('canje') ||
    lower.includes('lealtad') ||
    lower.includes('lifemiles') ||
    lower.includes('cashback')
  ) {
    return {
      expediente,
      categoria_principal: 'TARJETAS',
      subcategoria: 'MILLAS Y PROGRAMAS DE LEALTAD',
      resumen_requerimiento: generateConciseSummary(rawText, 'TARJETAS', 'MILLAS Y PROGRAMAS DE LEALTAD', effectiveProduct, `Cliente reclama acumulación o canje de millas LATAM y puntos de tarjeta.`),
      intencion_cliente: 'Gestión o reclamo sobre millas LATAM, puntos o programa de lealtad',
      confianza: 96,
      requiere_revision_humana: false,
      producto_detectado: effectiveProduct !== 'NO ESPECIFICADO' ? effectiveProduct : 'TARJETA DE CRÉDITO',
      problema_principal: 'Acumulación, vinculación o redención de millas LATAM y puntos del programa de lealtad',
      solicitud_cliente: 'Acreditación o gestión de millas LATAM, socio LATAM o puntos del programa',
      evidencia_textual: extractCleanEvidence(rawOriginal)
    };
  }

  // 8.11b TARJETAS: Aclaración de compras, cobros, cargos o deuda en Tarjeta de Crédito sin fraude
  const isCardClarificationNoFraud =
    isCardPrimary &&
    !lower.includes('actualiz') &&
    !lower.includes('paz y salvo') &&
    !lower.includes('certificad') &&
    !lower.includes('copia de contrato') &&
    !lower.includes('copia del contrato') &&
    !lower.includes('app') &&
    !lower.includes('banca virtual') &&
    !lower.includes('token') &&
    !lower.includes('clave') &&
    (lower.includes('aclaracion') ||
      lower.includes('aclarar') ||
      lower.includes('no entiendo') ||
      lower.includes('no conozco la procedencia') ||
      lower.includes('tengo dudas') ||
      lower.includes('dudas con la deuda') ||
      lower.includes('explicacion')) &&
    (lower.includes('compra') ||
      lower.includes('compras') ||
      lower.includes('cobro') ||
      lower.includes('cobros') ||
      lower.includes('cargo') ||
      lower.includes('cargos') ||
      lower.includes('ajuste') ||
      lower.includes('deuda') ||
      lower.includes('facturad') ||
      lower.includes('saldo') ||
      lower.includes('movimiento') ||
      lower.includes('transaccion'));

  if (isCardClarificationNoFraud) {
    return {
      expediente,
      categoria_principal: 'TARJETAS',
      subcategoria: 'COMPRAS Y DEVOLUCIONES',
      resumen_requerimiento: generateConciseSummary(rawText, 'TARJETAS', 'COMPRAS Y DEVOLUCIONES', 'TARJETA DE CRÉDITO', `Cliente solicita aclaración sobre compras, cobros o deuda facturada en su tarjeta de crédito.`),
      intencion_cliente: 'Aclaración de cargos, compras o deuda facturada en tarjeta de crédito',
      confianza: 92,
      requiere_revision_humana: false,
      producto_detectado: 'TARJETA DE CRÉDITO',
      problema_principal: 'Solicitud de aclaración de cobros, ajustes o deuda en tarjeta de crédito',
      solicitud_cliente: 'Aclaración detallada de los conceptos, compras o cargos facturados en la tarjeta',
      evidencia_textual: extractCleanEvidence(rawOriginal)
    };
  }

  // 8.12 ACTUALIZACIÓN DE DATOS
  if ((lower.includes('actualiz') || lower.includes('cambio de')) && (lower.includes('dato') || lower.includes('telefono') || lower.includes('direccion') || lower.includes('correo') || lower.includes('celular'))) {
    return {
      expediente,
      categoria_principal: 'ACTUALIZACIÓN DE DATOS',
      subcategoria: 'DATOS DE CONTACTO',
      resumen_requerimiento: generateConciseSummary(rawText, 'ACTUALIZACIÓN DE DATOS', 'DATOS DE CONTACTO', detectedProduct, `Cliente solicita actualización de datos personales o de contacto.`),
      intencion_cliente: 'Solicitud de actualización de datos personales o de contacto',
      confianza: 96,
      requiere_revision_humana: false,
      producto_detectado: detectedProduct,
      problema_principal: 'Actualización de información de contacto',
      solicitud_cliente: 'Registro de nuevos datos de contacto en sistemas del banco',
      evidencia_textual: extractCleanEvidence(rawOriginal)
    };
  }

  // 8.13 INFORMACIÓN Y DOCUMENTOS: Paz y salvo, certificaciones, copias de contrato y consultas documentales explícitas
  // (Un derecho de petición cuyo fondo es transferencia, pago, canal o cobro debe clasificarse por su problema principal, no solo por decir "derecho de petición")
  if (
    lower.includes('paz y salvo') ||
    lower.includes('certificacion') ||
    lower.includes('certificado') ||
    lower.includes('constancia bancaria') ||
    lower.includes('referencia bancaria') ||
    lower.includes('copia de contrato') ||
    lower.includes('copia de mi contrato') ||
    lower.includes('copia del contrato') ||
    lower.includes('copia de escritura') ||
    lower.includes('copia de la escritura') ||
    lower.includes('copia pagare') ||
    lower.includes('copia de pagare') ||
    lower.includes('copia del pagare') ||
    lower.includes('extracto') ||
    lower.includes('solicito informacion sobre mi credito') ||
    lower.includes('solicito informacion de mi credito') ||
    lower.includes('informacion sobre como funciona') ||
    payCtx.esConsultaInformativaPago
  ) {
    const isDocOrContract =
      lower.includes('contrato') ||
      lower.includes('extracto') ||
      lower.includes('pagare') ||
      lower.includes('escritura');
    const sub = isDocOrContract ? 'EXTRACTOS Y DOCUMENTOS' : 'CERTIFICADOS Y PAZ Y SALVO';
    const intencion = payCtx.esConsultaInformativaPago
      ? 'Consulta informativa sobre canales, fechas límite o pago mínimo'
      : isDocOrContract
        ? 'Solicitud de copia de contrato o documento contractual'
        : 'Solicitud de emisión o envío de documentos bancarios o certificaciones';
    return {
      expediente,
      categoria_principal: 'INFORMACIÓN Y DOCUMENTOS',
      subcategoria: sub,
      resumen_requerimiento: generateConciseSummary(
        rawText,
        'INFORMACIÓN Y DOCUMENTOS',
        sub,
        detectedProduct,
        payCtx.esConsultaInformativaPago
          ? 'Cliente solicita información sobre canales de pago, fecha límite o valor del pago mínimo.'
          : `Cliente solicita expedición de ${sub.toLowerCase()} o información documental.`
      ),
      intencion_cliente: intencion,
      confianza: 96,
      requiere_revision_humana: false,
      producto_detectado: detectedProduct,
      problema_principal: payCtx.esConsultaInformativaPago
        ? 'Consulta informativa sobre canales de pago, fecha límite o valor del pago mínimo'
        : isDocOrContract
          ? 'Solicitud de copia de contrato o documento'
          : 'Expedición de certificado bancario o paz y salvo',
      solicitud_cliente: payCtx.esConsultaInformativaPago
        ? 'Orientación informativa sobre canales de pago y condiciones de facturación'
        : isDocOrContract
          ? 'Envío de copia del contrato o soporte documental'
          : 'Envío del certificado o documento solicitado',
      evidencia_textual: extractCleanEvidence(rawOriginal)
    };
  }

  // 8.14 CRÉDITOS / CARTERA: Acuerdos de pago y reestructuración de créditos (excluye tarjetas de crédito y pedidos independientes del producto)
  const lowerSanitizedFor814 = sanitizeNonCarteraMentions(lower);
  const hasPriority9SpecificOverride =
    /\bestractos?\b/i.test(lower) ||
    /\b(?:documento\s+que\s+diga\s+que\s+esta\s+al\s+dia|seguimiento\s+urgente|no\s+tiene\s+respuesta|no\s+me\s+vuelva\s+a\s+llegar\s+informacion|correo\s+de\s+otro\s+titular|no\s+realizo\s+(?:una\s+|la\s+)?(?:transaccion|trx))\b/i.test(
      lower
    );

  if (
    !isCardPrimary &&
    !isMultiProductAgnostic &&
    !hasPriority9SpecificOverride &&
    (lower.includes('acuerdo de pago') ||
      lower.includes('refinanc') ||
      lower.includes('alivio financiero') ||
      lower.includes('reestructuracion') ||
      textWithoutTarjetaCredito.includes('credito') ||
      /\bcartera\b/i.test(lowerSanitizedFor814) ||
      /\bprestamos?\b/i.test(lowerSanitizedFor814) ||
      lower.includes('libranza') ||
      lower.includes('hipotecario'))
  ) {
    const isRefinance = lower.includes('refinanc') || lower.includes('acuerdo') || lower.includes('alivio') || lower.includes('reestructur');
    const sub = isRefinance ? 'REFINANCIACIÓN Y ACUERDOS' : 'ESTADO DE OBLIGACIÓN / SALDOS';
    return {
      expediente,
      categoria_principal: 'CRÉDITOS / CARTERA',
      subcategoria: sub,
      resumen_requerimiento: generateConciseSummary(rawText, 'CRÉDITOS / CARTERA', sub, detectedProduct, `Cliente solicita acuerdo de pago o revisión de crédito.`),
      intencion_cliente: 'Consulta o gestión de obligación crediticia o acuerdo de pago',
      confianza: 95,
      requiere_revision_humana: false,
      producto_detectado: detectedProduct,
      problema_principal: 'Estado de crédito o solicitud de acuerdo de pago',
      solicitud_cliente: 'Acuerdo de pago o revisión de condiciones crediticias',
      evidencia_textual: extractCleanEvidence(rawOriginal)
    };
  }

  // 8.15 CANALES DIGITALES: Falla o acceso (Rule 3a/3d: whole-word "app" and digital-credential-specific "usuario", never matching "El usuario manifiesta...")
  const hasDigitalUserCredentialIssue =
    /\b(?:usuario\s+(?:bloquead[oa]|inactiv[oa]|invalid[oa]|de\s+acceso|banca|portal|app|en\s+la\s+app)|mi\s+usuario\s+(?:no|esta\s+bloqueado)|desbloquear\s+(?:el\s+|mi\s+)?usuario|recuperar\s+(?:el\s+|mi\s+)?usuario|restablecer\s+(?:el\s+|mi\s+)?usuario|usuario\s+y\s+(?:clave|contrasena)|(?:clave|contrasena)\s+y\s+usuario|bloqueo\s+de\s+usuario)\b/i.test(lower);

  if (
    /\bapp\b/i.test(lower) ||
    lower.includes('aplicacion movil') ||
    lower.includes('banca movil') ||
    lower.includes('portal') ||
    lower.includes('banca virtual') ||
    lower.includes('sucursal virtual') ||
    lower.includes('plataforma digital') ||
    lower.includes('pagina web') ||
    /\btoken\b/i.test(lower) ||
    /\botp\b/i.test(lower) ||
    /\bclave\b/i.test(lower) ||
    hasDigitalUserCredentialIssue ||
    lower.includes('no me deja entrar') ||
    lower.includes('no me deja ingresar') ||
    lower.includes('no puedo entrar') ||
    lower.includes('no puedo ingresar')
  ) {
    const isTechGlitch =
      lower.includes('falla') ||
      lower.includes('pantalla') ||
      lower.includes('caida') ||
      lower.includes('error') ||
      lower.includes('no carga') ||
      lower.includes('se traba') ||
      lower.includes('se congela');
    const sub = isTechGlitch ? 'FALLAS TECNOLÓGICAS' : 'BANCA MÓVIL Y VIRTUAL';
    return {
      expediente,
      categoria_principal: 'CANALES DIGITALES',
      subcategoria: sub,
      resumen_requerimiento: generateConciseSummary(rawText, 'CANALES DIGITALES', sub, detectedProduct, `Cliente reporta falla técnica o bloqueo de acceso a canal digital.`),
      intencion_cliente: 'Dificultad de acceso, bloqueo o falla operativa en canal digital',
      confianza: 95,
      requiere_revision_humana: false,
      producto_detectado: detectedProduct !== 'NO ESPECIFICADO' ? detectedProduct : 'CANALES DIGITALES',
      problema_principal: 'Acceso o falla en canal digital bancario',
      solicitud_cliente: 'Desbloqueo de credenciales o solución a falla técnica',
      evidencia_textual: extractCoreEvidence(rawOriginal, rawText)
    };
  }

  // 8.16 TRANSFERENCIAS
  if (lower.includes('transfer') || lower.includes('ach') || lower.includes('bre-b') || lower.includes('giro')) {
    return {
      expediente,
      categoria_principal: 'TRANSFERENCIAS',
      subcategoria: 'TRANSFERENCIAS',
      resumen_requerimiento: generateConciseSummary(rawText, 'TRANSFERENCIAS', 'TRANSFERENCIAS', detectedProduct, `Cliente reporta inconveniente con transferencia de dinero.`),
      intencion_cliente: 'Problema o retraso con transferencia de dinero',
      confianza: 96,
      requiere_revision_humana: false,
      producto_detectado: detectedProduct,
      problema_principal: 'Transferencia no acreditada o con retraso',
      solicitud_cliente: 'Acreditación o confirmación de transferencia',
      evidencia_textual: extractCleanEvidence(rawOriginal)
    };
  }

  // 8.17 PAGOS / ABONOS GENERALES (excluyendo consultas informativas, comercios/reembolsos y nómina no descontada)
  if (
    !hasCommerceOrNonPaymentExclusion &&
    (lower.includes('pago') || lower.includes('pague') || lower.includes('pagad') || lower.includes('abono') || lower.includes('abone') || lower.includes('consignacion') || lower.includes('recaudo'))
  ) {
    const subGeneral =
      lower.includes('debito automatico') || lower.includes('domiciliacion')
        ? 'DÉBITOS AUTOMÁTICOS'
        : lower.includes('convenio') || lower.includes('recaudo') || lower.includes('servicio publico') || lower.includes('servicios publicos')
          ? 'PAGOS Y RECAUDOS'
          : 'APLICACIÓN DE PAGO';
    return {
      expediente,
      categoria_principal: 'PAGOS / ABONOS',
      subcategoria: subGeneral,
      resumen_requerimiento: generateConciseSummary(rawText, 'PAGOS / ABONOS', subGeneral, effectiveProduct, `Cliente solicita gestión de ${subGeneral.toLowerCase()}.`),
      intencion_cliente: 'Aplicación o validación de pago o abono realizado',
      confianza: effectiveProduct !== 'NO ESPECIFICADO' ? 92 : 78,
      requiere_revision_humana: false,
      producto_detectado: effectiveProduct,
      problema_principal: 'Aplicación o gestión de pago o abono a producto',
      solicitud_cliente: 'Verificar la recepción y aplicación del pago en el saldo del producto',
      evidencia_textual: payCtx.evidenciaPago
    };
  }

  // 8.18 COMISIONES, INTERESES Y TARIFAS
  if (lower.includes('intereses') || lower.includes('interes ') || lower.includes('rendimiento')) {
    return {
      expediente,
      categoria_principal: 'COMISIONES Y COBROS',
      subcategoria: 'INTERESES',
      resumen_requerimiento: generateConciseSummary(rawText, 'COMISIONES Y COBROS', 'INTERESES', detectedProduct, `Cliente expresa inconformidad con los intereses o rendimientos liquidados.`),
      intencion_cliente: 'Revisión y aclaración de intereses o rendimientos liquidados',
      confianza: 90,
      requiere_revision_humana: false,
      producto_detectado: detectedProduct,
      problema_principal: 'Inconformidad con la liquidación de intereses o rendimientos',
      solicitud_cliente: 'Revisión y aclaración de los intereses liquidados en el producto',
      evidencia_textual: extractCoreEvidence(rawOriginal, rawText)
    };
  }
  if (lower.includes('cobro') || lower.includes('comision') || lower.includes('tarifa') || lower.includes('cargo a cuenta') || lower.includes('cargo')) {
    return {
      expediente,
      categoria_principal: 'COMISIONES Y COBROS',
      subcategoria: 'COMISIONES Y TARIFAS',
      resumen_requerimiento: generateConciseSummary(rawText, 'COMISIONES Y COBROS', 'COMISIONES Y TARIFAS', detectedProduct, `Cliente expresa inconformidad con comisiones o cargos aplicados.`),
      intencion_cliente: 'Aclaración o reclamo sobre cargos o comisiones operativas',
      confianza: 90,
      requiere_revision_humana: false,
      producto_detectado: detectedProduct,
      problema_principal: 'Cobro de comisiones o tarifas bancarias',
      solicitud_cliente: 'Aclaración y devolución de cobro aplicado',
      evidencia_textual: extractCoreEvidence(rawOriginal, rawText)
    };
  }

  // 8.19 SERVICIO / ATENCIÓN (incluye inconformidad con respuesta anterior / expediente SAC / radicado anterior / queja contra asesor)
  const isServiceDelay =
    priorRespCtx.isDelayOnly ||
    lower.includes('demora') ||
    lower.includes('sin respuesta') ||
    lower.includes('no me responden') ||
    lower.includes('no responden') ||
    lower.includes('esperando respuesta') ||
    lower.includes('sigo esperando respuesta') ||
    lower.includes('nadie me contesta') ||
    lower.includes('no me contestan') ||
    lower.includes('no me han contestado') ||
    lower.includes('sin contestacion') ||
    lower.includes('no dan respuesta') ||
    lower.includes('no han respondido') ||
    lower.includes('no he recibido respuesta') ||
    lower.includes('no me han dado respuesta') ||
    lower.includes('sin darme respuesta') ||
    lower.includes('tiempo de respuesta') ||
    lower.includes('plazo vencido') ||
    lower.includes('vencido el plazo') ||
    lower.includes('dias esperando');

  const isServiceAttentionOrPriorResponse =
    priorRespCtx.isPriorResponseOrAdvisorDissatisfaction ||
    lower.includes('atencion') ||
    lower.includes('servicio') ||
    lower.includes('asesor') ||
    lower.includes('funcionario') ||
    lower.includes('sucursal') ||
    lower.includes('oficina') ||
    lower.includes('mal trato') ||
    lower.includes('mal servicio') ||
    lower.includes('mala atencion') ||
    lower.includes('pesima atencion') ||
    lower.includes('pesimo servicio') ||
    lower.includes('groser') ||
    lower.includes('mala orientacion') ||
    lower.includes('felicit') ||
    lower.includes('agradec') ||
    lower.includes('no estoy conforme con la respuesta') ||
    lower.includes('no estoy conforme con la solucion') ||
    lower.includes('inconformidad con la respuesta') ||
    lower.includes('desacuerdo con la respuesta');

  if (isServiceDelay || isServiceAttentionOrPriorResponse) {
    const isTime = isServiceDelay || lower.includes('tiempo') || lower.includes('plazo');
    const sub = isTime ? 'TIEMPOS DE RESPUESTA' : 'ATENCIÓN ASESOR Y SUCURSAL';
    return {
      expediente,
      categoria_principal: 'SERVICIO / ATENCIÓN',
      subcategoria: sub,
      resumen_requerimiento: generateConciseSummary(rawText, 'SERVICIO / ATENCIÓN', sub, detectedProduct, isTime ? `Cliente reporta demora o falta de respuesta a solicitud previa.` : `Cliente reporta inconformidad con atención o respuesta brindada.`),
      intencion_cliente: isTime ? 'Obtención de respuesta oportuna frente a solicitud en demora' : 'Gestión sobre calidad de atención o inconformidad con respuesta previa',
      confianza: 92,
      requiere_revision_humana: false,
      producto_detectado: detectedProduct,
      problema_principal: isTime ? 'Demora o falta de respuesta a solicitud previa' : 'Calidad de atención en canal/oficina o inconformidad con respuesta anterior',
      solicitud_cliente: isTime ? 'Respuesta oportuna y seguimiento a solicitud pendiente' : 'Revisión de la atención o solución entregada al cliente',
      evidencia_textual: extractCoreEvidence(rawOriginal, rawText)
    };
  }

  // =========================================================================
  // PRIORIDAD 9 (REGLAS NUEVAS ANTES DE OTRAS)
  // Texto normalizado sin tildes y tolerando errores de escritura (estractos,
  // solcita, soilcita, trx, tc). Las menciones de Itaú o migración son contexto:
  // clasifica por la afectación real.
  // =========================================================================
  const p9 = normalizeForPriority9(rawText);
  const p9Product = detectedProduct;
  const p9CardProduct = p9Product !== 'NO ESPECIFICADO' ? p9Product : 'TARJETA DE CRÉDITO';

  // 9.1 "no haber tenido nunca <producto>" -> FRAUDES > SUPLANTACIÓN O ROBO, confianza 85
  if (
    !isNonFraudContext &&
    /\b(?:no\s+(?:haber|ha|he)\s+tenido\s+nunca|nunca\s+(?:haber|ha|he)\s+tenido|nunca\s+(?:tuvo|tuve)\s+(?:ese|esa|este|esta|el|la|un|una)?\s*(?:producto|tarjeta|tc|credito|cuenta|cdt|prestamo|obligacion|leasing|libranza))\b/i.test(
      p9
    )
  ) {
    return {
      expediente,
      categoria_principal: 'FRAUDES',
      subcategoria: 'SUPLANTACIÓN O ROBO',
      resumen_requerimiento: generateConciseSummary(rawText, 'FRAUDES', 'SUPLANTACIÓN O ROBO', p9Product, 'Cliente afirma no haber tenido nunca el producto reportado.'),
      intencion_cliente: 'Denuncia de producto no solicitado ni contratado (posible suplantación)',
      confianza: 85,
      requiere_revision_humana: false,
      producto_detectado: p9Product,
      problema_principal: 'Posible suplantación por producto que el cliente nunca tuvo',
      solicitud_cliente: 'Investigación por suplantación y cancelación del producto desconocido',
      evidencia_textual: extractCoreEvidence(rawOriginal, rawText)
    };
  }

  // 9.2 "transacciones asociados a [MERCANCÍA NO RECIBIDA O DEFECTUOSA]" -> TARJETAS > COMPRAS Y DEVOLUCIONES, confianza 85
  if (
    /\b(?:transacciones?\s+asociad[oa]s?\s+a\s*\[?\s*mercancia\s+no\s+recibida(?:\s+o\s+defectuosa)?\s*\]?|mercancia\s+no\s+recibida|mercancia\s+defectuosa)\b/i.test(
      p9
    )
  ) {
    return {
      expediente,
      categoria_principal: 'TARJETAS',
      subcategoria: 'COMPRAS Y DEVOLUCIONES',
      resumen_requerimiento: generateConciseSummary(rawText, 'TARJETAS', 'COMPRAS Y DEVOLUCIONES', p9CardProduct, 'Cliente reporta transacción asociada a mercancía no recibida o defectuosa.'),
      intencion_cliente: 'Disputa comercial por mercancía no recibida o defectuosa',
      confianza: 85,
      requiere_revision_humana: false,
      producto_detectado: p9CardProduct,
      problema_principal: 'Transacción comercial por mercancía no recibida o defectuosa',
      solicitud_cliente: 'Contracargo o devolución de compra por incumplimiento del comercio',
      evidencia_textual: extractCoreEvidence(rawOriginal, rawText)
    };
  }

  // 9.3 "no realizó una transacción", "no reconoce", "desconoce" -> FRAUDES > OPERACIÓN NO RECONOCIDA, confianza 85
  if (
    !isNonFraudContext &&
    (/\bno\s+realizo\s+(?:una\s+|la\s+|esta\s+|esa\s+)?(?:transaccion|operacion|compra|retiro|transferencia|movimiento)\b/i.test(p9) ||
      /\b(?:no\s+reconoce|no\s+reconozco|desconoce|desconozco)\b/i.test(p9))
  ) {
    return {
      expediente,
      categoria_principal: 'FRAUDES',
      subcategoria: 'OPERACIÓN NO RECONOCIDA',
      resumen_requerimiento: generateConciseSummary(rawText, 'FRAUDES', 'OPERACIÓN NO RECONOCIDA', p9Product, 'Cliente manifiesta que no realizó o desconoce una transacción.'),
      intencion_cliente: 'Reclamación por transacción no realizada o desconocida',
      confianza: 85,
      requiere_revision_humana: false,
      producto_detectado: p9Product,
      problema_principal: 'Transacción u operación no reconocida por el titular',
      solicitud_cliente: 'Investigación y reversión de transacción no reconocida',
      evidencia_textual: extractCoreEvidence(rawOriginal, rawText)
    };
  }

  // 9.4 Listados "- Transacciones: Descripción: ... Valor ... Código" -> FRAUDES > OPERACIÓN NO RECONOCIDA, confianza 70
  if (
    !isNonFraudContext &&
    /(?:^|[\s\-•])transacciones?\s*:\s*[^]*?descripcion\s*:[^]*?\bvalor\b[^]*?\bcodigo\b/i.test(p9)
  ) {
    return {
      expediente,
      categoria_principal: 'FRAUDES',
      subcategoria: 'OPERACIÓN NO RECONOCIDA',
      resumen_requerimiento: generateConciseSummary(rawText, 'FRAUDES', 'OPERACIÓN NO RECONOCIDA', p9CardProduct, 'Listado estructurado de transacciones reportadas por el cliente para investigación.'),
      intencion_cliente: 'Reporte estructurado de transacciones presuntamente no reconocidas',
      confianza: 70,
      requiere_revision_humana: false,
      producto_detectado: p9CardProduct,
      problema_principal: 'Listado de transacciones reportadas con valor y código de autorización',
      solicitud_cliente: 'Validación e investigación de las transacciones relacionadas',
      evidencia_textual: extractCoreEvidence(rawOriginal, rawText)
    };
  }

  // 9.5 "está intentando realizar la transacción ... error", compra rechazada -> TARJETAS > PLÁSTICO Y BLOQUEO, confianza 80
  if (
    (/\b(?:esta\s+intentando|intentando|intenta|intento)\s+realizar\s+(?:la\s+|una\s+)?(?:transaccion|compra|operacion)\b[^]*?\b(?:error|rechaz\w*|declin\w*|fall\w*|no\s+pasa|no\s+permite)\b/i.test(p9) ||
      /\bcompra\s+rechazada\b/i.test(p9) ||
      /\btransaccion\s+rechazada\b/i.test(p9))
  ) {
    return {
      expediente,
      categoria_principal: 'TARJETAS',
      subcategoria: 'PLÁSTICO Y BLOQUEO',
      resumen_requerimiento: generateConciseSummary(rawText, 'TARJETAS', 'PLÁSTICO Y BLOQUEO', p9CardProduct, 'Cliente reporta error o rechazo al intentar realizar una compra o transacción con tarjeta.'),
      intencion_cliente: 'Habilitación de tarjeta por rechazo o error al intentar transaccionar',
      confianza: 80,
      requiere_revision_humana: false,
      producto_detectado: p9CardProduct,
      problema_principal: 'Rechazo o error al intentar realizar transacción/compra con tarjeta',
      solicitud_cliente: 'Validar estado del plástico y habilitar la tarjeta para compras',
      evidencia_textual: extractCoreEvidence(rawOriginal, rawText)
    };
  }

  // 9.6 Tarjeta no entregada, no llegó, no migrada, reexpedir, perdió, nueva tarjeta -> TARJETAS > PLÁSTICO Y BLOQUEO
  if (
    /\b(?:no\s+(?:fue\s+|ha\s+sido\s+)?entregada|no\s+(?:le\s+|me\s+)?(?:llego|ha\s+llegado)|no\s+(?:fue\s+)?migrada|reexpedir|reexpedicion|perdio|perdi\s+(?:mi|la)\s+tarjeta|nueva\s+tarjeta)\b/i.test(
      p9
    ) &&
    (/\b(?:tarjeta|tc|tdc|plastico|visa|mastercard|signature|black|platinum)\b/i.test(p9) || p9Product === 'TARJETA DE CRÉDITO' || p9Product === 'TARJETA DÉBITO')
  ) {
    return {
      expediente,
      categoria_principal: 'TARJETAS',
      subcategoria: 'PLÁSTICO Y BLOQUEO',
      resumen_requerimiento: generateConciseSummary(rawText, 'TARJETAS', 'PLÁSTICO Y BLOQUEO', p9CardProduct, 'Cliente solicita entrega, migración, reexpedición o nueva tarjeta.'),
      intencion_cliente: 'Gestión de entrega, reexpedición o reemplazo físico de tarjeta',
      confianza: 85,
      requiere_revision_humana: false,
      producto_detectado: p9CardProduct,
      problema_principal: 'Tarjeta no entregada, no migrada, extraviada o pendiente de reexpedición',
      solicitud_cliente: 'Entrega, reexpedición o emisión de nueva tarjeta',
      evidencia_textual: extractCoreEvidence(rawOriginal, rawText)
    };
  }

  // 9.7 Diferir o cambiar a N cuotas -> TARJETAS > DIFERIDOS Y FINANCIACIÓN
  if (/\b(?:diferir|rediferir|cambiar|pasar)\b[^.;\n]{0,30}\ba\s+\d+\s+cuotas?\b/i.test(p9) || /\bdiferir\b/i.test(p9)) {
    return {
      expediente,
      categoria_principal: 'TARJETAS',
      subcategoria: 'DIFERIDOS Y FINANCIACIÓN',
      resumen_requerimiento: generateConciseSummary(rawText, 'TARJETAS', 'DIFERIDOS Y FINANCIACIÓN', p9CardProduct, 'Cliente solicita diferir o cambiar el número de cuotas de su tarjeta.'),
      intencion_cliente: 'Cambio de plazo o diferido de compras a cuotas',
      confianza: 85,
      requiere_revision_humana: false,
      producto_detectado: p9CardProduct,
      problema_principal: 'Ajuste de cuotas o diferido en tarjeta de crédito',
      solicitud_cliente: 'Diferir o modificar el número de cuotas seleccionado',
      evidencia_textual: extractCoreEvidence(rawOriginal, rawText)
    };
  }

  // 9.8 Cupo, aumento o disminución -> TARJETAS > CUPO Y AVANCES
  if (/\bcupo\b/i.test(p9) || /\b(?:aumento|aumentar|disminucion|disminuir|reduccion|reducir)\s+(?:de\s+|del\s+)?(?:cupo|limite)\b/i.test(p9)) {
    return {
      expediente,
      categoria_principal: 'TARJETAS',
      subcategoria: 'CUPO Y AVANCES',
      resumen_requerimiento: generateConciseSummary(rawText, 'TARJETAS', 'CUPO Y AVANCES', p9CardProduct, 'Cliente solicita ajuste, aumento o disminución de cupo en tarjeta.'),
      intencion_cliente: 'Gestión de cupo (aumento, disminución o disponibilidad)',
      confianza: 85,
      requiere_revision_humana: false,
      producto_detectado: p9CardProduct,
      problema_principal: 'Solicitud sobre cupo de tarjeta de crédito',
      solicitud_cliente: 'Aumento, disminución o revisión del cupo asignado',
      evidencia_textual: extractCoreEvidence(rawOriginal, rawText)
    };
  }

  // 9.9 Extractos, historial, consolidado, detalle de movimientos, copia -> INFORMACIÓN Y DOCUMENTOS > EXTRACTOS Y DOCUMENTOS
  if (
    /\b(?:extractos?|historial|consolidado|detalle\s+de\s+movimientos|detalle\s+de\s+transacciones|copia\s+de(?:l|la|los|las)?\s+\w+)\b/i.test(
      p9
    ) ||
    (/\bcopia\b/i.test(p9) && !/\b(?:certificado|paz\s+y\s+salvo|constancia)\b/i.test(p9))
  ) {
    return {
      expediente,
      categoria_principal: 'INFORMACIÓN Y DOCUMENTOS',
      subcategoria: 'EXTRACTOS Y DOCUMENTOS',
      resumen_requerimiento: generateConciseSummary(rawText, 'INFORMACIÓN Y DOCUMENTOS', 'EXTRACTOS Y DOCUMENTOS', p9Product, 'Cliente solicita extractos, historial, consolidado, detalle de movimientos o copia documental.'),
      intencion_cliente: 'Obtención de extractos, historial, consolidado o copia de documentos',
      confianza: 85,
      requiere_revision_humana: false,
      producto_detectado: p9Product,
      problema_principal: 'Solicitud de extractos, historial, consolidado o copia documental',
      solicitud_cliente: 'Envío de los extractos, historial o documentos solicitados',
      evidencia_textual: extractCoreEvidence(rawOriginal, rawText)
    };
  }

  // 9.10 Certificado, constancia, paz y salvo, "documento que diga que está al día" -> INFORMACIÓN Y DOCUMENTOS > CERTIFICADOS Y PAZ Y SALVO
  if (
    /\b(?:certificad\w*|constancia|paz\s+y\s+salvo|documento\s+que\s+(?:diga|certifique|conste|acredite)\s+que\s+esta\s+al\s+dia|estar\s+al\s+dia\s+en\s+sus?\s+obligaciones)\b/i.test(
      p9
    )
  ) {
    return {
      expediente,
      categoria_principal: 'INFORMACIÓN Y DOCUMENTOS',
      subcategoria: 'CERTIFICADOS Y PAZ Y SALVO',
      resumen_requerimiento: generateConciseSummary(rawText, 'INFORMACIÓN Y DOCUMENTOS', 'CERTIFICADOS Y PAZ Y SALVO', p9Product, 'Cliente solicita certificado, constancia o paz y salvo de estar al día.'),
      intencion_cliente: 'Expedición de certificado, constancia o paz y salvo',
      confianza: 85,
      requiere_revision_humana: false,
      producto_detectado: p9Product,
      problema_principal: 'Solicitud de certificado, constancia o documento de paz y salvo',
      solicitud_cliente: 'Expedir y enviar el certificado o constancia solicitada',
      evidencia_textual: extractCoreEvidence(rawOriginal, rawText)
    };
  }

  // 9.11 "no tiene respuesta", "seguimiento urgente", requerimiento sin responder -> SERVICIO / ATENCIÓN > TIEMPOS DE RESPUESTA
  if (
    /\b(?:no\s+tiene\s+respuesta|seguimiento\s+urgente|requerimiento\s+sin\s+responder|caso\s+sin\s+responder|solicitud\s+sin\s+responder|sin\s+respuesta\s+oportuna)\b/i.test(
      p9
    )
  ) {
    return {
      expediente,
      categoria_principal: 'SERVICIO / ATENCIÓN',
      subcategoria: 'TIEMPOS DE RESPUESTA',
      resumen_requerimiento: generateConciseSummary(rawText, 'SERVICIO / ATENCIÓN', 'TIEMPOS DE RESPUESTA', p9Product, 'Cliente reporta requerimiento sin respuesta o solicita seguimiento urgente.'),
      intencion_cliente: 'Seguimiento urgente o respuesta a requerimiento pendiente',
      confianza: 85,
      requiere_revision_humana: false,
      producto_detectado: p9Product,
      problema_principal: 'Requerimiento sin respuesta o solicitud de seguimiento urgente',
      solicitud_cliente: 'Emitir respuesta prioritaria al caso pendiente',
      evidencia_textual: extractCoreEvidence(rawOriginal, rawText)
    };
  }

  // 9.12 Gerente, asesor, reasignación, mala atención -> SERVICIO / ATENCIÓN > ATENCIÓN ASESOR Y SUCURSAL
  if (/\b(?:gerente|asesor\w*|reasignacion|reasignar|mala\s+atencion|mal\s+trato)\b/i.test(p9)) {
    return {
      expediente,
      categoria_principal: 'SERVICIO / ATENCIÓN',
      subcategoria: 'ATENCIÓN ASESOR Y SUCURSAL',
      resumen_requerimiento: generateConciseSummary(rawText, 'SERVICIO / ATENCIÓN', 'ATENCIÓN ASESOR Y SUCURSAL', p9Product, 'Cliente solicita reasignación de gerente/asesor o reporta inconformidad con la atención.'),
      intencion_cliente: 'Gestión de atención comercial, gerente, asesor o reasignación',
      confianza: 85,
      requiere_revision_humana: false,
      producto_detectado: p9Product,
      problema_principal: 'Inconformidad con atención o solicitud de gerente/asesor',
      solicitud_cliente: 'Reasignación de ejecutivo o mejora en la atención brindada',
      evidencia_textual: extractCoreEvidence(rawOriginal, rawText)
    };
  }

  // 9.13 "no me vuelva a llegar información", correo de otro titular, cambio de correo -> ACTUALIZACIÓN DE DATOS > DATOS DE CONTACTO
  if (
    /\b(?:no\s+(?:me\s+|le\s+)?vuelva\s+a\s+llegar\s+informacion|deje\s+de\s+llegar\s+informacion|correo\s+de\s+otro\s+titular|correos?\s+de\s+terceros?|no\s+soy\s+el\s+titular|cambio\s+de\s+correo|cambiar\s+(?:el\s+|mi\s+)?correo|eliminar\s+mi\s+correo)\b/i.test(
      p9
    )
  ) {
    return {
      expediente,
      categoria_principal: 'ACTUALIZACIÓN DE DATOS',
      subcategoria: 'DATOS DE CONTACTO',
      resumen_requerimiento: generateConciseSummary(rawText, 'ACTUALIZACIÓN DE DATOS', 'DATOS DE CONTACTO', p9Product, 'Cliente solicita cambio o desvinculación de correo electrónico o datos de contacto.'),
      intencion_cliente: 'Actualización o corrección de correo electrónico / datos de contacto',
      confianza: 85,
      requiere_revision_humana: false,
      producto_detectado: p9Product,
      problema_principal: 'Recepción indebida de comunicaciones o solicitud de cambio de correo',
      solicitud_cliente: 'Actualizar o desvincular el correo electrónico en los registros del banco',
      evidencia_textual: extractCoreEvidence(rawOriginal, rawText)
    };
  }

  // 9.14 SMS, notificaciones, app, clave -> CANALES DIGITALES > BANCA MÓVIL Y VIRTUAL
  if (/\b(?:sms|notificacion(?:es)?|app|clave)\b/i.test(p9)) {
    return {
      expediente,
      categoria_principal: 'CANALES DIGITALES',
      subcategoria: 'BANCA MÓVIL Y VIRTUAL',
      resumen_requerimiento: generateConciseSummary(rawText, 'CANALES DIGITALES', 'BANCA MÓVIL Y VIRTUAL', p9Product !== 'NO ESPECIFICADO' ? p9Product : 'CANALES DIGITALES', 'Cliente reporta novedad con SMS, notificaciones, app o clave digital.'),
      intencion_cliente: 'Soporte sobre notificaciones SMS, app o clave de canales digitales',
      confianza: 85,
      requiere_revision_humana: false,
      producto_detectado: p9Product !== 'NO ESPECIFICADO' ? p9Product : 'CANALES DIGITALES',
      problema_principal: 'Novedad en notificaciones SMS, app o clave de acceso',
      solicitud_cliente: 'Habilitar o corregir notificaciones, acceso en app o clave',
      evidencia_textual: extractCoreEvidence(rawOriginal, rawText)
    };
  }

  // 9.15 Embargo / desembargo contextual real (usa isValidEmbargoContext; nunca "sin embargo" ni "pignorado")
  if (isValidEmbargoContext(embargoEvalText)) {
    const isDesemb = isDesembargoContext(embargoEvalText);
    const sub = isDesemb ? 'DESEMBARGO' : 'APLICACIÓN DE EMBARGO';
    return {
      expediente,
      categoria_principal: 'EMBARGOS',
      subcategoria: sub,
      resumen_requerimiento: generateConciseSummary(rawText, 'EMBARGOS', sub, p9Product, `Cliente radica solicitud o consulta de ${sub.toLowerCase()} por oficio judicial.`),
      intencion_cliente: 'Gestión judicial de embargo o desembargo',
      confianza: 85,
      requiere_revision_humana: false,
      producto_detectado: p9Product,
      problema_principal: 'Medida de embargo, desembargo u oficio judicial',
      solicitud_cliente: isDesemb ? 'Aplicar levantamiento de embargo' : 'Informar o tramitar oficio judicial de embargo',
      evidencia_textual: extractCoreEvidence(rawOriginal, rawText)
    };
  }

  // 9.16 Garantía prendaria ("pignorado", "levantamiento de prenda", "despignoración") -> CRÉDITOS / CARTERA (nunca EMBARGOS)
  if (
    /\b(?:pignorad[oa]|despignoraci[oó]n|despignorar|levantamiento\s+de\s+prenda|cancelaci[oó]n\s+de\s+prenda)\b/i.test(p9)
  ) {
    const prendaProd =
      p9Product !== 'NO ESPECIFICADO'
        ? p9Product
        : /\b(?:automotor|vehiculo|carro|moto|camioneta)\b/i.test(p9)
          ? 'CRÉDITO DE VEHÍCULO'
          : 'CRÉDITO / CARTERA';
    return {
      expediente,
      categoria_principal: 'CRÉDITOS / CARTERA',
      subcategoria: 'ESTADO DE OBLIGACIÓN / SALDOS',
      resumen_requerimiento: generateConciseSummary(rawText, 'CRÉDITOS / CARTERA', 'ESTADO DE OBLIGACIÓN / SALDOS', prendaProd, 'Cliente solicita trámite o información sobre levantamiento de prenda o bien pignorado.'),
      intencion_cliente: 'Gestión de levantamiento de prenda o estado de garantía prendaria del crédito',
      confianza: 85,
      requiere_revision_humana: false,
      producto_detectado: prendaProd,
      problema_principal: 'Trámite de levantamiento de prenda o bien pignorado',
      solicitud_cliente: 'Informar estado o gestionar levantamiento de prenda / despignoración',
      evidencia_textual: extractCoreEvidence(rawOriginal, rawText)
    };
  }

  // 8.20 CONTROL DE OTRAS: Saldos, movimientos, retiros en cajero y derechos de petición residuales
  if (
    lower.includes('saldo') ||
    lower.includes('movimiento') ||
    lower.includes('cajero') ||
    lower.includes('retiro no dispensado') ||
    lower.includes('no me dio el dinero')
  ) {
    return {
      expediente,
      categoria_principal: 'TRANSFERENCIAS',
      subcategoria: 'SALDOS Y MOVIMIENTOS',
      resumen_requerimiento: generateConciseSummary(rawText, 'TRANSFERENCIAS', 'SALDOS Y MOVIMIENTOS', detectedProduct, `Cliente solicita revisión de saldo, movimiento o retiro en cuenta.`),
      intencion_cliente: 'Verificación de saldos, movimientos o retiros en cuenta',
      confianza: 90,
      requiere_revision_humana: false,
      producto_detectado: detectedProduct,
      problema_principal: 'Inconsistencia en saldo, movimiento o retiro en cuenta',
      solicitud_cliente: 'Revisión y aclaración de movimientos y saldo de la cuenta',
      evidencia_textual: extractCoreEvidence(rawOriginal, rawText)
    };
  }

  if (lower.includes('derecho de peticion') || lower.includes('peticion formal') || lower.includes('solicito informacion')) {
    return {
      expediente,
      categoria_principal: 'INFORMACIÓN Y DOCUMENTOS',
      subcategoria: 'CERTIFICADOS Y PAZ Y SALVO',
      resumen_requerimiento: generateConciseSummary(rawText, 'INFORMACIÓN Y DOCUMENTOS', 'CERTIFICADOS Y PAZ Y SALVO', detectedProduct, `Cliente radica derecho de petición o solicitud formal de información.`),
      intencion_cliente: 'Respuesta formal a derecho de petición o solicitud informativa',
      confianza: 90,
      requiere_revision_humana: false,
      producto_detectado: detectedProduct,
      problema_principal: 'Derecho de petición o solicitud de información bancaria',
      solicitud_cliente: 'Respuesta formal y entrega de información solicitada',
      evidencia_textual: extractCoreEvidence(rawOriginal, rawText)
    };
  }

  // =========================================================================
  // RESPALDO OTRAS: CASO ATÍPICO LEGÍTIMO O FUERA DE CATÁLOGO
  // Todo caso que llega a OTRAS queda con Motivo de revisión = "Fuera de catálogo"
  // y motivo_permanencia_otras con una frase concreta del caso.
  // =========================================================================
  if (cleanAlpha.length >= 25) {
    const otrasDetail = buildConcreteOtrasReason(rawText, detectedProduct);
    return {
      expediente,
      categoria_principal: 'OTRAS',
      subcategoria: 'CASOS ATÍPICOS',
      resumen_requerimiento: otrasDetail.resumen,
      intencion_cliente: otrasDetail.problema,
      confianza: 45,
      requiere_revision_humana: true,
      motivo_de_revision:
        otrasDetail.motivoRevision ||
        'Fuera de catálogo: caso atípico que requiere validación humana.',
      motivo_revision_estandar: 'Fuera de catálogo',
      producto_detectado: detectedProduct,
      problema_principal: otrasDetail.problema,
      solicitud_cliente: otrasDetail.esNoInterpretable
        ? 'Requiere aclaración del cliente o revisión manual para identificar producto y solicitud concreta'
        : otrasDetail.resumen,
      evidencia_textual: crmPrep.hadCrmNoise ? extractCoreEvidence(rawOriginal, rawText) : rawText.trim(),
      motivo_permanencia_otras: otrasDetail.motivo
    };
  }

  // =========================================================================
  // PRIORIDAD 10: REVISIÓN HUMANA
  // =========================================================================
  return {
    expediente,
    categoria_principal: 'REVISIÓN HUMANA',
    subcategoria: 'INFORMACIÓN INSUFICIENTE',
    resumen_requerimiento: 'Descripción vaga o sin detalle del problema para clasificar.',
    intencion_cliente: 'Sin información temática identificable',
    confianza: 30,
    requiere_revision_humana: true,
    motivo_de_revision: 'El caso no contiene detalles suficientes para clasificarlo con certeza.',
    motivo_revision_estandar: isSinContenidoParaClasificar(rawOriginal)
      ? 'Sin contenido (revisar adjunto o CRM)'
      : 'Baja confianza',
    producto_detectado: detectedProduct,
    problema_principal: 'Información insuficiente para clasificar',
    solicitud_cliente: 'No especificada',
    evidencia_textual: rawText
  };
}

/**
 * Independent validation step:
 * Audits the classification result against raw text evidence to detect and fix
 * contradictions, false positives (such as "sin embargo" triggering EMBARGOS, or CDT without CDT).
 */
export function validateClassificationConsistency(
  record: PQRInputRecord,
  result?: PQRClassificationResult
): PQRClassificationResult {
  const activeResult = result || classifyPQRDeterministic(record);
  const rawOriginal = String(record.descripcion_original || '');
  const crmPrep = preprocessCrmDescription(rawOriginal);
  const rawText = crmPrep.cleanedText || rawOriginal;
  const lower = rawText.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const submotivoLower = String(record.submotivo_original || record.resumen_original || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const prodLower = String(record.producto_original || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

  // 1. Contradiction: EMBARGOS triggered without real embargo context (e.g., grammatical "sin embargo" or operational block)
  if (activeResult.categoria_principal === 'EMBARGOS') {
    const embargoValidationText = [rawText, record.submotivo_original, record.resumen_original]
      .filter(Boolean)
      .join(' ');
    const hasRealEmbargoTerms = isValidEmbargoContext(embargoValidationText);

    if (!hasRealEmbargoTerms) {
      // Re-run deterministic classification preserving record.descripcion_original intact (never stripping words from evidence)
      const fallback = classifyPQRDeterministic(record);
      return {
        ...fallback,
        existe_inconsistencia: 'SI',
        motivo_inconsistencia: 'Se corrigió falso positivo: no existe evidencia contextual de una medida real de embargo o desembargo financiero.'
      };
    }
  }

  // 2. Contradiction: CDT without explicit CDT mention
  if (activeResult.categoria_principal === 'CDT') {
    const hasExplicitCDT =
      /\bcdt\b/i.test(lower) ||
      /\bcdts\b/i.test(lower) ||
      /\bc\.d\.t\b/i.test(lower) ||
      lower.includes('certificado de deposito a termino') ||
      lower.includes('certificados de deposito a termino') ||
      lower.includes('certificado de deposito') ||
      lower.includes('certificados de deposito') ||
      lower.includes('certificado a termino') ||
      lower.includes('certificados a termino') ||
      lower.includes('deposito a termino') ||
      lower.includes('depositos a termino') ||
      lower.includes('inversion cdt') ||
      lower.includes('inversion en cdt') ||
      lower.includes('inversiones cdt') ||
      lower.includes('rendimientos de cdt') ||
      lower.includes('rendimiento de cdt') ||
      lower.includes('cdt vencido') ||
      lower.includes('cdt cancelado') ||
      lower.includes('cdt renovado') ||
      lower.includes('cdt fisico') ||
      lower.includes('titulo cdt') ||
      lower.includes('titulos cdt') ||
      lower.includes('macrotitulo') ||
      lower.includes('deceval') ||
      /\bcdt\b/i.test(submotivoLower) ||
      submotivoLower.includes('certificado de deposito') ||
      submotivoLower.includes('certificado a termino') ||
      submotivoLower.includes('deposito a termino') ||
      /\bcdt\b/i.test(prodLower) ||
      prodLower.includes('deposito a termino');

    if (!hasExplicitCDT) {
      const fixed = classifyPQRDeterministic({
        ...record,
        descripcion_original: lower.replace(/\bcuenta\b/g, 'producto')
      });
      return {
        ...fixed,
        categoria_principal: fixed.categoria_principal === 'CDT' ? 'PRODUCTOS' : fixed.categoria_principal,
        subcategoria: fixed.categoria_principal === 'CDT' ? 'CONDICIONES DEL PRODUCTO' : fixed.subcategoria,
        existe_inconsistencia: 'SI',
        motivo_inconsistencia: 'Se corrigió categorización: la mención de cuenta o producto no constituye evidencia explícita de CDT.'
      };
    }

    // Regla prioritaria: Inconvenientes de visualización en CDT prevalecen sobre CERTIFICADO DE SALDO O DECEVAL
    const isVisClaim =
      lower.includes('visualiz') ||
      lower.includes('no puedo ver') ||
      lower.includes('no logro ver') ||
      lower.includes('no consigo ver') ||
      lower.includes('no lo puedo ver') ||
      lower.includes('no me deja ver') ||
      lower.includes('no permite ver') ||
      lower.includes('no veo mi cdt') ||
      lower.includes('no veo el cdt') ||
      lower.includes('no veo el saldo') ||
      lower.includes('no visualizo') ||
      lower.includes('no se visualiza') ||
      lower.includes('problemas para visualizar') ||
      lower.includes('inconvenientes para visualizar') ||
      lower.includes('dificultad para visualizar') ||
      lower.includes('falla al visualizar') ||
      lower.includes('error al visualizar') ||
      lower.includes('no me aparece') ||
      lower.includes('no le aparece') ||
      lower.includes('no aparece') ||
      lower.includes('no me muestra') ||
      lower.includes('no se ve') ||
      lower.includes('no se refleja en la app') ||
      lower.includes('no se refleja en el aplicativo') ||
      lower.includes('desaparecio') ||
      lower.includes('no encuentro mi cdt') ||
      lower.includes('no encuentro el cdt') ||
      lower.includes('no figura') ||
      lower.includes('no puedo consultar o ver') ||
      lower.includes('no puedo ver o consultar') ||
      lower.includes('inconvenientes para consultar') ||
      lower.includes('problemas para ver') ||
      lower.includes('problemas para consultar') ||
      lower.includes('no puedo consultar mi cdt') ||
      lower.includes('no carga el cdt') ||
      lower.includes('no puedo ver el saldo');

    const isCancelledPayoutDispute =
      (lower.includes('cancele') || lower.includes('cancelado') || lower.includes('vencio') || lower.includes('vencido') || lower.includes('liquidado')) &&
      (lower.includes('no me han entregado el dinero') || lower.includes('no recibi') || lower.includes('no han pagado') || lower.includes('no han abonado'));

    if (isVisClaim && !isCancelledPayoutDispute && activeResult.subcategoria !== 'VISUALIZACIÓN') {
      return {
        ...activeResult,
        subcategoria: 'VISUALIZACIÓN',
        problema_principal: 'Inconvenientes para visualizar o consultar la información del CDT en canales digitales o app',
        solicitud_cliente: 'Habilitación técnica y corrección en la visualización del CDT en los canales electrónicos',
        resumen_requerimiento: 'Cliente no puede visualizar o consultar la información de su CDT en canales digitales.',
        confianza: 98,
        requiere_revision_humana: false,
        existe_inconsistencia: 'SI',
        motivo_inconsistencia: 'Prioridad VISUALIZACIÓN aplicada: el cliente manifiesta problemas para ver, consultar o visualizar su CDT o saldo en aplicativo o canales.'
      };
    }
  }

  // 3. Contradiction: Fraud manifestation not categorized as FRAUDES (excluding insurance, cuota de manejo, cobranza, credito, CDT disputes, and Rule 3b non-fraud contexts)
  const isNonFraudCtx = hasNonFraudDesconoceOrConfirmedUnblock(
    rawText,
    crmPrep.confirmedRecognitionByCheckbox
  );
  const isInsurance = lower.includes('seguro') || lower.includes('poliza');
  const isCuotaOrCobranza = activeResult.categoria_principal === 'CUOTAS DE MANEJO' || activeResult.categoria_principal === 'HONORARIOS Y GASTOS DE COBRANZA' || activeResult.categoria_principal === 'CUOTA DE MANEJO';
  const isCDTOperational = activeResult.categoria_principal === 'CDT';
  const isCreditoDispute = activeResult.categoria_principal === 'CRÉDITOS / CARTERA' || activeResult.categoria_principal === 'CARTERA / CRÉDITOS' || activeResult.categoria_principal === 'CONDICIONES';
  const hasFraudMention =
    !isNonFraudCtx && !isInsurance && !isCuotaOrCobranza && !isCDTOperational && !isCreditoDispute && (
      lower.includes('no reconozco') ||
      lower.includes('yo no hice') ||
      lower.includes('no autorice') ||
      lower.includes('desconozco') ||
      lower.includes('me robaron') ||
      lower.includes('compra no reconocida')
    );

  if (hasFraudMention && activeResult.categoria_principal !== 'FRAUDES') {
    return {
      ...activeResult,
      categoria_principal: 'FRAUDES',
      subcategoria: 'OPERACIÓN NO RECONOCIDA',
      confianza: 98,
      requiere_revision_humana: false,
      existe_inconsistencia: 'SI',
      motivo_inconsistencia: 'Prioridad 1 aplicada: el cliente manifiesta no reconocer una compra u operación.'
    };
  }

  // 4. Contradiction: CUOTAS DE MANEJO assigned to loan/credit installments or ambiguous quotas without management fee evidence
  if (activeResult.categoria_principal === 'CUOTAS DE MANEJO' || activeResult.categoria_principal === 'CUOTA DE MANEJO') {
    const hasExplicitManejoOrAdmin =
      lower.includes('manejo') ||
      lower.includes('manjo') ||
      lower.includes('administracion de mi tarjeta') ||
      lower.includes('administracion de la tarjeta') ||
      lower.includes('mantenimiento de mi tarjeta') ||
      lower.includes('mantenimiento de la tarjeta') ||
      lower.includes('cuota de adm') ||
      lower.includes('cobro por administracion') ||
      lower.includes('cargo de administracion');

    if (!hasExplicitManejoOrAdmin) {
      // Check if it's a credit or loan installment
      const isLoanOrCredit =
        lower.includes('credito') ||
        lower.includes('prestamo') ||
        lower.includes('leasing') ||
        lower.includes('vivienda') ||
        lower.includes('libranza') ||
        lower.includes('plan de pago') ||
        lower.includes('amortizac') ||
        lower.includes('plan de amortizacion') ||
        lower.includes('extracto del credito');

      if (isLoanOrCredit) {
        return {
          ...activeResult,
          categoria_principal: 'CRÉDITOS / CARTERA',
          subcategoria: 'VALOR DE LA CUOTA Y PLAN DE PAGOS',
          producto_detectado: 'CRÉDITO / CARTERA',
          existe_inconsistencia: 'SI',
          motivo_inconsistencia: 'Se corrigió falso positivo: las cuotas de crédito, leasing o vivienda pertenecen a CRÉDITOS / CARTERA y no a CUOTAS DE MANEJO.'
        };
      }

      // Check if it's an ambiguous quota without context (e.g., "Mi cuota mensual aumentó y no entiendo por qué")
      const mentionsQuotaOnly = lower.includes('cuota') || lower.includes('cuotas');
      if (mentionsQuotaOnly) {
        return {
          ...activeResult,
          categoria_principal: 'REVISIÓN HUMANA',
          subcategoria: 'INFORMACIÓN INSUFICIENTE',
          confianza: 40,
          requiere_revision_humana: true,
          existe_inconsistencia: 'SI',
          motivo_inconsistencia: 'Mención de cuota ambigua sin producto ni evidencia contextual de cuota de manejo o crédito; requiere validación manual.',
          problema_principal: 'Consulta o reclamo sobre cuota no especificada',
          solicitud_cliente: 'Aclarar a qué producto u obligación corresponde la cuota'
        };
      }
    }
  }

  // 7. Contradiction: CONDICIONES assigned to pure contract copy or info request without discontent, or pure late interest
  if (activeResult.categoria_principal === 'CONDICIONES') {
    const isContractCopyOnly =
      (lower.includes('copia de mi contrato') || lower.includes('copia del contrato') || lower.includes('copia de contrato')) &&
      !lower.includes('no acepto') && !lower.includes('no estoy de acuerdo') && !lower.includes('inconform') && !lower.includes('reclamo') && !lower.includes('cambiaron') && !lower.includes('modificaron');

    if (isContractCopyOnly) {
      return {
        ...activeResult,
        categoria_principal: 'INFORMACIÓN Y DOCUMENTOS',
        subcategoria: 'EXTRACTOS Y DOCUMENTOS',
        existe_inconsistencia: 'SI',
        motivo_inconsistencia: 'Solicitud de copia de contrato sin manifestación de inconformidad no constituye reclamo de condiciones.'
      };
    }

    const isInfoOnly =
      (lower.includes('solicito informacion sobre mi credito') || lower.includes('solicito informacion de mi credito')) &&
      !lower.includes('no acepto') && !lower.includes('no estoy de acuerdo') && !lower.includes('inconform') && !lower.includes('reclamo');

    if (isInfoOnly) {
      return {
        ...activeResult,
        categoria_principal: 'INFORMACIÓN Y DOCUMENTOS',
        subcategoria: 'CERTIFICADOS Y PAZ Y SALVO',
        existe_inconsistencia: 'SI',
        motivo_inconsistencia: 'Consulta informativa sobre crédito sin inconformidad corresponde a información y documentos.'
      };
    }

    const isLateInterestOnly =
      (lower.includes('intereses de mora') || lower.includes('interes de mora') || lower.includes('intereses moratorios')) &&
      !lower.includes('tasa') && !lower.includes('condicion') && !lower.includes('pactad') && !lower.includes('ofrecid');

    if (isLateInterestOnly) {
      return {
        ...activeResult,
        categoria_principal: 'COMISIONES Y COBROS',
        subcategoria: 'INTERESES',
        existe_inconsistencia: 'SI',
        motivo_inconsistencia: 'Reclamación exclusiva sobre cobro de intereses moratorios corresponde a comisiones y cobros.'
      };
    }
  }

  // 8. Contradiction: Credit card cancellation misclassified as CONDICIONES or OTRAS
  if (activeResult.categoria_principal === 'CONDICIONES' || activeResult.categoria_principal === 'OTRAS') {
    const cardCancelGuard = detectCancelacionProductoOTarjeta(
      rawText,
      record.submotivo_original || record.resumen_original || '',
      activeResult.producto_detectado || record.producto_original || 'NO ESPECIFICADO'
    );
    if (cardCancelGuard.matches) {
      return {
        ...activeResult,
        categoria_principal: 'PRODUCTOS',
        subcategoria: 'CANCELACIÓN DE PRODUCTOS',
        producto_detectado: cardCancelGuard.producto_detectado,
        problema_principal: cardCancelGuard.problema,
        solicitud_cliente: cardCancelGuard.solicitud,
        resumen_requerimiento: cardCancelGuard.resumen,
        evidencia_textual: cardCancelGuard.evidencia,
        confianza: Math.max(activeResult.confianza, 96),
        requiere_revision_humana: false,
        existe_inconsistencia: 'SI',
        motivo_inconsistencia: 'Regla obligatoria Tarjetas de Crédito: la intención de cancelación o cierre del producto tiene prioridad sobre CONDICIONES u OTRAS.'
      };
    }
  }

  // 8.5 PRIORITY PRODUCT GUARD (REGLA A + REGLA B):
  // Credit Card (TC) NEVER allowed in CRÉDITOS / CARTERA, and STRICT 3-condition REVERSIÓN guard.
  const isCarteraCategory =
    activeResult.categoria_principal === 'CRÉDITOS / CARTERA' ||
    activeResult.categoria_principal === 'CARTERA / CRÉDITOS';

  if (isCarteraCategory) {
    const prodCheck = analizarProductoTarjetaVsCartera(
      rawText,
      record.submotivo_original || record.resumen_original || '',
      activeResult.producto_detectado || record.producto_original
    );

    if (prodCheck.esAmbiguo) {
      return {
        ...activeResult,
        categoria_principal: 'REVISIÓN HUMANA',
        subcategoria: 'INFORMACIÓN INSUFICIENTE',
        confianza: 45,
        requiere_revision_humana: true,
        motivo_de_revision:
          'Producto ambiguo: el expediente menciona tarjeta de crédito y cartera/crédito sin precisar sobre cuál producto se solicita la acción.',
        motivo_revision_estandar: 'Producto ambiguo',
        existe_inconsistencia: 'SI',
        motivo_inconsistencia:
          'Regla A: ambigüedad entre tarjeta de crédito y cartera; enviado a Revisión humana.'
      };
    }

    if (esTarjetaCredito(rawText, record.submotivo_original || record.resumen_original || '', activeResult.producto_detectado || record.producto_original)) {
      let correctedCat = 'PAGOS / ABONOS';
      let correctedSub = 'APLICACIÓN DE PAGO';

      if (
        lower.includes('debito automatico') ||
        lower.includes('debitaron automaticamente') ||
        lower.includes('debitado automaticamente') ||
        lower.includes('domiciliacion')
      ) {
        correctedCat = 'PAGOS / ABONOS';
        correctedSub = 'DÉBITOS AUTOMÁTICOS';
      } else if (lower.includes('interes') || lower.includes('intereses')) {
        correctedCat = 'COMISIONES Y COBROS';
        correctedSub = 'INTERESES';
      } else if (lower.includes('comision') || lower.includes('tarifa')) {
        correctedCat = 'COMISIONES Y COBROS';
        correctedSub = 'COMISIONES Y TARIFAS';
      } else if (
        lower.includes('compra') ||
        lower.includes('comercio') ||
        lower.includes('datafono') ||
        ((lower.includes('devolucion') || lower.includes('reintegro') || lower.includes('revers')) &&
          (lower.includes('cobro') || lower.includes('cargo')) &&
          !lower.includes('pago') &&
          !lower.includes('abono'))
      ) {
        correctedCat = 'TARJETAS';
        correctedSub = 'COMPRAS Y DEVOLUCIONES';
      } else if (lower.includes('cupo') || lower.includes('avance')) {
        correctedCat = 'TARJETAS';
        correctedSub = 'CUPO Y AVANCES';
      } else if (lower.includes('diferid') || lower.includes('redifer')) {
        correctedCat = 'TARJETAS';
        correctedSub = 'DIFERIDOS Y FINANCIACIÓN';
      } else if (lower.includes('bloqueo') || lower.includes('plastico') || lower.includes('entrega') || lower.includes('reposicion')) {
        correctedCat = 'TARJETAS';
        correctedSub = 'PLÁSTICO Y BLOQUEO';
      } else if (lower.includes('milla') || lower.includes('latam') || lower.includes('puntos') || lower.includes('lealtad')) {
        correctedCat = 'TARJETAS';
        correctedSub = 'MILLAS Y PROGRAMAS DE LEALTAD';
      } else if (!lower.includes('pago') && !lower.includes('pague') && !lower.includes('abono') && !lower.includes('debito')) {
        correctedCat = 'TARJETAS';
        correctedSub = 'COMPRAS Y DEVOLUCIONES';
      }

      return {
        ...activeResult,
        categoria_principal: correctedCat,
        subcategoria: correctedSub,
        producto_detectado: 'TARJETA DE CRÉDITO',
        existe_inconsistencia: 'SI',
        motivo_inconsistencia:
          'Regla A (protección TARJETA DE CRÉDITO): un caso de tarjeta de crédito no puede clasificarse en CRÉDITOS / CARTERA.'
      };
    }

    if (activeResult.subcategoria === 'REVERSIÓN' && !cumpleReglaBReversionCartera(rawText, record.submotivo_original || record.resumen_original || '', activeResult.producto_detectado || record.producto_original)) {
      const violatesUnappliedOrTracking =
        lower.includes('no aparece aplicado') ||
        lower.includes('no aparece reflejado') ||
        lower.includes('no se ha aplicado') ||
        lower.includes('no ha sido aplicado') ||
        lower.includes('no se ve reflejado') ||
        lower.includes('no veo reflejado') ||
        lower.includes('no se refleja') ||
        lower.includes('no aplicado') ||
        lower.includes('sin aplicar') ||
        lower.includes('pendiente de aplicar') ||
        lower.includes('no aparece el pago') ||
        lower.includes('rastrear') ||
        lower.includes('rastreo') ||
        lower.includes('donde quedo aplicado') ||
        lower.includes('donde quedo el pago') ||
        lower.includes('validar donde quedo');

      const violatesReliquidacionSaldo =
        lower.includes('reliquidacion') ||
        lower.includes('reliquidar') ||
        lower.includes('aclaracion de saldo') ||
        lower.includes('aclarar saldo') ||
        lower.includes('ajuste de saldo') ||
        lower.includes('ajuste en el saldo');

      const violatesReaplicacionOrTraslado =
        lower.includes('reaplicar') ||
        lower.includes('reaplicacion') ||
        lower.includes('corregir la aplicacion') ||
        lower.includes('trasladar el pago') ||
        lower.includes('trasladar un pago') ||
        lower.includes('entre obligaciones');

      const violatesHistorico =
        lower.includes('historico de pago') ||
        lower.includes('historial de pago') ||
        lower.includes('certificacion de pago') ||
        lower.includes('certificado de pago');

      if (violatesUnappliedOrTracking) {
        return {
          ...activeResult,
          categoria_principal: 'PAGOS / ABONOS',
          subcategoria: 'APLICACIÓN DE PAGO',
          existe_inconsistencia: 'SI',
          motivo_inconsistencia:
            'Regla B REVERSIÓN: un pago no aplicado, no reflejado o por rastrear corresponde a PAGOS / ABONOS > APLICACIÓN DE PAGO.'
        };
      }

      if (violatesReaplicacionOrTraslado) {
        return {
          ...activeResult,
          categoria_principal: 'CRÉDITOS / CARTERA',
          subcategoria: 'REAPLICACIONES',
          existe_inconsistencia: 'SI',
          motivo_inconsistencia:
            'Regla B REVERSIÓN: corregir la aplicación o trasladar un pago entre obligaciones corresponde a REAPLICACIONES.'
        };
      }

      if (violatesReliquidacionSaldo) {
        return {
          ...activeResult,
          categoria_principal: 'CRÉDITOS / CARTERA',
          subcategoria: 'ESTADO DE OBLIGACIÓN / SALDOS',
          existe_inconsistencia: 'SI',
          motivo_inconsistencia:
            'Regla B REVERSIÓN: solicitudes de reliquidación o aclaración/ajuste de saldo corresponden a ESTADO DE OBLIGACIÓN / SALDOS.'
        };
      }

      if (violatesHistorico) {
        return {
          ...activeResult,
          categoria_principal: 'CRÉDITOS / CARTERA',
          subcategoria: 'HISTÓRICO DE PAGO',
          existe_inconsistencia: 'SI',
          motivo_inconsistencia:
            'Regla B REVERSIÓN: solicitudes de historial o certificación de pagos corresponden a HISTÓRICO DE PAGO.'
        };
      }

      return {
        ...activeResult,
        categoria_principal: 'PAGOS / ABONOS',
        subcategoria: 'APLICACIÓN DE PAGO',
        existe_inconsistencia: 'SI',
        motivo_inconsistencia:
          'Regla B REVERSIÓN: no cumple las tres condiciones obligatorias (cartera + pago/débito realizado + solicitud expresa de reversar o devolver); se reclasifica a APLICACIÓN DE PAGO.'
      };
    }
  }

  // 9. Strict Catalog Integrity Guard: guarantee exact valid (categoria_principal, subcategoria) pair from active catalog
  const catalogChecked = validateCatalogPair(activeResult.categoria_principal, activeResult.subcategoria);
  if (
    catalogChecked.categoria !== activeResult.categoria_principal ||
    catalogChecked.subcategoria !== activeResult.subcategoria
  ) {
    return {
      ...activeResult,
      categoria_principal: catalogChecked.categoria,
      subcategoria: catalogChecked.subcategoria
    };
  }

  return activeResult;
}

/**
 * Generates a concise, professional, and compliant response proposal.
 * Strictly adheres to prompt section 5 guidelines:
 * - Recognizes the customer's inconvenience.
 * - Directly relates to the identified problem.
 * - Proposes orientation or viable operational management when sufficient info exists.
 * - Uses clear, respectful, professional language.
 * - Never invents policies, procedures, dates, amounts, decisions, or bank approvals.
 * - Never claims an action has already occurred without evidence.
 * - Never commits the bank to an unverified outcome.
 * - Returns "NO APLICA - INFORMACIÓN INSUFICIENTE PARA PROPONER RESPUESTA." when info is insufficient.
 * - Returns "NO APLICA - REQUIERE VALIDACIÓN INTERNA." when internal investigation is required (fraud, identity theft, embargo, inconsistencies).
 */
export function generatePropuestaRespuesta(
  desc: string,
  catPrincipal: string,
  subcat: string,
  producto: string,
  problema: string,
  isHumanReview: boolean,
  inconsistencia = false
): string {
  const clean = (desc || '').trim();
  const lower = clean.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const meaningfulWords = lower.replace(/[^a-z0-9\s]/gi, ' ').split(/\s+/).filter(w => w.length > 2);

  // 1. Condition: Insufficient information
  if (
    clean.length < 8 ||
    meaningfulWords.length < 4 ||
    subcat === 'INFORMACIÓN INSUFICIENTE' ||
    catPrincipal === 'INFORMACIÓN INSUFICIENTE' ||
    lower === 'tengo un cdt en el banco' ||
    lower === 'tengo un cdt' ||
    lower === 'tengo una tarjeta' ||
    lower === 'tengo un credito'
  ) {
    return 'NO APLICA - INFORMACIÓN INSUFICIENTE PARA PROPONER RESPUESTA.';
  }

  // 2. Condition: Requires internal validation / audit
  // Fraud manifestation, identity theft, judicial embargos, or flagged operational contradictions
  const isFraud =
    catPrincipal === 'FRAUDES' ||
    catPrincipal === 'FRAUDE / SUPLANTACIÓN' ||
    catPrincipal.includes('FRAUDE') ||
    subcat.includes('SUPLANTACIÓN') ||
    subcat.includes('OPERACIÓN NO RECONOCIDA') ||
    lower.includes('suplant') ||
    lower.includes('clonac') ||
    lower.includes('robaron') ||
    lower.includes('hurto');

  const isEmbargo =
    catPrincipal === 'EMBARGOS' ||
    catPrincipal === 'EMBARGOS DE CUENTAS' ||
    isValidEmbargoContext(desc);

  if (isFraud || isEmbargo || inconsistencia) {
    return 'NO APLICA - REQUIERE VALIDACIÓN INTERNA.';
  }

  // 3. Category-specific professional proposals
  const cat = catPrincipal.toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const sub = subcat.toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const prodLabel = producto && producto !== 'NO ESPECIFICADO' ? ` de su ${producto.toLowerCase()}` : '';

  // 3.1 CDT
  if (cat === 'CDT') {
    if (sub.includes('VISUALIZ')) {
      return 'Se reconoce la dificultad para visualizar el CDT en canales digitales; se propone remitir el reporte técnico a soporte de canales para habilitar la consulta del producto.';
    }
    if (sub.includes('CERTIFICADO') || sub.includes('SALDO') || sub.includes('DECEVAL')) {
      return 'Se atiende su solicitud de certificación; se propone expedir la constancia de saldo y soporte de custodia Deceval de su CDT y remitirla a sus datos de contacto registrados.';
    }
    if (sub.includes('TRIBUTARI')) {
      return 'Se atiende su solicitud de documentación fiscal; se propone generar y remitir a sus canales registrados el certificado tributario y de retención en la fuente de su CDT.';
    }
    if (sub.includes('RENOVAC')) {
      return 'Se acusa recibo de su inconformidad respecto a la renovación de su CDT; se propone remitir el caso al área de Inversiones para revisar las condiciones pactadas y contactar al cliente con el estado del título.';
    }
    if (sub.includes('CANCELAC')) {
      return 'Se atiende su solicitud de cancelación anticipada del CDT; se propone orientar al cliente sobre los requisitos, términos y trámite de redención anticipada de su título.';
    }
    if (sub.includes('PAGO')) {
      return 'Se atiende su reporte sobre los recursos no recibidos tras la liquidación del CDT; se propone verificar el estado de la transferencia y confirmar la acreditación de los fondos en su cuenta.';
    }
    if (sub.includes('APERTUR')) {
      return 'Se reconoce el inconveniente presentado en la apertura del CDT; se propone verificar el débito y el estado de formalización para culminar el trámite o gestionar la devolución correspondiente.';
    }
    return 'Se acusa recibo de su consulta sobre la liquidación de rendimientos del CDT; se propone realizar la revisión del cálculo de intereses pactados frente a los liquidados e informar el detalle.';
  }

  // 3.3 CUOTAS DE MANEJO
  if (cat.includes('CUOTA DE MANEJO') || cat.includes('CUOTAS DE MANEJO')) {
    if (sub.includes('CANCEL') || sub.includes('POSTERIOR') || sub.includes('SIN USO')) {
      return 'Se atiende su reclamación por cobro de cuota de manejo posterior a la cancelación o inactividad del producto; se propone validar el estado de cierre y revisar la procedencia del ajuste de los cargos facturados.';
    }
    if (sub.includes('EXONERAC') || sub.includes('BENEFICIO')) {
      return 'Se atiende su solicitud referente al beneficio de exoneración de cuota de manejo; se propone verificar las condiciones comerciales acordadas para validar la aplicación de la exoneración.';
    }
    if (sub.includes('DUPLICAD')) {
      return 'Se acusa recibo de su reporte por cobro duplicado de cuota de manejo; se propone revisar los movimientos del periodo y gestionar la corrección del cobro reiterado si procede.';
    }
    if (sub.includes('DEVOL') || sub.includes('REVERSION')) {
      return 'Se acusa recibo de su solicitud de devolución de cuota de manejo; se propone validar los cobros facturados en su extracto y someter a estudio la viabilidad del reintegro.';
    }
    return 'Se acusa recibo de su inconformidad con el cobro de cuota de manejo facturado; se propone revisar las tarifas vigentes del producto y brindar una explicación detallada de los cargos aplicados.';
  }

  // 3.4 HONORARIOS Y GASTOS DE COBRANZA
  if (cat.includes('HONORARIO') || cat.includes('COBRANZA')) {
    if (sub.includes('NO ESTABA EN MORA') || sub.includes('AL DIA')) {
      return 'Se acusa recibo de su inconformidad con el cobro de gastos de cobranza; se propone validar las fechas de pago y el estado de la obligación para verificar la procedencia del cargo.';
    }
    if (sub.includes('DESPUES DEL PAGO')) {
      return 'Se atiende su reclamo por cobros de cobranza posteriores al pago de la obligación; se propone conciliar la fecha de aplicación del pago y evaluar el ajuste de los cobros generados.';
    }
    if (sub.includes('SOPORTE') || sub.includes('INFORMAC')) {
      return 'Se atiende su solicitud de soportes sobre cobros de cobranza; se propone requerir a la casa de cobranza el detalle de las gestiones efectuadas para remitirlo al cliente.';
    }
    return 'Se acusa recibo de su requerimiento sobre cobros de gestión de cobranza; se propone revisar las gestiones registradas y la tarifa aplicada para suministrar la aclaración correspondiente.';
  }

  // 3.5 CRÉDITOS / CARTERA / CONDICIONES
  if (cat.includes('CREDITO') || cat.includes('CARTERA') || cat.includes('CONDICION')) {
    if (sub.includes('PLAN DE PAGOS')) {
      return 'Se acusa recibo de su solicitud sobre el plan de pagos de su crédito; se propone remitir la tabla de amortización actualizada y la explicación del valor de sus cuotas.';
    }
    if (sub.includes('AUMENTO DE CUOTA')) {
      return 'Se atiende su consulta sobre la variación en el valor de su cuota; se propone revisar la composición de intereses, seguros y capital para explicar el ajuste presentado.';
    }
    if (sub.includes('FRECH')) {
      return 'Se atiende su requerimiento sobre el beneficio del subsidio FRECH; se propone verificar el estado de cobertura del crédito con la entidad administradora y brindar la información al cliente.';
    }
    if (sub.includes('ENDOSO')) {
      return 'Se atiende su trámite de endoso de póliza para su crédito; se propone revisar el cumplimiento de los requisitos de la aseguradora para formalizar la aceptación del endoso.';
    }
    if (sub.includes('REVERSION') || sub.includes('REAPLICAC')) {
      return 'Se atiende su solicitud de revisión y reaplicación de pagos en su crédito; se propone conciliar los abonos registrados y ajustar la imputación a capital e intereses si corresponde.';
    }
    if (sub.includes('CAMBIO DE FECHA')) {
      return 'Se acusa recibo de su solicitud de cambio de fecha de pago; se propone orientar al cliente sobre las alternativas y condiciones para modificar la fecha de corte de su obligación.';
    }
    return 'Se atiende su solicitud de revisión sobre las condiciones pactadas en su producto de crédito; se propone validar las condiciones comerciales suscritas y emitir la respuesta explicativa.';
  }

  // 3.6 PSE
  if (cat.includes('PSE')) {
    if (sub.includes('ERROR') || sub.includes('FALLA')) {
      return 'Se atiende su reporte por transacción rechazada o fallida a través de PSE; se propone validar el estado del débito con la entidad financiera de origen y la pasarela de pagos.';
    }
    return 'Se atiende su consulta sobre el comprobante de pago por PSE; se propone suministrar el soporte y verificar la acreditación de la transacción en el comercio destino.';
  }

  // 3.7 GMF (4x1000)
  if (cat.includes('GMF') || cat.includes('4X1000')) {
    if (sub.includes('DESMARCA')) {
      return 'Se atiende su solicitud de desmarcación del gravamen a los movimientos financieros; se propone verificar los requisitos normativos y el estado de la cuenta para tramitar la desmarcación.';
    }
    if (sub.includes('MARCA')) {
      return 'Se atiende su solicitud de marcación de cuenta exenta de 4x1000; se propone validar que el cliente no posea otra cuenta exenta activa y aplicar la exoneración según la ley.';
    }
    return 'Se atiende su consulta sobre cobros del gravamen a los movimientos financieros; se propone revisar los movimientos débitos gravados y remitir la explicación de las tarifas legales.';
  }

  // 3.8 SEGUROS
  if (cat.includes('SEGURO') || cat.includes('POLIZA')) {
    if (sub.includes('CANCEL')) {
      return 'Se acusa recibo de su solicitud de cancelación de póliza de seguro; se propone remitir el trámite a la aseguradora para gestionar la baja y evaluar la procedencia de devolución de primas no devengadas.';
    }
    return 'Se atiende su requerimiento sobre los cobros de seguros asociados a su producto; se propone validar las condiciones de suscripción de la póliza y emitir la aclaración correspondiente.';
  }

  // 3.85 PAGOS / ABONOS (verificaciones por canal y producto sin afirmar validaciones no realizadas ni asumir recepción)
  if (cat.includes('PAGOS') || cat.includes('ABONOS')) {
    const payCtxResp = analyzePaymentContext(desc, '', producto);
    const canalTxt = payCtxResp.canal !== 'No especificado' ? ` a través de ${payCtxResp.canal.toLowerCase()}` : '';
    if (sub.includes('DEBITOS AUTOMATICOS')) {
      return `Se acusa recibo de su requerimiento sobre el débito automático${prodLabel}; se propone verificar el estado de la inscripción, los débitos programados y gestionar la activación, cancelación o ajuste según corresponda.`;
    }
    if (sub.includes('RECAUDOS')) {
      return `Se atiende su reporte sobre el pago de convenio o servicio${canalTxt}; se propone verificar el soporte de la transacción en el canal de recaudo y confirmar su acreditación ante la entidad convenida.`;
    }
    if (payCtxResp.canal === 'Descuento de nómina') {
      return `Se acusa recibo de su reporte sobre el descuento de nómina manifestado${prodLabel}; se propone validar con el área de recaudos de libranza si los recursos fueron remitidos por el empleador y verificar su aplicación en la obligación.`;
    }
    if (payCtxResp.esPagoParcial) {
      return `Se atiende su reporte sobre la diferencia entre el valor pagado y el aplicado${prodLabel}${canalTxt}; se propone conciliar el soporte del pago frente a los movimientos registrados y verificar la aplicación del saldo pendiente.`;
    }
    if (payCtxResp.esPagoReversadoInesperado) {
      return `Se acusa recibo de su reporte sobre el pago reversado${prodLabel}${canalTxt}; se propone verificar el motivo operativo de la reversión en el canal de origen y validar la procedencia de su aplicación en la obligación.`;
    }
    return `Se acusa recibo de su reporte sobre el pago manifestado${prodLabel}${canalTxt}; se propone verificar la recepción de los recursos según el canal y soporte informado y validar su correcta aplicación en el saldo del producto.`;
  }

  // 3.9 TARJETAS DE CRÉDITO
  if (cat.includes('TARJETA')) {
    return `Se atiende la reclamación del cliente sobre su tarjeta de crédito respecto a ${problema || subcat.toLowerCase()}; se propone revisar los movimientos y condiciones del producto para emitir la orientación oportuna.`;
  }

  // 3.10 General fallback with sufficient information
  return `Se acusa recibo de su requerimiento sobre ${problema || subcat.toLowerCase()}${prodLabel}; se propone validar los antecedentes en los sistemas internos y emitir respuesta orientativa al cliente.`;
}

/**
 * Builds the canonical PQRSAnalysis object preserving simple, unbloated fields.
 */
export function buildPQRSAnalysis(
  record: PQRInputRecord,
  result?: PQRClassificationResult
): PQRSAnalysis {
  // Validate consistency independently before final build
  const validated = validateClassificationConsistency(record, result);
  const crmPrep = preprocessCrmDescription(record.descripcion_original || '');

  const shortSummary = truncateWords(
    validated.resumen_requerimiento || crmPrep.cleanedText || record.descripcion_original || '',
    20
  );
  const catPrincipal = validated.categoria_principal;
  const subcat = validated.subcategoria;

  // PROTOCOLO PASO 4b: Normalización única de producto (usa "CRÉDITO / CARTERA", nunca "CRÉDITOS / CARTERA")
  const productoNormalizado = normalizeProductName(
    validated.producto_detectado || crmPrep.checkedProduct || record.producto_original
  );

  // PROTOCOLO PASO 5: Calibración de confianza y revisión humana
  const conflictCheck = detectConflictingCategories(
    crmPrep.cleanedText,
    catPrincipal,
    subcat,
    crmPrep.confirmedRecognitionByCheckbox
  );
  const isAttachmentOnly = isAttachmentWithoutContext(record.descripcion_original || '');
  const forceLowConfidenceAndReview =
    catPrincipal === 'REVISIÓN HUMANA' ||
    catPrincipal === 'INFORMACIÓN INSUFICIENTE' ||
    subcat === 'INFORMACIÓN INSUFICIENTE' ||
    catPrincipal === 'OTRAS' ||
    conflictCheck.hasConflict ||
    isAttachmentOnly;

  let conf = Math.min(100, Math.max(0, validated.confianza));
  if (forceLowConfidenceAndReview) {
    conf = Math.min(conf, 45);
  } else {
    // Solo asigna CONFIANZA = "ALTO" (>= 85) cuando el producto (si la categoría depende de él), el hecho y la petición coincidan sin contradicciones
    const isProductIndependentCategory =
      catPrincipal === 'FRAUDES' ||
      catPrincipal === 'SERVICIO / ATENCIÓN' ||
      catPrincipal === 'INFORMACIÓN Y DOCUMENTOS' ||
      catPrincipal === 'CANALES DIGITALES' ||
      catPrincipal === 'ACTUALIZACIÓN DE DATOS' ||
      catPrincipal === 'EMBARGOS' ||
      catPrincipal === 'PSE';
    const hasMissingProductOrContradiction =
      (!isProductIndependentCategory && productoNormalizado === 'NO ESPECIFICADO') ||
      validated.existe_inconsistencia === 'SI' ||
      validated.requiere_revision_humana;
    if (hasMissingProductOrContradiction && conf >= 85) {
      conf = 78; // MEDIO
    }
  }

  const isHumanReviewBase =
    forceLowConfidenceAndReview ||
    validated.requiere_revision_humana ||
    conf < 70;

  const tipoCasoNormalizado =
    normalizeTipoCaso(validated.tipo_caso ?? result?.tipo_caso) ??
    (isHumanReviewBase
      ? undefined
      : inferTipoCasoSFC(record, {
          categoria: catPrincipal,
          categoria_principal: catPrincipal,
          subcategoria: subcat,
          confianza: conf,
          requiere_revision: isHumanReviewBase,
          requiere_revision_humana: isHumanReviewBase ? 'SI' : 'NO'
        }));

  const isHumanReview = isHumanReviewBase || !tipoCasoNormalizado;

  // PROTOCOLO PASO 4a: Extracción real de evidencia limpia (sin encabezados CRM ni cortes a mitad de palabra)
  const cleanEvidenceSnippet = extractCleanEvidence(record.descripcion_original || '', 180);
  const coreEvidence = extractCoreEvidence(record.descripcion_original || '', crmPrep.cleanedText);
  const rawValidatedEv = String(validated.evidencia_textual || '').trim();
  const validatedEvLooksLikeCrmHeader =
    /producto\s+asociado\s+a\s+la\s+radicaci[oó]n|detalle\s+de\s+tu\s+solicitud|nombre\s+(?:de\s+)?perfil\s+social|seguidores\s*:|datos\s+de\s+contacto|\/\/[a-z0-9._-]{2,}|[0-9a-f]{8}-[0-9a-f]{4}-|\(\s*\)/i.test(
      rawValidatedEv
    );
  const evidenciaFinal =
    catPrincipal === 'OTRAS' && !crmPrep.hadCrmNoise && crmPrep.cleanedText.length > 0
      ? crmPrep.cleanedText
      : crmPrep.hadCrmNoise || validatedEvLooksLikeCrmHeader || !rawValidatedEv
        ? cleanEvidenceSnippet || coreEvidence
        : rawValidatedEv;

  const motivoRevisionFinal =
    conflictCheck.reason ||
    validated.motivo_de_revision ||
    (catPrincipal === 'OTRAS'
      ? 'Fuera de catálogo: expediente clasificado en OTRAS / CASOS ATÍPICOS.'
      : !tipoCasoNormalizado && !isHumanReviewBase
        ? 'Tipo de caso pendiente de confirmación manual.'
        : undefined);

  const motivoRevisionEstandarFinal: MotivoRevisionEstandar | undefined = isHumanReview
    ? ((validated.motivo_revision_estandar ||
        getMotivoRevision(
          {
            categoria: catPrincipal,
            categoria_principal: catPrincipal,
            subcategoria: subcat,
            confianza: conf,
            requiere_revision: isHumanReview,
            requiere_revision_humana: 'SI',
            motivo_de_revision: motivoRevisionFinal,
            tipo_caso: tipoCasoNormalizado
          },
          record
        )) || 'Baja confianza')
    : undefined;

  const propuestaRespuesta =
    validated.propuesta_respuesta ||
    generatePropuestaRespuesta(
      crmPrep.cleanedText || record.descripcion_original,
      catPrincipal,
      subcat,
      productoNormalizado,
      validated.problema_principal || shortSummary,
      isHumanReview,
      validated.existe_inconsistencia === 'SI' || conflictCheck.hasConflict
    );

  return {
    numero_expediente: record.numero_expediente,
    categoria: catPrincipal,
    categoria_principal: catPrincipal,
    subcategoria: subcat,
    tipo_caso: tipoCasoNormalizado,
    categoria_ia: catPrincipal,
    subcategoria_ia: subcat,
    resumen_requerimiento: shortSummary,
    intencion_cliente: validated.intencion_cliente || shortSummary,
    confianza: conf,
    requiere_revision_humana: isHumanReview ? 'SI' : 'NO',
    requiere_revision: isHumanReview,
    motivo_de_revision: motivoRevisionFinal,
    ...(motivoRevisionEstandarFinal ? { motivo_revision_estandar: motivoRevisionEstandarFinal } : {}),
    existe_inconsistencia:
      validated.existe_inconsistencia === 'SI' || conflictCheck.hasConflict ? 'SI' : 'NO',
    posible_inconsistencia: validated.existe_inconsistencia === 'SI' || conflictCheck.hasConflict,
    motivo_inconsistencia: validated.motivo_inconsistencia || conflictCheck.reason,
    producto: productoNormalizado,
    producto_detectado: productoNormalizado,
    problema_principal: validated.problema_principal || shortSummary,
    solicitud_cliente: validated.solicitud_cliente || validated.intencion_cliente || shortSummary,
    evidencia_textual: evidenciaFinal,
    evidencia_clasificacion: evidenciaFinal,
    tipo_pqr: catPrincipal === 'INFORMACIÓN Y DOCUMENTOS' ? 'PETICIÓN' : catPrincipal === 'SERVICIO / ATENCIÓN' ? 'QUEJA' : 'RECLAMO',
    motivo: catPrincipal,
    submotivo: subcat,
    tema_principal: catPrincipal,
    subtema: subcat,
    que_solicita_exactamente: validated.solicitud_cliente || shortSummary,
    hechos_principales: (crmPrep.cleanedText || record.descripcion_original || '').slice(0, 160).replace(/[\r\n]+/g, ' ').trim(),
    sustento_clasificacion: `Clasificado bajo ${catPrincipal} > ${subcat} con producto ${productoNormalizado}.`,
    resumen_normalizado: shortSummary,
    justificacion: `Agrupado bajo ${catPrincipal} > ${subcat} con base en la evidencia textual y reglas de negocio.`,
    nivel_confianza: conf >= 85 ? 'Alta' : conf >= 70 ? 'Media' : 'Baja',
    propuesta_respuesta: propuestaRespuesta,
    modelo_ia: 'gemini-4-hydrogen',
    version_prompt: 'v5.2.0-iris-reduccion-revision-humana',
    fecha_analisis: new Date().toISOString(),
    estado_revision: 'PENDIENTE',
    etiquetas_informativas: getInformationalTags(record.descripcion_original),
    ...(result?.origen_clasificacion ? { origen_clasificacion: result.origen_clasificacion } : {}),
    ...(catPrincipal === 'OTRAS'
      ? {
          motivo_permanencia_otras:
            validated.motivo_permanencia_otras ||
            result?.motivo_permanencia_otras ||
            result?.segunda_validacion_otras?.motivo_permanencia_otras ||
            buildConcreteOtrasReason(crmPrep.cleanedText || record.descripcion_original, productoNormalizado).motivo
        }
      : {}),
    ...(result?.segunda_validacion_otras ? { segunda_validacion_otras: result.segunda_validacion_otras } : {})
  };
}

/**
 * Global consolidation step:
 * Audits the full list of classified records to ensure homogeneous naming.
 */
export function consolidateBatchClassifications(analyses: PQRSAnalysis[]): PQRSAnalysis[] {
  return analyses.map(item => {
    const rawCat = item.categoria || item.categoria_principal || '';
    const rawSub = item.subcategoria || '';

    // Normalize synonymous category names
    const normalized = normalizeCategoryName(`${rawCat} ${rawSub}`);
    if (normalized.categoria_principal !== rawCat || normalized.subcategoria !== rawSub) {
      return {
        ...item,
        categoria: normalized.categoria_principal,
        categoria_principal: normalized.categoria_principal,
        subcategoria: normalized.subcategoria,
        motivo: normalized.categoria_principal,
        submotivo: normalized.subcategoria,
        tema_principal: normalized.categoria_principal,
        subtema: normalized.subcategoria
      };
    }

    return item;
  });
}
