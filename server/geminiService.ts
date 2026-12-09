import { GoogleGenAI, Type, ThinkingLevel } from '@google/genai';
import {
  BatchTelemetryMetrics,
  GeminiStageUsage,
  PQRSAnalysis,
  SegundaValidacionOtrasInfo
} from '../src/types';
import { hashText } from '../src/services/textNormalizer';
import { getCatalogSummary, validateCatalogPair } from '../src/services/catalog';
import {
  buildConcreteOtrasReason,
  classifyPQRDeterministic,
  buildPQRSAnalysis,
  consolidateBatchClassifications,
  cumpleReglaBReversionCartera,
  esTarjetaCredito,
  extractCoreEvidence,
  hasExplicitClassificationRule,
  normalizeCategoryName,
  normalizeProductName,
  preprocessCrmDescription
} from '../src/services/classifierEngine';
import { createEmptyBatchTelemetry } from '../src/services/qualityMetricsService';

const GEMINI_TEXT_MODEL = 'gemini-4-hydrogen';
const GEMINI_EMBEDDING_MODEL = 'gemini-embedding-2';
const GEMINI_TIMEOUT_MS = 60000;
const GEMINI_MAX_RETRIES = 2;
const SECOND_PASS_BATCH_SIZE = 8;
const CACHE_SCHEMA_VERSION = 'v14-bdb-protocolo-lectura-obligatoria';

let aiInstance: GoogleGenAI | null = null;

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY no está configurada en el servidor.');
  }
  if (!aiInstance) {
    aiInstance = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build'
        }
      }
    });
  }
  return aiInstance;
}

// In-memory cache for analyzed descriptions (includes tipo_caso and second-pass OTRAS outcome)
const analysisCache = new Map<string, PQRSAnalysis>();
const embeddingCache = new Map<string, number[]>();

export function clearAnalysisCacheForTests(): void {
  analysisCache.clear();
}

export type BatchInputRecord = {
  numero_expediente: string;
  resumen_original: string;
  descripcion_original: string;
  submotivo_original?: string;
  producto_original?: string;
  fecha_radicacion?: string;
  fecha_compromiso?: string;
  hash_descripcion?: string;
  columnas_adicionales?: Record<string, any>;
};

export type GenerateContentFn = (params: any) => Promise<{
  text?: string;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    totalTokenCount?: number;
  };
}>;

export interface AnalyzeBatchOptions {
  /** Optional custom model invocation used only in automated tests to verify selective pass-2 & quota fallback */
  generateContentFn?: GenerateContentFn;
  /** Skip in-memory cache (optional, useful in isolated test runs) */
  bypassCache?: boolean;
  /** Optional override for second-pass batch chunk size */
  secondPassBatchSize?: number;
}

export interface AnalyzeBatchWithMetricsResult {
  analyses: PQRSAnalysis[];
  telemetry: BatchTelemetryMetrics;
}

function buildRecordCacheKey(rec: BatchInputRecord): string {
  const contextKey = `${CACHE_SCHEMA_VERSION}|${rec.descripcion_original || ''}|${rec.submotivo_original || ''}|${rec.resumen_original || ''}|${rec.producto_original || ''}`;
  return hashText(contextKey);
}

function recordUsageMetadata(
  telemetry: BatchTelemetryMetrics,
  stage: keyof BatchTelemetryMetrics['por_etapa'],
  recordsSent: number,
  response: any
): void {
  const stageBucket: GeminiStageUsage = telemetry.por_etapa[stage];
  stageBucket.llamadas += 1;
  stageBucket.expedientes_enviados += recordsSent;

  telemetry.llamadas_gemini_total += 1;
  if (stage === 'clasificacion_inicial') telemetry.llamadas_clasificacion_inicial += 1;
  if (stage === 'tipo_caso') telemetry.llamadas_tipo_caso += 1;
  if (stage === 'segunda_validacion_otras') telemetry.llamadas_segunda_validacion_otras += 1;

  const meta = response?.usageMetadata;
  if (meta && typeof meta === 'object') {
    const promptTokens = Number(meta.promptTokenCount || 0);
    const candidatesTokens = Number(meta.candidatesTokenCount || 0);
    const totalTokens = Number(meta.totalTokenCount || promptTokens + candidatesTokens);

    if (promptTokens > 0 || candidatesTokens > 0 || totalTokens > 0) {
      stageBucket.prompt_tokens += promptTokens;
      stageBucket.candidates_tokens += candidatesTokens;
      stageBucket.total_tokens += totalTokens;

      telemetry.tokens.disponible = true;
      telemetry.tokens.prompt_tokens += promptTokens;
      telemetry.tokens.candidates_tokens += candidatesTokens;
      telemetry.tokens.total_tokens += totalTokens;
    }
  }
}

