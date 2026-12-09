import assert from 'node:assert/strict';
import {
  buildPQRSAnalysis,
  classifyPQRDeterministic,
  getMotivoRevision,
  isSinContenidoParaClasificar,
  isSinContenidoReview,
  recordRequiresHumanReview,
  requiresDecisionReview
} from '../src/services/classifierEngine';
import { buildExportRow, CANONICAL_ANALYSIS_COLUMNS } from '../src/services/excelService';
import { detectColumns } from '../src/services/columnDetector';
import { EnrichedPQRSRecord, MotivoRevisionEstandar } from '../src/types';

function runCase(exp: string, desc: string, extra?: { resumen?: string; producto?: string }) {
  const input = {
    numero_expediente: exp,
    descripcion_original: desc,
    resumen_original: extra?.resumen || '',
    producto_original: extra?.producto || ''
  };
  const raw = classifyPQRDeterministic(input);
  const analysis = buildPQRSAnalysis(input, raw);
  const record: EnrichedPQRSRecord = {
    id: exp,
    numero_expediente: exp,
    resumen_original: extra?.resumen || '',
    descripcion_original: desc,
    analisis: analysis,
    columnas_adicionales: {
      EXPEDIENTE: exp,
      Descripción: desc
    }
  };
  const exportRow = buildExportRow(record);
  const motivo = getMotivoRevision(analysis, record);
  return { raw, analysis, record, exportRow, motivo };
}

console.log('Running 30-case IRIS Human Review Reduction & Regression Test Suite...\n');

// =========================================================================
// 0. Minimal Excel input (only EXPEDIENTE and Descripción) + Excel column check
// =========================================================================
{
  const det = detectColumns(['EXPEDIENTE', 'Descripción']);
  assert.equal(det.expedienteCol, 'EXPEDIENTE');
  assert.equal(det.descripcionCol, 'Descripción');
  assert.equal(det.resumenCol, '');
  assert.ok(
    (CANONICAL_ANALYSIS_COLUMNS as readonly string[]).includes('Motivo de revisión'),
    'Excel canonical columns must include "Motivo de revisión"'
  );
  console.log('✓ Minimal Excel columns (EXPEDIENTE + Descripción) & Motivo de revisión column verified');
}

// =========================================================================
// 30 REAL-STYLE CASES (NO PII)
// =========================================================================
interface CaseSpec {
  id: string;
  desc: string;
  expectedCategory: string;
  expectedSubcategory?: string;
  expectedProduct?: string;
  expectedReview?: 'SI' | 'NO';
  expectedMotivo?: MotivoRevisionEstandar | '';
  minConfidence?: number;
  checkSinContenido?: boolean;
  checkPorDecidir?: boolean;
  checkOtrasConcrete?: boolean;
  notCategory?: string;
}

const CASES_30: CaseSpec[] = [
  // --- A. SIN CONTENIDO (5 casos) ---
  {
    id: 'CASO-01',
    desc: 'RE: RV: Damos respuesta a su solicitud radicado 2026-88412. EXP ANT 998120. Documentos: carta.pdf, soporte.jpg',
    expectedCategory: 'REVISIÓN HUMANA',
    expectedSubcategory: 'INFORMACIÓN INSUFICIENTE',
    expectedReview: 'SI',
    expectedMotivo: 'Sin contenido (revisar adjunto o CRM)',
    checkSinContenido: true,
    checkPorDecidir: false
  },
  {
    id: 'CASO-02',
    desc: 'Producto asociado a la radicación: Tarjeta de Crédito | Detalle de tu solicitud: Se anexa documento soporte.pdf para revisión.',
    expectedCategory: 'REVISIÓN HUMANA',
    expectedSubcategory: 'INFORMACIÓN INSUFICIENTE',
    expectedReview: 'SI',
    expectedMotivo: 'Sin contenido (revisar adjunto o CRM)',
    checkSinContenido: true,
    checkPorDecidir: false
  },
  {
    id: 'CASO-03',
    desc: 'Adjunto archivo con soportes. Documentos: evidencia_01.jpg, anexo.pdf',
    expectedCategory: 'REVISIÓN HUMANA',
    expectedSubcategory: 'INFORMACIÓN INSUFICIENTE',
    expectedReview: 'SI',
    expectedMotivo: 'Sin contenido (revisar adjunto o CRM)',
    checkSinContenido: true,
    checkPorDecidir: false
  },
  {
    id: 'CASO-04',
    desc: 'EXP ANT 44556677 radicado 1234567890 RE: Damos respuesta a su caso',
    expectedCategory: 'REVISIÓN HUMANA',
    expectedSubcategory: 'INFORMACIÓN INSUFICIENTE',
    expectedReview: 'SI',
    expectedMotivo: 'Sin contenido (revisar adjunto o CRM)',
    checkSinContenido: true,
    checkPorDecidir: false
  },
  {
    id: 'CASO-05',
    desc: 'Descripción',
    expectedCategory: 'REVISIÓN HUMANA',
    expectedSubcategory: 'INFORMACIÓN INSUFICIENTE',
    expectedReview: 'SI',
    expectedMotivo: 'Sin contenido (revisar adjunto o CRM)',
    checkSinContenido: true,
    checkPorDecidir: false
  },

  // --- B. AMBIGÜEDAD TARJETA VS. CARTERA (7 casos) ---
  {
    id: 'CASO-06',
    desc: 'Acepté una oferta de compra de cartera a 24 meses con tasa preferencial y no se ha aplicado correctamente el plan de pagos.',
    expectedCategory: 'TARJETAS',
    expectedSubcategory: 'DIFERIDOS Y FINANCIACIÓN',
    expectedProduct: 'TARJETA DE CRÉDITO',
    expectedReview: 'NO',
    expectedMotivo: ''
  },
  {
    id: 'CASO-07',
    desc: 'Solicito información sobre la consolidación de deuda que tramité en mi tarjeta para unificar compras de cartera.',
    expectedCategory: 'TARJETAS',
    expectedSubcategory: 'DIFERIDOS Y FINANCIACIÓN',
    expectedProduct: 'TARJETA DE CRÉDITO',
    expectedReview: 'NO',
    expectedMotivo: ''
  },
  {
    id: 'CASO-08',
    desc: 'Producto: Tarjeta de Crédito Signature. El cliente solicita revisar un cobro doble de compra en comercio, aunque en su historial tuvo un crédito antiguo.',
    expectedCategory: 'TARJETAS',
    expectedSubcategory: 'COMPRAS Y DEVOLUCIONES',
    expectedProduct: 'TARJETA DE CRÉDITO',
    expectedReview: 'NO',
    expectedMotivo: ''
  },
  {
    id: 'CASO-09',
    desc: 'Producto: Leasing Habitacional. Cliente solicita cambio de fecha de pago de su cuota mensual y aclaración del plan de pagos, menciona que tiene tarjeta del banco.',
    expectedCategory: 'CRÉDITOS / CARTERA',
    expectedSubcategory: 'CAMBIO DE FECHA',
    expectedProduct: 'LEASING',
    expectedReview: 'NO',
    expectedMotivo: ''
  },
  {
    id: 'CASO-10',
    desc: 'Producto: Crediservice. Cliente solicita acuerdo de pago y refinanciación por disminución de ingresos.',
    expectedCategory: 'CRÉDITOS / CARTERA',
    expectedSubcategory: 'REFINANCIACIÓN Y ACUERDOS',
    expectedProduct: 'CRÉDITO ROTATIVO',
    expectedReview: 'NO',
    expectedMotivo: ''
  },
  {
    id: 'CASO-11',
    desc: 'Solicito extractos y paz y salvo de mi tarjeta de crédito y de mi crédito de vivienda para trámite contable.',
    expectedCategory: 'INFORMACIÓN Y DOCUMENTOS',
    expectedProduct: 'VARIOS',
    expectedReview: 'NO',
    expectedMotivo: ''
  },
  {
    id: 'CASO-12',
    desc: 'Tengo un problema con un cobro en mi tarjeta de crédito y en mi crédito de libre inversión pero no indico a cuál corresponde el ajuste.',
    expectedCategory: 'REVISIÓN HUMANA',
    expectedSubcategory: 'INFORMACIÓN INSUFICIENTE',
    expectedReview: 'SI',
    expectedMotivo: 'Producto ambiguo',
    checkSinContenido: false,
    checkPorDecidir: true
  },

  // --- C. COMERCIO CON "VEHÍCULO" / "PRÉSTAMO" NO CUENTA COMO CARTERA (1 caso) ---
  {
    id: 'CASO-13',
    desc: 'Realicé una compra con mi tarjeta Visa Platinum en el comercio Taller Vehículos Express y me realizaron un cobro doble por datáfono.',
    expectedCategory: 'TARJETAS',
    expectedSubcategory: 'COMPRAS Y DEVOLUCIONES',
    expectedProduct: 'TARJETA DE CRÉDITO',
    expectedReview: 'NO',
    expectedMotivo: ''
  },

  // --- D. REGLAS NUEVAS PRIORIDAD 9 (16 casos) ---
  {
    id: 'CASO-14',
    desc: 'El titular manifiesta no haber tenido nunca una tarjeta de crédito con la entidad y aparece reportada a su nombre.',
    expectedCategory: 'FRAUDES',
    expectedSubcategory: 'SUPLANTACIÓN O ROBO',
    minConfidence: 85,
    expectedReview: 'NO',
    expectedMotivo: ''
  },
  {
    id: 'CASO-15',
    desc: 'El cliente indica que no realizó una transacción registrada el día martes en su producto.',
    expectedCategory: 'FRAUDES',
    expectedSubcategory: 'OPERACIÓN NO RECONOCIDA',
    minConfidence: 85,
    expectedReview: 'NO',
    expectedMotivo: ''
  },
  {
    id: 'CASO-16',
    desc: '- Transacciones: Descripción: COMERCIO ONLINE XYZ Valor $480.000 Código 984512 - Transacciones: Descripción: TIENDA DIGITAL ABC Valor $190.000 Código 984513',
    expectedCategory: 'FRAUDES',
    expectedSubcategory: 'OPERACIÓN NO RECONOCIDA',
    minConfidence: 70,
    expectedReview: 'NO',
    expectedMotivo: ''
  },
  {
    id: 'CASO-17',
    desc: 'Caso escalado por transacciones asociados a [MERCANCÍA NO RECIBIDA O DEFECTUOSA] - Transacciones: Descripción: IMPORTADORA NORTE Valor $650.000 Código 441209',
    expectedCategory: 'TARJETAS',
    expectedSubcategory: 'COMPRAS Y DEVOLUCIONES',
    minConfidence: 85,
    expectedReview: 'NO',
    expectedMotivo: ''
  },
  {
    id: 'CASO-18',
    desc: 'El cliente está intentando realizar la transacción en un establecimiento y el sistema arroja error de forma repetida, compra rechazada.',
    expectedCategory: 'TARJETAS',
    expectedSubcategory: 'PLÁSTICO Y BLOQUEO',
    minConfidence: 80,
    expectedReview: 'NO',
    expectedMotivo: ''
  },
  {
    id: 'CASO-19',
    desc: 'Tras la migración de Itaú su tarjeta no fue migrada ni llegó al domicilio, solicita reexpedir una nueva tarjeta.',
    expectedCategory: 'TARJETAS',
    expectedSubcategory: 'PLÁSTICO Y BLOQUEO',
    expectedReview: 'NO',
    expectedMotivo: ''
  },
  {
    id: 'CASO-20',
    desc: 'Cliente soilcita cambiar a 12 cuotas las compras recientes en su tc que quedaron a 1 cuota.',
    expectedCategory: 'TARJETAS',
    expectedSubcategory: 'DIFERIDOS Y FINANCIACIÓN',
    expectedProduct: 'TARJETA DE CRÉDITO',
    expectedReview: 'NO',
    expectedMotivo: ''
  },
  {
    id: 'CASO-21',
    desc: 'El titular solcita aumento de cupo en su tc Black por incremento salarial reciente.',
    expectedCategory: 'TARJETAS',
    expectedSubcategory: 'CUPO Y AVANCES',
    expectedProduct: 'TARJETA DE CRÉDITO',
    expectedReview: 'NO',
    expectedMotivo: ''
  },
  {
    id: 'CASO-22',
    desc: 'Cliente solcita estractos e historial de movimientos del último semestre después de la migración de Itaú.',
    expectedCategory: 'INFORMACIÓN Y DOCUMENTOS',
    expectedSubcategory: 'EXTRACTOS Y DOCUMENTOS',
    expectedReview: 'NO',
    expectedMotivo: ''
  },
  {
    id: 'CASO-23',
    desc: 'El cliente necesita un documento que diga que está al día en su obligación para presentarlo en su empresa.',
    expectedCategory: 'INFORMACIÓN Y DOCUMENTOS',
    expectedSubcategory: 'CERTIFICADOS Y PAZ Y SALVO',
    expectedReview: 'NO',
    expectedMotivo: ''
  },
  {
    id: 'CASO-24',
    desc: 'Solicito reasignación de gerente comercial por mala atención recibida durante las últimas semanas.',
    expectedCategory: 'SERVICIO / ATENCIÓN',
    expectedSubcategory: 'ATENCIÓN ASESOR Y SUCURSAL',
    expectedReview: 'NO',
    expectedMotivo: ''
  },
  {
    id: 'CASO-25',
    desc: 'El caso radicado el mes pasado no tiene respuesta y se requiere seguimiento urgente del requerimiento sin responder.',
    expectedCategory: 'SERVICIO / ATENCIÓN',
    expectedSubcategory: 'TIEMPOS DE RESPUESTA',
    expectedReview: 'NO',
    expectedMotivo: ''
  },
  {
    id: 'CASO-26',
    desc: 'No me están llegando las notificaciones ni los mensajes SMS cuando realizo operaciones con mi producto.',
    expectedCategory: 'CANALES DIGITALES',
    expectedSubcategory: 'BANCA MÓVIL Y VIRTUAL',
    expectedReview: 'NO',
    expectedMotivo: ''
  },
  {
    id: 'CASO-27',
    desc: 'Solicito que no me vuelva a llegar información bancaria porque me llega el correo de otro titular constantemente.',
    expectedCategory: 'ACTUALIZACIÓN DE DATOS',
    expectedSubcategory: 'DATOS DE CONTACTO',
    expectedReview: 'NO',
    expectedMotivo: ''
  },
  {
    id: 'CASO-28',
    desc: 'Se remite oficio judicial del juzgado civil ordenando aplicar embargo sobre los recursos disponibles del titular.',
    expectedCategory: 'EMBARGOS',
    expectedSubcategory: 'APLICACIÓN DE EMBARGO',
    expectedReview: 'NO',
    expectedMotivo: ''
  },
  {
    id: 'CASO-29',
    desc: 'El bien automotor figura pignorado a favor del banco y el cliente consulta el estado del trámite de levantamiento de prenda.',
    expectedCategory: 'CRÉDITOS / CARTERA',
    notCategory: 'EMBARGOS',
    expectedReview: 'NO',
    expectedMotivo: ''
  },

  // --- E. RESPALDO OTRAS (1 caso) ---
  {
    id: 'CASO-30',
    desc: 'El ciudadano comenta una sugerencia general sobre decoración navideña y horarios del parqueadero público del centro comercial cercano.',
    expectedCategory: 'OTRAS',
    expectedSubcategory: 'CASOS ATÍPICOS',
    expectedReview: 'SI',
    expectedMotivo: 'Fuera de catálogo',
    checkSinContenido: false,
    checkPorDecidir: true,
    checkOtrasConcrete: true
  }
];