function hasExplicitCDTMention(descripcion: string): boolean {
  const lowerDesc = String(descripcion || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  return (
    /\bcdt\b/i.test(lowerDesc) ||
    /\bcdts\b/i.test(lowerDesc) ||
    /\bc\.d\.t\b/i.test(lowerDesc) ||
    lowerDesc.includes('certificado de deposito') ||
    lowerDesc.includes('certificado a termino') ||
    lowerDesc.includes('deposito a termino') ||
    lowerDesc.includes('inversion cdt') ||
    lowerDesc.includes('deceval')
  );
}

function isTransientGeminiError(err: any): boolean {
  const status = Number(err?.status ?? err?.code ?? err?.error?.code ?? 0);
  if (status === 500 || status === 502 || status === 503 || status === 504) {
    return true;
  }
  const msg = String(err?.message || err || '').toLowerCase();
  if (
    msg.includes('resource_exhausted') ||
    msg.includes('quota') ||
    msg.includes('permission_denied') ||
    msg.includes('api_key_invalid') ||
    msg.includes('not_found') ||
    msg.includes('429') ||
    msg.includes('403') ||
    msg.includes('401') ||
    msg.includes('400')
  ) {
    return false;
  }
  return (
    msg.includes('timeout en ') ||
    msg.includes('unavailable') ||
    msg.includes('high demand') ||
    msg.includes('overloaded') ||
    msg.includes('deadline_exceeded') ||
    msg.includes('temporarily unavailable') ||
    msg.includes('etimedout') ||
    msg.includes('econnreset') ||
    msg.includes('fetch failed') ||
    msg.includes('"code":503') ||
    msg.includes('"code":500')
  );
}

function extractReadableGeminiError(err: any): string {
  const raw = String(err?.message || err || 'Error desconocido en Gemini').trim();
  try {
    const parsed = JSON.parse(raw);
    if (parsed?.error?.message) {
      const codePrefix = parsed.error.code ? `[${parsed.error.code}] ` : '';
      return `${codePrefix}${parsed.error.message}`;
    }
  } catch {
    // Keep raw message if not JSON
  }
  return raw;
}

async function invokeGenerateContent(
  generateFn: GenerateContentFn,
  params: any,
  timeoutLabel: string,
  opts?: { timeoutMs?: number; maxRetries?: number }
): Promise<any> {
  const timeoutMs = opts?.timeoutMs ?? GEMINI_TIMEOUT_MS;
  const maxRetries = opts?.maxRetries ?? GEMINI_MAX_RETRIES;
  let lastError: any;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const apiCall = Promise.resolve().then(() => generateFn(params));
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Timeout en ${timeoutLabel} (${Math.round(timeoutMs / 1000)}s)`)),
          timeoutMs
        );
      });
      return await Promise.race([apiCall, timeoutPromise]);
    } catch (err: any) {
      lastError = err;
      const shouldRetry = attempt < maxRetries && isTransientGeminiError(err);
      if (!shouldRetry) {
        throw err;
      }
      const backoffMs = 1000 * Math.pow(2, attempt) + Math.floor(Math.random() * 400);
      console.warn(
        `[IRIS] Reintento ${attempt + 1}/${maxRetries} en ${timeoutLabel} tras error transitorio: ${err?.message || err}`
      );
      await new Promise(resolve => setTimeout(resolve, backoffMs));
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }

  throw lastError;
}

interface SecondPassCandidate {
  originalIdx: number;
  hash: string;
  rec: BatchInputRecord;
  initialAnalysis: PQRSAnalysis;
}

/**
 * Selective second-pass semantic validation executed EXCLUSIVELY for records
 * that remained in category "OTRAS" after the initial classification.
 *
 * - Reuses description, context, catalog, and first-pass analysis in memory.
 * - Processes candidates in bounded batches to optimize token/call usage.
 * - Never forces a category just to reduce OTRAS.
 * - On Gemini quota/availability errors, preserves the initial OTRAS result
 *   without interrupting batch processing and records detailed traceability.
 */
async function runSecondValidationForOtras(
  generateFn: GenerateContentFn,
  candidates: SecondPassCandidate[],
  activeCatalogSummary: string,
  telemetry: BatchTelemetryMetrics,
  results: PQRSAnalysis[],
  bypassCache: boolean,
  chunkSize: number = SECOND_PASS_BATCH_SIZE
): Promise<void> {
  if (candidates.length === 0) return;

  const effectiveChunkSize = Math.max(1, chunkSize);

  for (let start = 0; start < candidates.length; start += effectiveChunkSize) {
    const chunk = candidates.slice(start, start + effectiveChunkSize);

    const formattedOtrasCases = chunk.map(item => {
      const prep = preprocessCrmDescription(item.rec.descripcion_original || '');
      return {
        expediente: String(item.rec.numero_expediente),
        DESC_DETALLADA: prep.cleanedText || String(item.rec.descripcion_original || ''),
        ...(prep.checkedProduct ? { PRODUCTO_MARCADO_PLANTILLA: prep.checkedProduct } : {}),
        SUBMOTIVO_CONTEXTO: String(item.rec.submotivo_original || item.rec.resumen_original || 'No provisto'),
        NOMBRE_PRODUCTO_CONTEXTO: normalizeProductName(
          prep.checkedProduct || item.rec.producto_original || 'No provisto'
        ),
        ANALISIS_INICIAL_REUTILIZADO: {
          categoria_inicial: item.initialAnalysis.categoria_principal || item.initialAnalysis.categoria,
          subcategoria_inicial: item.initialAnalysis.subcategoria,
          producto_detectado: normalizeProductName(
            item.initialAnalysis.producto_detectado || 'NO ESPECIFICADO'
          ),
          problema_principal: item.initialAnalysis.problema_principal || '',
          solicitud_cliente: item.initialAnalysis.solicitud_cliente || '',
          evidencia_textual: item.initialAnalysis.evidencia_textual || '',
          confianza: item.initialAnalysis.confianza
        }
      };
    });

    const secondPassPrompt = `
# SEGUNDA VALIDACIÓN SEMÁNTICA SELECTIVA EXCLUSIVA PARA CASOS "OTRAS" – IRIS (BANCO DE BOGOTÁ)

Eres un analista senior experto en PQRS bancarias. Recibes ÚNICAMENTE expedientes que en la primera etapa quedaron clasificados en "OTRAS".
Tu objetivo es determinar con rigor semántico —comprendiendo el contexto y la intención real del cliente, NO buscando palabras literales— si cada expediente realmente corresponde a una categoría y subcategoría válida del catálogo vigente o si debe permanecer en "OTRAS".

### PROTOCOLO DE LECTURA OBLIGATORIA (EJECUTAR EN ORDEN)
1. LIMPIEZA DE RUIDO CRM: ignora encabezados ("Producto asociado a la radicación", "Nombre perfil social", "Seguidores", "Impacto", "Datos de contacto"), correos, teléfonos, direcciones, UUIDs y firmas de asesores (ej. //aflor19). Si el texto útil es vacío, dice "Descripción" o tiene < 20 caracteres útiles -> REVISIÓN HUMANA > INFORMACIÓN INSUFICIENTE (confianza < 50).
2. PLANTILLAS CON CASILLAS: en listas con paréntesis/corchetes (ej. "Tarjeta de Crédito ( X) Cta. Ahorros ( )"), lee ÚNICAMENTE la opción marcada con "X"/"x". PROHIBIDO asignar producto o categoría por una casilla vacía "( )" o marcada en "NO (X)".
3. SIN SUBCADENAS NI PALABRAS AISLADAS:
   - Palabras completas y contexto ("autorizado", "autorización", "automático" NUNCA significan "CRÉDITO DE VEHÍCULO").
   - FRAUDES solo si el cliente afirma sufrir una operación/débito/producto NO autorizado o suplantado; NO es fraude si "desconoce" se refiere a mora, cobro administrativo o respuesta previa, ni si pide desbloqueo tras confirmar que SÍ reconoció la operación.
   - Si "migración" o "integración" es solo antecedente histórico y el cliente pide extractos, certificados o pagos, clasifica por la solicitud concreta (ej. INFORMACIÓN Y DOCUMENTOS), NO por CONDICIONES DESPUÉS DE MIGRACIÓN.
   - Inconformidad con respuesta anterior ("no está de acuerdo", "radicado anterior", "expediente SAC") o queja contra asesor: clasifica por el motivo de fondo (si aparece entre paréntesis o contexto) o en SERVICIO / ATENCIÓN; NUNCA en OTRAS ni en CANALES DIGITALES.
4. EVIDENCIA Y NORMALIZACIÓN DE PRODUCTO:
   - evidencia_textual: 1 a 2 oraciones textuales del núcleo de la solicitud (qué pasó + qué pide), SIN encabezados ni ruido CRM.
   - producto_detectado: normaliza siempre al nombre único del catálogo ("CRÉDITO / CARTERA" en singular, "TARJETA DE CRÉDITO" para "TC", "CUENTA DE AHORROS" para "CTA AHORROS").
5. CONFIANZA: conserva BAJO (< 55) y revisión humana si hay conflicto entre categorías, solo adjunto/derecho de petición sin explicar el fondo o si se conserva en OTRAS.

### REGLAS OBLIGATORIAS ANTES DE CONSERVAR "OTRAS"
Comprueba sistemáticamente para cada expediente:
1. ¿El problema descrito ya existe en alguna categoría del catálogo vigente?
2. ¿El cliente está describiendo una situación bancaria conocida con lenguaje cotidiano, coloquial, indirecto o con errores ortográficos?
3. ¿Es posible identificar el producto involucrado a partir de la descripción completa aunque el resumen original sea impreciso?
4. ¿Existe una subcategoría válida que corresponda al motivo principal del cliente (especialmente si menciona varios temas: prioriza siempre el problema principal o solicitud central)?
5. ¿La descripción contiene hechos suficientes para sustentar la clasificación SIN inventar información?

### REGLAS ESTRICTAS PARA NO FORZAR CLASIFICACIONES
PROHIBIDO forzar una categoría solamente para reducir el porcentaje de OTRAS.
DEBE conservarse "OTRAS" (decision: "CONSERVAR_OTRAS") cuando:
- No existe ninguna categoría del catálogo vigente que represente razonablemente el problema.
- La descripción es insuficiente, contradictoria o demasiado ambigua para determinar el motivo real.
- No se puede identificar razonablemente qué ocurrió ni qué espera el cliente.
- Elegir una categoría alternativa requeriría inventar hechos o asumir información ausente.

### INTEGRIDAD DEL CATÁLOGO Y REGLAS ESPECIALES VIGENTES
- NO inventes, renombres ni fusiones categorías o subcategorías. Usa EXCLUSIVAMENTE combinaciones padre-hijo exactas del catálogo vigente.
- La descripción completa del cliente (DESC_DETALLADA) prevalece siempre sobre un resumen o submotivo impreciso.
- Respeta todas las reglas especiales vigentes:
  * CDT solo cuando el expediente mencione explícitamente CDT / certificado de depósito a término / Deceval (la palabra "cuenta" nunca es CDT).
  * CUOTAS DE MANEJO solo para cuota de manejo/administración de tarjetas o cuentas (nunca cuotas de crédito/cartera).
  * EMBARGOS solo ante medida cautelar judicial real (nunca por la conjunción "sin embargo").
  * Cancelación/cierre de tarjeta de crédito o producto -> PRODUCTOS > CANCELACIÓN DE PRODUCTOS (no CONDICIONES).
  * Las menciones a Itaú no son categoría ni producto; clasifica bajo el catálogo vigente del Banco de Bogotá.
- Reutiliza del bloque ANALISIS_INICIAL_REUTILIZADO los datos que ya sean correctos (producto, evidencia) cuando no requieran corrección.
- REGLA PRIORITARIA DE PRODUCTO (CRÉDITO/CARTERA vs. TARJETA DE CRÉDITO): identifica primero si el cliente habla de TARJETA DE CRÉDITO (tarjeta, TC, cupo, pago/compras/extracto/deuda de tarjeta) o de CRÉDITO/CARTERA (consumo, vivienda, vehículo, leasing, libranza). NUNCA recuperes un caso de TARJETA DE CRÉDITO hacia CRÉDITOS / CARTERA (y nunca hacia CRÉDITOS / CARTERA > REVERSIÓN).
- CRITERIO ESTRICTO DE REVERSIÓN (CRÉDITOS / CARTERA): solo asigna CRÉDITOS / CARTERA > REVERSIÓN cuando el cliente solicite expresamente reversar, anular o devolver a su cuenta un pago YA APLICADO a una obligación de cartera (nunca para TC, pagos no reflejados, rastreo, traslado entre obligaciones, pago duplicado sin pedir devolución, corrección de aplicación ni reliquidación/aclaración de saldo).
- NO redactes respuestas oficiales definitivas del banco; la propuesta de respuesta es únicamente una orientación interna breve para el analista.

### CATÁLOGO VIGENTE (ÚNICAS COMBINACIONES PERMITIDAS)
${activeCatalogSummary}

### TRAZABILIDAD OBLIGATORIA
- Si decision = "RECUPERAR": entrega categoria_principal y subcategoria exactas del catálogo vigente, evidencia_textual fiel tomada del núcleo de DESC_DETALLADA (1-2 oraciones sin ruido CRM), producto_detectado normalizado, problema_principal, solicitud_cliente, resumen_requerimiento (máx. 20 palabras) y resultado_validacion explicando por qué se recuperó.
- Si decision = "CONSERVAR_OTRAS": conserva categoria_principal = "OTRAS" y subcategoria = "CASOS ATÍPICOS", e indica de forma concreta (NUNCA genérica):
  * motivo_permanencia_otras: razón específica por la que permanece en OTRAS.
  * producto_detectado: producto identificable normalizado o "NO ESPECIFICADO".
  * problema_principal: problema central identificado en la descripción.
  * solicitud_cliente: qué solicita o espera el cliente.
  * evidencia_textual: 1-2 oraciones textuales del núcleo de DESC_DETALLADA (sin ruido CRM).
  * resultado_validacion: conclusión concreta de esta segunda validación.
  * motivo_revision_humana: justificación concreta por la que un analista humano debe revisarlo.

EXPEDIENTES EN OTRAS A REVALIDAR (JSON):
${JSON.stringify(formattedOtrasCases, null, 2)}
`;

    try {
      const response = await invokeGenerateContent(
        generateFn,
        {
          model: GEMINI_TEXT_MODEL,
          contents: secondPassPrompt,
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  expediente: { type: Type.STRING },
                  decision: {
                    type: Type.STRING,
                    enum: ['RECUPERAR', 'CONSERVAR_OTRAS'],
                    description: 'RECUPERAR si corresponde a una categoría válida del catálogo; CONSERVAR_OTRAS si debe mantenerse en OTRAS'
                  },
                  categoria_principal: { type: Type.STRING },
                  subcategoria: { type: Type.STRING },
                  producto_detectado: { type: Type.STRING },
                  problema_principal: { type: Type.STRING },
                  solicitud_cliente: { type: Type.STRING },
                  resumen_requerimiento: { type: Type.STRING },
                  evidencia_textual: { type: Type.STRING },
                  confianza: { type: Type.INTEGER },
                  motivo_permanencia_otras: { type: Type.STRING },
                  resultado_validacion: { type: Type.STRING },
                  motivo_revision_humana: { type: Type.STRING }
                },
                required: [
                  'expediente',
                  'decision',
                  'categoria_principal',
                  'subcategoria',
                  'problema_principal',
                  'solicitud_cliente',
                  'evidencia_textual',
                  'resultado_validacion'
                ]
              }
            }
          }
        },
        'segunda validación semántica OTRAS Gemini'
      );

      recordUsageMetadata(telemetry, 'segunda_validacion_otras', chunk.length, response);

      const parsedText = response.text ? response.text.trim() : '[]';
      const parsedArray = JSON.parse(parsedText);
      if (!Array.isArray(parsedArray)) {
        throw new Error('La segunda validación de Gemini no devolvió una lista JSON válida.');
      }

      const nowIso = new Date().toISOString();

      chunk.forEach((item, idx) => {
        const aiData =
          parsedArray.find(
            (p: any) =>
              String(p.expediente || p.numero_expediente) === String(item.rec.numero_expediente)
          ) || parsedArray[idx];

        const initial = item.initialAnalysis;
        const initialCat = initial.categoria_principal || initial.categoria || 'OTRAS';
        const initialSub = initial.subcategoria || 'CASOS ATÍPICOS';
        const decision = String(aiData?.decision || 'CONSERVAR_OTRAS').trim().toUpperCase();
        const rawCat = String(aiData?.categoria_principal || '').trim();
        const rawSub = String(aiData?.subcategoria || '').trim();

        const catalogCheck = validateCatalogPair(rawCat, rawSub);
        const cdtAllowed =
          catalogCheck.categoria !== 'CDT' || hasExplicitCDTMention(item.rec.descripcion_original);
        const tcCarteraAllowed =
          catalogCheck.categoria !== 'CRÉDITOS / CARTERA' ||
          !esTarjetaCredito(
            item.rec.descripcion_original,
            item.rec.submotivo_original || item.rec.resumen_original || '',
            String(aiData?.producto_detectado || item.rec.producto_original || '')
          );
        const reversionAllowed =
          !(catalogCheck.categoria === 'CRÉDITOS / CARTERA' && catalogCheck.subcategoria === 'REVERSIÓN') ||
          cumpleReglaBReversionCartera(
            item.rec.descripcion_original,
            item.rec.submotivo_original || item.rec.resumen_original || '',
            String(aiData?.producto_detectado || item.rec.producto_original || '')
          );

        const canRecover =
          decision === 'RECUPERAR' &&
          catalogCheck.valid &&
          catalogCheck.categoria !== 'OTRAS' &&
          cdtAllowed &&
          tcCarteraAllowed &&
          reversionAllowed;

        const coreEvidence = extractCoreEvidence(item.rec.descripcion_original);
        const rawAiEv = String(aiData?.evidencia_textual || '').trim();
        const aiEvHasNoise =
          /producto\s+asociado\s+a\s+la\s+radicaci[oó]n|nombre\s+perfil\s+social|datos\s+de\s+contacto|\b[0-9a-f]{8}-[0-9a-f]{4}-|\/\/[a-z0-9._-]{3,}/i.test(
            rawAiEv
          );
        const evidenciaFinal =
          (rawAiEv && !aiEvHasNoise ? rawAiEv : '') ||
          coreEvidence ||
          initial.evidencia_textual ||
          '';

        const productoFinal = normalizeProductName(
          String(aiData?.producto_detectado || '').trim() ||
            initial.producto_detectado ||
            item.rec.producto_original ||
            'NO ESPECIFICADO'
        );

        const problemaFinal =
          String(aiData?.problema_principal || '').trim() ||
          initial.problema_principal ||
          coreEvidence.slice(0, 100);

        const solicitudFinal =
          String(aiData?.solicitud_cliente || '').trim() ||
          initial.solicitud_cliente ||
          'Revisión del requerimiento expuesto por el cliente';

        const resumenFinal =
          String(aiData?.resumen_requerimiento || '').trim() ||
          initial.resumen_requerimiento ||
          `${catalogCheck.categoria}: ${coreEvidence.slice(0, 90)}`;

        if (canRecover) {
          const conf =
            typeof aiData?.confianza === 'number'
              ? Math.min(100, Math.max(0, aiData.confianza))
              : Math.max(82, initial.confianza || 82);
          const reqRev = catalogCheck.categoria === 'REVISIÓN HUMANA' || conf < 70;

          const segundaValidacionInfo: SegundaValidacionOtrasInfo = {
            ejecutada: true,
            estado: 'RECUPERADO',
            categoria_inicial: initialCat,
            subcategoria_inicial: initialSub,
            categoria_final: catalogCheck.categoria,
            subcategoria_final: catalogCheck.subcategoria,
            resultado_validacion:
              String(aiData?.resultado_validacion || '').trim() ||
              `Recuperado desde OTRAS hacia ${catalogCheck.categoria} > ${catalogCheck.subcategoria} con sustento en la descripción completa.`,
            evidencia_validacion: evidenciaFinal,
            motivo_revision_humana: reqRev
              ? String(aiData?.motivo_revision_humana || '').trim() ||
                'Requiere confirmación manual del analista.'
              : undefined,
            fecha_validacion: nowIso
          };

          const recoveredAnalysis = buildPQRSAnalysis(item.rec, {
            expediente: item.rec.numero_expediente,
            categoria_principal: catalogCheck.categoria,
            subcategoria: catalogCheck.subcategoria,
            resumen_requerimiento: resumenFinal,
            intencion_cliente: solicitudFinal,
            confianza: conf,
            requiere_revision_humana: reqRev,
            motivo_de_revision: segundaValidacionInfo.motivo_revision_humana,
            producto_detectado: productoFinal,
            problema_principal: problemaFinal,
            solicitud_cliente: solicitudFinal,
            evidencia_textual: evidenciaFinal,
            origen_clasificacion: 'RECUPERADO_SEGUNDA_VALIDACION',
            segunda_validacion_otras: segundaValidacionInfo
          });

          results[item.originalIdx] = {
            ...recoveredAnalysis,
            modelo_ia: GEMINI_TEXT_MODEL
          };

          if (!bypassCache) {
            analysisCache.set(item.hash, results[item.originalIdx]);
          }
        } else {
          // Confirmed OTRAS with full concrete internal traceability
          const motivoPermanencia =
            String(aiData?.motivo_permanencia_otras || '').trim() ||
            (decision === 'RECUPERAR' && !catalogCheck.valid
              ? `La categoría sugerida ("${rawCat} > ${rawSub}") no pertenece al catálogo vigente; se conserva en OTRAS sin forzar clasificación.`
              : 'La descripción no corresponde de forma sustentada a ninguna categoría operativa del catálogo vigente sin inventar información.');

          const resultadoValidacion =
            String(aiData?.resultado_validacion || '').trim() ||
            'Segunda validación semántica completada: se confirma permanencia en OTRAS por ausencia de categoría aplicable o información insuficiente.';

          const motivoRevision =
            String(aiData?.motivo_revision_humana || '').trim() ||
            `Confirmado en OTRAS tras segunda validación: ${motivoPermanencia}`;

          const segundaValidacionInfo: SegundaValidacionOtrasInfo = {
            ejecutada: true,
            estado: 'CONFIRMADO_OTRAS',
            categoria_inicial: initialCat,
            subcategoria_inicial: initialSub,
            categoria_final: 'OTRAS',
            subcategoria_final: 'CASOS ATÍPICOS',
            motivo_permanencia_otras: motivoPermanencia,
            resultado_validacion: resultadoValidacion,
            evidencia_validacion: evidenciaFinal,
            motivo_revision_humana: motivoRevision,
            fecha_validacion: nowIso
          };

          const confirmedOtras: PQRSAnalysis = {
            ...initial,
            categoria: 'OTRAS',
            categoria_principal: 'OTRAS',
            subcategoria: 'CASOS ATÍPICOS',
            categoria_ia: 'OTRAS',
            subcategoria_ia: 'CASOS ATÍPICOS',
            producto: productoFinal,
            producto_detectado: productoFinal,
            problema_principal: problemaFinal,
            solicitud_cliente: solicitudFinal,
            que_solicita_exactamente: solicitudFinal,
            evidencia_textual: evidenciaFinal,
            evidencia_clasificacion: evidenciaFinal,
            confianza: Math.min(initial.confianza || 45, 45),
            nivel_confianza: 'Baja',
            requiere_revision: true,
            requiere_revision_humana: 'SI',
            motivo_de_revision: motivoRevision,
            motivo_revision_estandar: 'Fuera de catálogo',
            motivo_permanencia_otras: motivoPermanencia,
            origen_clasificacion: 'CONFIRMADO_OTRAS',
            segunda_validacion_otras: segundaValidacionInfo,
            modelo_ia: GEMINI_TEXT_MODEL
          };

          results[item.originalIdx] = confirmedOtras;

          if (!bypassCache) {
            analysisCache.set(item.hash, confirmedOtras);
          }
        }
      });
    } catch (err: any) {
      // Resilient error handling: keep initial OTRAS results, never interrupt processing, never invent a category
      const errMsg = extractReadableGeminiError(err);
      telemetry.por_etapa.segunda_validacion_otras.errores += 1;
      telemetry.errores_segunda_validacion.push(
        `Segunda validación OTRAS (${chunk.length} exp.): ${errMsg}`
      );
      console.error('[IRIS] Error en segunda validación selectiva de OTRAS (se conserva resultado inicial):', errMsg);

      const nowIso = new Date().toISOString();

      chunk.forEach(item => {
        const initial = item.initialAnalysis;
        const initialCat = initial.categoria_principal || initial.categoria || 'OTRAS';
        const initialSub = initial.subcategoria || 'CASOS ATÍPICOS';
        const evidenciaFinal =
          initial.evidencia_textual || extractCoreEvidence(item.rec.descripcion_original);
        const motivoPermanencia =
          'Se conservó en OTRAS para validación manual del analista.';
        const motivoRevision =
          'Requiere validación humana: el expediente quedó en OTRAS para confirmación manual.';

        const segundaValidacionInfo: SegundaValidacionOtrasInfo = {
          ejecutada: true,
          estado: 'ERROR_CONSERVADO_OTRAS',
          categoria_inicial: initialCat,
          subcategoria_inicial: initialSub,
          categoria_final: initialCat,
          subcategoria_final: initialSub,
          motivo_permanencia_otras: motivoPermanencia,
          resultado_validacion:
            'Se conservó el resultado inicial en OTRAS para validación manual.',
          evidencia_validacion: evidenciaFinal,
          motivo_revision_humana: motivoRevision,
          error_api: errMsg,
          fecha_validacion: nowIso
        };

        results[item.originalIdx] = {
          ...initial,
          producto: normalizeProductName(initial.producto || initial.producto_detectado || 'NO ESPECIFICADO'),
          producto_detectado: normalizeProductName(initial.producto_detectado || initial.producto || 'NO ESPECIFICADO'),
          evidencia_textual: evidenciaFinal,
          evidencia_clasificacion: evidenciaFinal,
          confianza: Math.min(initial.confianza || 45, 45),
          nivel_confianza: 'Baja',
          requiere_revision: true,
          requiere_revision_humana: 'SI',
          motivo_de_revision: motivoRevision,
          motivo_revision_estandar: 'Fuera de catálogo',
          motivo_permanencia_otras: initial.motivo_permanencia_otras || motivoPermanencia,
          origen_clasificacion: 'CONFIRMADO_OTRAS',
          segunda_validacion_otras: segundaValidacionInfo
        };
        // Intentionally do NOT cache failed pass-2 records so future attempts can re-validate
      });
    }
  }
}

export async function analyzePQRSBatchWithMetrics(
  records: BatchInputRecord[],
  catalogSummary?: string,
  options?: AnalyzeBatchOptions
): Promise<AnalyzeBatchWithMetricsResult> {
  const telemetry = createEmptyBatchTelemetry();
  const results: PQRSAnalysis[] = new Array(records.length);
  const pendingIndices: number[] = [];
  const recordsToAnalyze: BatchInputRecord[] = [];
  const bypassCache = Boolean(options?.bypassCache);

  // 1. Check cache and evaluate explicit business rules first (ZERO Gemini calls for rule-matched cases)
  records.forEach((rec, idx) => {
    const hash = buildRecordCacheKey(rec);
    if (!bypassCache && analysisCache.has(hash)) {
      const cached = analysisCache.get(hash)!;
      telemetry.cache_hits += 1;
      results[idx] = {
        ...cached,
        numero_expediente: rec.numero_expediente
      };
      return;
    }

    // Evaluate business rules ladder
    const deterministic = classifyPQRDeterministic(rec);

    // Explicit business rules have absolute priority and never consume Gemini quota
    if (hasExplicitClassificationRule(deterministic)) {
      const analysis = buildPQRSAnalysis(rec, {
        ...deterministic,
        origen_clasificacion: 'CLASIFICACION_INICIAL',
        segunda_validacion_otras: {
          ejecutada: false,
          estado: 'NO_APLICA',
          categoria_inicial: deterministic.categoria_principal,
          subcategoria_inicial: deterministic.subcategoria,
          categoria_final: deterministic.categoria_principal,
          subcategoria_final: deterministic.subcategoria,
          resultado_validacion: 'Clasificado en categoría válida en la primera etapa.'
        }
      });
      results[idx] = analysis;
      if (!bypassCache) {
        analysisCache.set(hash, analysis);
      }
    } else {
      pendingIndices.push(idx);
      recordsToAnalyze.push(rec);
    }
  });

  // If every single record was resolved by cache or explicit rules, return immediately with ZERO Gemini calls
  if (recordsToAnalyze.length === 0) {
    return {
      analyses: consolidateBatchClassifications(results),
      telemetry
    };
  }

  const generateFn: GenerateContentFn =
    options?.generateContentFn ||
    ((params: any) => getAiClient().models.generateContent(params));

  // 3. Pass 1 semantic classification via Gemini (unchanged prompt, rules & catalog)
  const activeCatalogSummary =
    catalogSummary && catalogSummary.trim() ? catalogSummary.trim() : getCatalogSummary();
  const formattedCases = recordsToAnalyze.map(r => {
    const prep = preprocessCrmDescription(r.descripcion_original || '');
    return {
      expediente: String(r.numero_expediente),
      DESC_DETALLADA: prep.cleanedText || String(r.descripcion_original || ''),
      ...(prep.checkedProduct ? { PRODUCTO_MARCADO_PLANTILLA: prep.checkedProduct } : {}),
      SUBMOTIVO_CONTEXTO: String(r.submotivo_original || r.resumen_original || 'No provisto'),
      NOMBRE_PRODUCTO_CONTEXTO: normalizeProductName(
        prep.checkedProduct || r.producto_original || 'No provisto'
      )
    };
  });

  const prompt = `
# MOTOR DE CLASIFICACIÓN INTELIGENTE PQRS – BANCO DE BOGOTÁ
Clasifica cada expediente usando EXCLUSIVAMENTE el catálogo vigente (nombres exactos, mayúsculas, tildes y relación padre-hijo). No inventes, renombres ni combines categorías o subcategorías.

### PROTOCOLO DE LECTURA OBLIGATORIA (EJECUTAR EN ORDEN ANTES DE CLASIFICAR)
1. LIMPIEZA Y FILTRADO DE RUIDO CRM: ignora encabezados y metadatos ("Producto asociado a la radicación", "Nombre perfil social", "Seguidores", "Impacto", "Datos de contacto"), correos, teléfonos, direcciones, UUIDs y firmas de asesores (ej. //aflor19). Si el texto útil es vacío, dice literalmente "Descripción" o tiene < 20 caracteres útiles -> clasifica de inmediato como REVISIÓN HUMANA > INFORMACIÓN INSUFICIENTE, confianza < 50 (BAJO) y requiere_revision_humana: true.
2. PLANTILLAS CON CASILLAS (SI / NO / PRODUCTOS): cuando aparezcan listas con paréntesis/corchetes (ej. "Tarjeta de Crédito ( X) Cta. Ahorros ( ) CDT ( )"), lee ÚNICAMENTE la opción marcada con "X" o "x". PROHIBIDO asignar producto o categoría por una casilla vacía "( )" o marcada en "NO (X)".
3. SIN SUBCADENAS NI PALABRAS AISLADAS:
   - Valida palabras completas y contexto ("autorizado", "autorización", "automático" NUNCA significan "CRÉDITO DE VEHÍCULO").
   - FRAUDES: clasifica en FRAUDES > OPERACIÓN NO RECONOCIDA solo si el cliente afirma haber sufrido una operación, débito o producto NO autorizado o suplantado. NO clasifiques como fraude si: (a) "desconoce" se refiere a mora, cobro administrativo o respuesta previa; o (b) solicita desbloqueo tras confirmar que SÍ reconoció la operación.
   - INTENCIÓN PRINCIPAL VS. ANTECEDENTE HISTÓRICO: si "migración" o "integración" aparece solo como contexto histórico mientras el cliente solicita extractos, certificados o pagos, clasifica por la solicitud concreta (ej. INFORMACIÓN Y DOCUMENTOS), NO en CONDICIONES DESPUÉS DE MIGRACIÓN.
   - INCONFORMIDAD CON RESPUESTA PREVIA O ASESOR ("no está de acuerdo", "radicado anterior", "expediente SAC"): clasifica por el motivo de fondo si aparece entre paréntesis o contexto; si no hay motivo de fondo, clasifica en SERVICIO / ATENCIÓN (NUNCA en OTRAS > CASOS ATÍPICOS ni en CANALES DIGITALES).
4. EVIDENCIA Y NORMALIZACIÓN DE PRODUCTO:
   - evidencia_textual: extrae 1 a 2 oraciones textuales del núcleo de la solicitud del cliente (qué ocurrió + qué pide). NUNCA copies encabezados CRM, firmas ni los primeros 100 caracteres con ruido.
   - producto_detectado: normaliza siempre al catálogo único: usa "CRÉDITO / CARTERA" (NUNCA "CRÉDITOS / CARTERA" como nombre de producto), "TARJETA DE CRÉDITO" para "TC" y "CUENTA DE AHORROS" para "CTA AHORROS".
5. CALIBRACIÓN DE CONFIANZA Y REVISIÓN HUMANA:
   - Marca confianza <= 45 (BAJO) y requiere_revision_humana: true cuando: (a) existan dos o más categorías en conflicto (ej. fraude + acuerdo de pago), (b) el texto solo diga "se adjunta derecho de petición" o remita a un anexo sin explicar el fondo, o (c) caiga en OTRAS > CASOS ATÍPICOS.
   - Asigna confianza >= 85 (ALTO) ÚNICAMENTE cuando producto, hecho y solicitud coinciden sin contradicciones.

### MÉTODO OBLIGATORIO DE ANÁLISIS (EN ESTE ORDEN)
PRODUCTO → HECHO O INCONVENIENTE → ACCIÓN QUE SOLICITA EL CLIENTE → CATEGORÍA Y SUBCATEGORÍA.
- Interpreta lenguaje cotidiano, abreviaturas, errores ortográficos y textos largos (incluidos Derechos de Petición: clasifica por el trámite o problema de fondo, nunca solo por la expresión "derecho de petición").
- Si hay varias solicitudes en el mismo expediente, prioriza la acción concreta solicitada y el impacto económico real sobre menciones informativas o palabras aisladas.
- Menciones a Itaú, migración o traslado son solo contexto: nunca crean categoría ni justifican OTRAS; clasifica por el producto real, el inconveniente y la acción solicitada.

### REGLAS PRIORITARIAS
1. ADJUNTOS SIN CONTEXTO / TEXTO INSUFICIENTE:
   Si el texto solo dice "Adjunto", "Se adjunta derecho de petición", "Se anexa", "Ver correo", "Remito soporte", "Según documento adjunto", es vacío, ruido o menciona un producto sin problema ni solicitud -> REVISIÓN HUMANA > INFORMACIÓN INSUFICIENTE, confianza <= 45 y requiere_revision_humana: true. Nunca inventes hechos, productos ni valores.
2. FRAUDES VS. ACLARACIÓN:
   - Asigna FRAUDES (OPERACIÓN NO RECONOCIDA o SUPLANTACIÓN O ROBO) únicamente cuando el cliente manifiesta expresamente que NO realizó, NO reconoce o NO autorizó una compra, débito, transferencia o producto, o reporta robo/clonación/suplantación.
   - NO asignes FRAUDES solo por expresiones como "no entiendo", "no conozco la procedencia" o "solicito aclaración" si no niega haber hecho o autorizado la operación, ni cuando el titular confirmó que SÍ reconoció la operación y pide desbloqueo.
3. TARJETA DE CRÉDITO (TC) VS. CRÉDITOS / CARTERA Y REVERSIÓN:
   - Distingue siempre TARJETA DE CRÉDITO (tarjeta, TC, TDC, Visa/Mastercard/Amex/Diners, plástico, cupo, avances, compras, pago mínimo) de CRÉDITOS / CARTERA (consumo, vivienda/hipotecario, vehículo, leasing, libranza, préstamos). "Crédito" por sí solo no implica cartera.
   - PROTECCIÓN TC: Un caso de tarjeta de crédito NUNCA va a CRÉDITOS / CARTERA (ni a REVERSIÓN), aunque mencione pagos, abonos, duplicados, reversión, devolución, intereses o saldos:
     * Pago no reflejado/duplicado/reversión de pago de TC -> PAGOS / ABONOS > APLICACIÓN DE PAGO.
     * Aclaración de compras, cobros, ajustes o deuda en TC (sin fraude), o devoluciones/doble cobro en comercios -> TARJETAS > COMPRAS Y DEVOLUCIONES.
     * Extractos, consolidación o detalle de transacciones -> INFORMACIÓN Y DOCUMENTOS > EXTRACTOS Y DOCUMENTOS.
     * Diferir/rediferir compras o número de cuotas -> TARJETAS > DIFERIDOS Y FINANCIACIÓN.
     * Bloqueo/desbloqueo, reposición, no entrega, no migrada o no expedida -> TARJETAS > PLÁSTICO Y BLOQUEO.
     * Aumento/disminución de cupo, límite o avances -> TARJETAS > CUPO Y AVANCES.
     * Millas, puntos, LATAM/TuPlus -> TARJETAS > MILLAS Y PROGRAMAS DE LEALTAD.
     * Cancelar/cerrar la tarjeta (aunque mencione condiciones/tasa como antecedente) -> PRODUCTOS > CANCELACIÓN DE PRODUCTOS (nunca CONDICIONES). Pago total de deuda sin cierre del producto -> PAGOS / ABONOS o CRÉDITOS / CARTERA.
     * Intereses en TC -> COMISIONES Y COBROS > INTERESES; cuota de manejo (incluso tras cancelación) -> CUOTAS DE MANEJO.
   - CRÉDITOS / CARTERA > REVERSIÓN (3 condiciones obligatorias simultáneas): (a) producto de cartera (nunca TC), (b) pago/abono/débito ya aplicado a esa obligación, y (c) solicitud expresa de reversar, anular o devolver ese dinero a su cuenta. No aplica para pago no reflejado/rastreo/duplicado sin devolución expresa/pago reversado sin solicitud del cliente (-> PAGOS / ABONOS > APLICACIÓN DE PAGO), traslado/imputación (-> REAPLICACIONES), historial (-> HISTÓRICO DE PAGO) ni reliquidación/saldo (-> ESTADO DE OBLIGACIÓN / SALDOS).
4. PAGOS / ABONOS (TODOS LOS PRODUCTOS – SECUENCIA: PRODUCTO → MOVIMIENTO → NOVEDAD → SOLICITUD):
   - No clasifiques por palabras aisladas ("pago", "abono", "saldo", "cuota", "reversión", "devolución", "débito", "transferencia").
   - Distingue los estados del pago: realizado, debitado (NO asumir recibido ni aplicado), recibido, registrado, aplicado, no aplicado, parcialmente aplicado (diferencia de valor), mal aplicado, duplicado y reversado inesperadamente.
   - Aplica PAGOS / ABONOS > APLICACIÓN DE PAGO cuando exista un pago/abono/canon/descuento de nómina efectivamente realizado o debitado para tarjeta de crédito, vivienda, consumo, vehículo, libre inversión, leasing o libranza que no fue aplicado, fue aplicado parcialmente, quedó duplicado (sin pedir devolución expresa en cartera) o fue reversado sin solicitud del cliente. Si un pago no aplicado generó intereses de mora, el problema principal es PAGOS / ABONOS > APLICACIÓN DE PAGO.
   - NO asumas que un descuento de nómina (libranza) ya fue recibido por el banco. Si el cliente reporta que NO le realizaron el descuento de nómina, no hubo pago (-> CRÉDITOS / CARTERA > ESTADO DE OBLIGACIÓN / SALDOS). Si pide trasladar o cambiar imputación a capital/plazo/cuota de un pago ya aplicado en cartera -> CRÉDITOS / CARTERA > REAPLICACIONES.
   - EXCLUSIONES de PAGOS / ABONOS: compras con tarjeta, compras no reconocidas (FRAUDES), devoluciones/reversiones/reembolsos de comercios o Mercado Pago (TARJETAS > COMPRAS Y DEVOLUCIONES), cashback/millas/puntos (TARJETAS > MILLAS Y PROGRAMAS DE LEALTAD), cuota de manejo, intereses/comisiones sin pago no aplicado, certificados/consultas de canales/fechas límite/pago mínimo sin pago previo (INFORMACIÓN Y DOCUMENTOS), acuerdos de pago y refinanciaciones (CRÉDITOS / CARTERA > REFINANCIACIÓN Y ACUERDOS).
   - Si pide reversar una "operación" sin aclarar si fue un pago o una compra y no es fraude -> REVISIÓN HUMANA > INFORMACIÓN INSUFICIENTE.
   - Si menciona varios pagos, conserva fechas y valores por separado sin sumarlos ni afirmar validaciones del banco no presentes en el texto.
5. OTRAS REGLAS OPERATIVAS CLAVE:
   - PSE -> PSE (conservando producto_detectado).
   - CDT (solo con mención explícita; "cuenta" nunca es CDT) -> CDT (priorizar VISUALIZACIÓN si no puede ver el CDT en canales; distinguir PAGO vs CANCELACIÓN vs RENDIMIENTOS / INTERESES vs RENOVACIÓN vs certificados vs APERTURA).
   - CUOTAS DE MANEJO solo para manejo/administración de tarjeta/cuenta (nunca cuotas de crédito).
   - HONORARIOS Y GASTOS DE COBRANZA, SEGUROS, GT5, GMF (4x1000), EMBARGOS (nunca por "sin embargo"), CONDICIONES (sin cancelación de producto), CANALES DIGITALES, TRANSFERENCIAS, ACTUALIZACIÓN DE DATOS.
   - SERVICIO / ATENCIÓN: demora o falta de respuesta -> TIEMPOS DE RESPUESTA; inconformidad con la solución de una respuesta anterior -> categoría operativa más cercana si describe producto/problema concreto, o ATENCIÓN ASESOR Y SUCURSAL si es puramente sobre la atención/respuesta (nunca confundir con TIEMPOS DE RESPUESTA).
6. CONTROL ESTRICTO DE OTRAS:
   OTRAS > CASOS ATÍPICOS es estrictamente residual. Úsala solo tras descartar todas las categorías operativas del catálogo cuando el texto sí describe un requerimiento completo ajeno a la operativa estándar. Nunca envíes a OTRAS por redacción informal, errores ortográficos o texto largo, y redacta problema_principal y resumen_requerimiento basados fielmente en el texto (nunca textos genéricos).

### CATÁLOGO VIGENTE (ÚNICAS COMBINACIONES PERMITIDAS)
${activeCatalogSummary}

### SALIDA JSON OBLIGATORIA
Por cada expediente devuelve: expediente, categoria_principal, subcategoria, producto_detectado, problema_principal, resumen_requerimiento (máx. 20 palabras), intencion_cliente, evidencia_textual (extracto fiel), propuesta_respuesta (orientativa breve; "NO APLICA - REQUIERE VALIDACIÓN INTERNA." para fraudes/embargos; "NO APLICA - INFORMACIÓN INSUFICIENTE PARA PROPONER RESPUESTA." si es insuficiente), confianza (0-100), requiere_revision_humana (true solo si falta información o hay ambigüedad real).

EXPEDIENTES A ANALIZAR (JSON):
${JSON.stringify(formattedCases, null, 2)}
`;

  const response = await invokeGenerateContent(
    generateFn,
    {
      model: GEMINI_TEXT_MODEL,
      contents: prompt,
      config: {
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              expediente: { type: Type.STRING },
              categoria_principal: { type: Type.STRING },
              subcategoria: { type: Type.STRING },
              producto_detectado: {
                type: Type.STRING,
                description: 'Producto financiero detectado en el expediente'
              },
              problema_principal: {
                type: Type.STRING,
                description: 'Problema o necesidad principal del cliente'
              },
              resumen_requerimiento: {
                type: Type.STRING,
                description: 'Máximo 20 palabras resumiendo la solicitud'
              },
              intencion_cliente: {
                type: Type.STRING,
                description: 'Intención real interpretada del cliente'
              },
              evidencia_textual: {
                type: Type.STRING,
                description: 'Extracto textual que respalda la clasificación'
              },
              propuesta_respuesta: {
                type: Type.STRING,
                description: 'Propuesta breve de respuesta orientativa'
              },
              confianza: { type: Type.INTEGER, description: 'Nivel de confianza de 0 a 100' },
              requiere_revision_humana: { type: Type.BOOLEAN }
            },
            required: [
              'expediente',
              'categoria_principal',
              'subcategoria',
              'resumen_requerimiento',
              'confianza',
              'requiere_revision_humana'
            ]
          }
        }
      }
    },
    'respuesta clasificación inicial Gemini'
  );

  recordUsageMetadata(telemetry, 'clasificacion_inicial', recordsToAnalyze.length, response);

  const parsedText = response.text ? response.text.trim() : '[]';
  const parsedArray = JSON.parse(parsedText);

  if (!Array.isArray(parsedArray) || parsedArray.length === 0) {
    throw new Error('Gemini no devolvió resultados estructurados para el lote.');
  }

  const otrosCandidates: SecondPassCandidate[] = [];

  recordsToAnalyze.forEach((rec, idx) => {
    const originalIdx = pendingIndices[idx];
    const aiData =
      parsedArray.find(
        (p: any) => String(p.expediente || p.numero_expediente) === String(rec.numero_expediente)
      ) || parsedArray[idx];

    const rawCatPrincipal = String(aiData?.categoria_principal || aiData?.categoria || '').trim();
    const rawSub = String(aiData?.subcategoria || '').trim();

    // Strict catalog pair verification first; fallback to normalizeCategoryName + catalog validation
    const directValid = validateCatalogPair(rawCatPrincipal, rawSub);
    let normalized = directValid.valid
      ? { categoria_principal: directValid.categoria, subcategoria: directValid.subcategoria }
      : (() => {
          const norm = normalizeCategoryName(`${rawCatPrincipal} ${rawSub}`);
          const checked = validateCatalogPair(norm.categoria_principal, norm.subcategoria);
          return {
            categoria_principal: checked.categoria,
            subcategoria: checked.subcategoria
          };
        })();

    // STRICT VALIDATION: If AI tried to assign CDT without explicit CDT mention, reject and reclassify
    if (normalized.categoria_principal === 'CDT' && !hasExplicitCDTMention(rec.descripcion_original)) {
      const deterministicFix = classifyPQRDeterministic(rec);
      normalized = {
        categoria_principal: deterministicFix.categoria_principal,
        subcategoria: deterministicFix.subcategoria
      };
    }

    // CONTROL OF OTRAS (Zero-token local reuse): If Gemini returned OTRAS but deterministic engine finds a specific valid category, prefer it
    if (normalized.categoria_principal === 'OTRAS') {
      const deterministicFallback = classifyPQRDeterministic(rec);
      if (
        deterministicFallback.categoria_principal !== 'OTRAS' &&
        deterministicFallback.categoria_principal !== 'REVISIÓN HUMANA'
      ) {
        normalized = {
          categoria_principal: deterministicFallback.categoria_principal,
          subcategoria: deterministicFallback.subcategoria
        };
      }
    }

    const isStillOtras = normalized.categoria_principal === 'OTRAS';
    const rawConf = typeof aiData?.confianza === 'number' ? Math.min(100, Math.max(0, aiData.confianza)) : 90;
    const conf = isStillOtras ? Math.min(rawConf, 45) : rawConf;
    const reqRev =
      isStillOtras ||
      normalized.categoria_principal === 'REVISIÓN HUMANA' ||
      conf < 70 ||
      Boolean(aiData?.requiere_revision_humana);

    const normalizedProd = normalizeProductName(
      aiData?.producto_detectado || rec.producto_original || 'NO ESPECIFICADO'
    );
    const coreEv = extractCoreEvidence(rec.descripcion_original);
    const rawAiEvidence = String(aiData?.evidencia_textual || '').trim();
    const aiEvidenceHasNoise =
      /producto\s+asociado\s+a\s+la\s+radicaci[oó]n|nombre\s+perfil\s+social|datos\s+de\s+contacto|\b[0-9a-f]{8}-[0-9a-f]{4}-|\/\/[a-z0-9._-]{3,}/i.test(
        rawAiEvidence
      );
    const cleanEvidence = (rawAiEvidence && !aiEvidenceHasNoise ? rawAiEvidence : '') || coreEv;

    const analysis = buildPQRSAnalysis(rec, {
      expediente: rec.numero_expediente,
      categoria_principal: normalized.categoria_principal,
      subcategoria: normalized.subcategoria,
      resumen_requerimiento:
        aiData?.resumen_requerimiento ||
        `${normalized.categoria_principal}: ${coreEv.slice(0, 90)}`,
      intencion_cliente: aiData?.intencion_cliente || `Gestión de ${normalized.subcategoria}`,
      confianza: conf,
      requiere_revision_humana: reqRev,
      motivo_de_revision: reqRev
        ? isStillOtras
          ? 'Caso clasificado en OTRAS / CASOS ATÍPICOS; requiere revisión humana.'
          : 'Requiere validación humana por información insuficiente, ambigüedad o baja confianza.'
        : undefined,
      producto_detectado: normalizedProd,
      problema_principal:
        aiData?.problema_principal || aiData?.resumen_requerimiento || 'Gestión operativa de producto',
      solicitud_cliente:
        aiData?.solicitud_cliente || aiData?.intencion_cliente || 'Atención de solicitud',
      evidencia_textual: cleanEvidence,
      propuesta_respuesta: aiData?.propuesta_respuesta || undefined,
      motivo_permanencia_otras: isStillOtras
        ? buildConcreteOtrasReason(rec.descripcion_original, normalizedProd).motivo
        : undefined,
      origen_clasificacion: isStillOtras ? 'CONFIRMADO_OTRAS' : 'CLASIFICACION_INICIAL',
      segunda_validacion_otras: isStillOtras
        ? undefined
        : {
            ejecutada: false,
            estado: 'NO_APLICA',
            categoria_inicial: normalized.categoria_principal,
            subcategoria_inicial: normalized.subcategoria,
            categoria_final: normalized.categoria_principal,
            subcategoria_final: normalized.subcategoria,
            resultado_validacion: 'Clasificado en categoría válida desde la primera etapa.'
          }
    });

    results[originalIdx] = {
      ...analysis,
      modelo_ia: GEMINI_TEXT_MODEL
    };

    const hash = buildRecordCacheKey(rec);
    if (isStillOtras) {
      otrosCandidates.push({
        originalIdx,
        hash,
        rec,
        initialAnalysis: results[originalIdx]
      });
    } else if (!bypassCache) {
      analysisCache.set(hash, results[originalIdx]);
    }
  });

  // 4. SELECTIVE SECOND PASS: Executed EXCLUSIVELY for records still in OTRAS
  if (otrosCandidates.length > 0) {
    await runSecondValidationForOtras(
      generateFn,
      otrosCandidates,
      activeCatalogSummary,
      telemetry,
      results,
      bypassCache,
      options?.secondPassBatchSize ?? SECOND_PASS_BATCH_SIZE
    );
  }

  return {
    analyses: consolidateBatchClassifications(results),
    telemetry
  };
}

/**
 * Backwards-compatible entry point returning only the array of PQRSAnalysis.
 */
export async function analyzePQRSBatch(
  records: BatchInputRecord[],
  catalogSummary?: string,
  options?: AnalyzeBatchOptions
): Promise<PQRSAnalysis[]> {
  const { analyses } = await analyzePQRSBatchWithMetrics(records, catalogSummary, options);
  return analyses;
}

export async function getEmbedding(text: string): Promise<number[]> {
  const hash = hashText(text);
  if (embeddingCache.has(hash)) {
    return embeddingCache.get(hash)!;
  }

  if (!process.env.GEMINI_API_KEY) {
    return [];
  }

  const ai = getAiClient();
  const res: any = await ai.models.embedContent({
    model: GEMINI_EMBEDDING_MODEL,
    contents: text
  });

  const values = res.embedding?.values || res.embeddings?.[0]?.values;
  if (values && values.length > 0) {
    embeddingCache.set(hash, values);
    return values;
  }

  return [];
}