assert.equal(CASES_30.length, 30, 'Suite must contain exactly 30 test cases');

const allRecords: EnrichedPQRSRecord[] = [];
let passed = 0;

for (const tc of CASES_30) {
  const { analysis, record, exportRow, motivo } = runCase(tc.id, tc.desc);
  allRecords.push(record);

  assert.equal(
    analysis.categoria_principal,
    tc.expectedCategory,
    `[${tc.id}] Expected category "${tc.expectedCategory}", got "${analysis.categoria_principal}" (sub: ${analysis.subcategoria}, motivo: ${motivo})`
  );

  if (tc.notCategory) {
    assert.notEqual(
      analysis.categoria_principal,
      tc.notCategory,
      `[${tc.id}] Must NOT be classified as "${tc.notCategory}"`
    );
  }

  if (tc.expectedSubcategory) {
    assert.equal(
      analysis.subcategoria,
      tc.expectedSubcategory,
      `[${tc.id}] Expected subcategory "${tc.expectedSubcategory}", got "${analysis.subcategoria}"`
    );
  }

  if (tc.expectedProduct) {
    assert.equal(
      analysis.producto_detectado,
      tc.expectedProduct,
      `[${tc.id}] Expected product "${tc.expectedProduct}", got "${analysis.producto_detectado}"`
    );
  }

  if (tc.minConfidence !== undefined) {
    assert.ok(
      analysis.confianza >= tc.minConfidence,
      `[${tc.id}] Expected confianza >= ${tc.minConfidence}, got ${analysis.confianza}`
    );
  }

  if (tc.expectedReview !== undefined) {
    assert.equal(
      exportRow['REQUIERE REVISIÓN'],
      tc.expectedReview,
      `[${tc.id}] Expected Excel REQUIERE REVISIÓN="${tc.expectedReview}", got "${exportRow['REQUIERE REVISIÓN']}"`
    );
  }

  if (tc.expectedMotivo !== undefined) {
    assert.equal(
      motivo,
      tc.expectedMotivo,
      `[${tc.id}] Expected Motivo de revisión="${tc.expectedMotivo}", got "${motivo}"`
    );
    assert.equal(
      exportRow['Motivo de revisión'],
      tc.expectedMotivo,
      `[${tc.id}] Expected Excel Motivo de revisión="${tc.expectedMotivo}", got "${exportRow['Motivo de revisión']}"`
    );
  }

  if (tc.checkSinContenido !== undefined) {
    assert.equal(
      isSinContenidoReview(record),
      tc.checkSinContenido,
      `[${tc.id}] isSinContenidoReview mismatch`
    );
  }

  if (tc.checkPorDecidir !== undefined) {
    assert.equal(
      requiresDecisionReview(record),
      tc.checkPorDecidir,
      `[${tc.id}] requiresDecisionReview mismatch`
    );
  }

  if (tc.checkOtrasConcrete) {
    assert.ok(
      analysis.motivo_permanencia_otras && analysis.motivo_permanencia_otras.length >= 20,
      `[${tc.id}] OTRAS case must have concrete motivo_permanencia_otras`
    );
    assert.ok(
      /parqueadero|decoraci[oó]n|centro comercial/i.test(analysis.motivo_permanencia_otras || ''),
      `[${tc.id}] motivo_permanencia_otras should include a concrete phrase from the case, got: ${analysis.motivo_permanencia_otras}`
    );
  }

  passed++;
  console.log(
    `✓ ${tc.id}: ${analysis.categoria_principal} > ${analysis.subcategoria} | Prod=${analysis.producto_detectado} | Conf=${analysis.confianza} | Rev=${exportRow['REQUIERE REVISIÓN']} | Motivo="${motivo}"`
  );
}

// =========================================================================
// Verify Resumen metrics consistency across the 30-case batch
// =========================================================================
const total = allRecords.length;
const otras = allRecords.filter(r => r.analisis?.categoria_principal === 'OTRAS').length;
const sinContenido = allRecords.filter(r => isSinContenidoReview(r)).length;
const porDecidir = allRecords.filter(r => requiresDecisionReview(r)).length;
const totalRev = allRecords.filter(r => recordRequiresHumanReview(r)).length;

assert.equal(total, 30);
assert.equal(otras, 1);
assert.equal(sinContenido, 5);
assert.equal(porDecidir, 2); // CASO-12 (Producto ambiguo) + CASO-30 (Fuera de catálogo)
assert.equal(totalRev, sinContenido + porDecidir);

// Verify Sin contenido cases are NEVER hidden in main Excel export (REQUIERE REVISIÓN = SI)
const sinContenidoExported = allRecords.filter(r => isSinContenidoReview(r)).map(r => buildExportRow(r));
assert.equal(sinContenidoExported.length, 5);
for (const row of sinContenidoExported) {
  assert.equal(row['REQUIERE REVISIÓN'], 'SI');
  assert.equal(row['Motivo de revisión'], 'Sin contenido (revisar adjunto o CRM)');
}

// Sanity check: genuine concise request is NOT flagged as Sin contenido
assert.equal(isSinContenidoParaClasificar('Quiero cancelar mi tarjeta de crédito'), false);

console.log(
  `\nResumen lote 30 casos -> Total: ${total} | OTRAS: ${otras} | Por decidir: ${porDecidir} | Sin contenido: ${sinContenido}`
);
console.log(`ALL ${passed}/30 CASES & RESUMEN METRICS PASSED SUCCESSFULLY!`);
