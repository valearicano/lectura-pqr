import assert from 'node:assert/strict';
import {
  buildPQRSAnalysis,
  classifyPQRDeterministic,
  generatePropuestaRespuesta,
  isDesembargoContext,
  isValidEmbargoContext,
  normalizeCategoryName,
  validateClassificationConsistency,
  type PQRInputRecord
} from '../src/services/classifierEngine';

function analyze(descripcion: string, overrides: Partial<PQRInputRecord> = {}) {
  const record: PQRInputRecord = {
    numero_expediente: overrides.numero_expediente || 'EXP-EMB-TEST',
    resumen_original: overrides.resumen_original || '',
    descripcion_original: descripcion,
    submotivo_original: overrides.submotivo_original || '',
    producto_original: overrides.producto_original || ''
  };
  const det = classifyPQRDeterministic(record);
  const analysis = buildPQRSAnalysis(record, det);
  return { record, det, analysis };
}

console.log('=== PRUEBAS UNITARIAS: EMBARGOS Y DESEMBARGOS (CONTEXTO REAL VS. FALSOS POSITIVOS) ===');

// ---------------------------------------------------------------------------
// 1. Pruebas unitarias directas de isValidEmbargoContext / isDesembargoContext
// ---------------------------------------------------------------------------
const negativeContextInputs = [
  'Sin embargo.',
  'Sin embargo, solicito revisar mi caso.',
  'Sin embargo que el banco no respondió a tiempo.',
  'Y sin embargo no me han solucionado.',
  'Pero sin embargo espero respuesta.',
  'Sin  embargo, solicito revisar mi tarjeta de crédito.',
  'Sin\nembargo, el banco no ha solucionado mi solicitud.',
  'Sin, embargo, considero que el cobro es incorrecto.',
  'No obstante, solicito revisar mi cuenta.',
  'A pesar de lo anterior, solicito una revisión.',
  'embargo',
  'Tengo una duda sobre un embargo sin más contexto.',
  'Bloqueo de tarjeta por seguridad.',
  'Bloqueo de usuario en la aplicación.',
  'Bloqueo de canales digitales.',
  'Bloqueo preventivo por seguridad.',
  'Retención de una transacción en comercio.',
  'Dinero pendiente de aplicación en el pago.',
  'Pago retenido en corresponsal.',
  'Cuenta restringida por validaciones de seguridad.',
  'La operación quedó retenida por validación de seguridad.',
  'Mi tarjeta está bloqueada.',
  'El caso está en juzgado de familia por sucesión y solicito copia de extractos.',
  'El bien automotor figura pignorado a favor del banco y solicito levantamiento de prenda.'
];

for (const text of negativeContextInputs) {
  assert.equal(
    isValidEmbargoContext(text),
    false,
    `isValidEmbargoContext DEBE retornar false para: "${text}"`
  );
}
console.log(`✓ 1a. isValidEmbargoContext rechazó ${negativeContextInputs.length}/${negativeContextInputs.length} falsos positivos y bloqueos operativos`);

const positiveContextInputs: Array<{ text: string; expectedDesembargo: boolean }> = [
  { text: 'El cliente manifiesta que su cuenta de ahorros presenta un bloqueo debido a una orden de embargo judicial.', expectedDesembargo: false },
  { text: 'Solicita información sobre el embargo aplicado a los recursos de su cuenta.', expectedDesembargo: false },
  { text: 'El cliente solicita el levantamiento del embargo de su cuenta bancaria.', expectedDesembargo: true },
  { text: 'Manifiesta que la autoridad judicial ordenó el desembargo de sus recursos, pero el banco todavía no libera el dinero.', expectedDesembargo: true },
  { text: 'Solicita verificar la retención de dinero realizada por concepto de embargo.', expectedDesembargo: false },
  { text: 'El cliente informa que ya cuenta con el oficio de desembargo y solicita que se liberen los recursos.', expectedDesembargo: true },
  { text: 'Embargo judicial aplicado a cuenta de ahorros.', expectedDesembargo: false },
  { text: 'Solicito el desembargo de mi cuenta.', expectedDesembargo: true },
  { text: 'El dinero fue retenido por orden de embargo.', expectedDesembargo: false },
  { text: 'Solicito levantar el embargo de mis recursos.', expectedDesembargo: true },
  { text: 'El banco no ha aplicado el oficio de desembargo.', expectedDesembargo: true },
  { text: 'Solicito información sobre el embargo de mi cuenta bancaria.', expectedDesembargo: false },
  { text: 'Solicito reintegro de recursos después de un desembargo judicial.', expectedDesembargo: true },
  { text: 'Solicito desbloqueo de recursos afectados por embargo en mi cuenta.', expectedDesembargo: true },
  { text: 'Se ordenó la terminación y cancelación de la medida de embargo sobre mi cuenta.', expectedDesembargo: true },
  { text: 'Inmovilización de fondos por embargo coactivo de la DIAN en cuenta corriente.', expectedDesembargo: false },
  { text: 'El cliente manifiesta que realizó un pago. Sin embargo, solicita revisar el embargo judicial aplicado a su cuenta.', expectedDesembargo: false }
];

for (const item of positiveContextInputs) {
  assert.equal(
    isValidEmbargoContext(item.text),
    true,
    `isValidEmbargoContext DEBE retornar true para: "${item.text}"`
  );
  assert.equal(
    isDesembargoContext(item.text),
    item.expectedDesembargo,
    `isDesembargoContext esperado=${item.expectedDesembargo} para: "${item.text}"`
  );
}
console.log(`✓ 1b. isValidEmbargoContext e isDesembargoContext validaron ${positiveContextInputs.length}/${positiveContextInputs.length} casos positivos y mixtos`);

// ---------------------------------------------------------------------------
// 2. Casos NEGATIVOS obligatorios (Sección 3 y Sección 7)
// ---------------------------------------------------------------------------
const negativePipelineCases: Array<{
  name: string;
  text: string;
  expectedCategory?: string;
}> = [
  {
    name: 'Sec 3 Caso 1 - Pago sin actualizar + Sin embargo',
    text: 'El cliente manifiesta que realizó el pago de su obligación. Sin embargo, el saldo todavía no se actualiza.',
    expectedCategory: 'PAGOS / ABONOS'
  },
  {
    name: 'Sec 3 Caso 2 - Sin embargo + tarjeta de crédito',
    text: 'Sin embargo, solicito que revisen nuevamente mi tarjeta de crédito.'
  },
  {
    name: 'Sec 3 Caso 3 - Inconveniente sin solucionar + sin embargo',
    text: 'El banco no ha solucionado mi inconveniente, sin embargo, espero una respuesta.'
  },
  {
    name: 'Sec 3 Caso 4 - Sin embargo + aplicar pago realizado',
    text: 'Sin embargo, solicito que se aplique correctamente el pago realizado.',
    expectedCategory: 'PAGOS / ABONOS'
  },
  {
    name: 'Sec 3 Caso 5 - Sin embargo + condiciones de mi crédito',
    text: 'Sin embargo, solicito revisar las condiciones de mi crédito.'
  },
  {
    name: 'Sec 7 Neg 1 - Sin embargo revisar tarjeta',
    text: 'Sin embargo, solicito revisar mi tarjeta.'
  },
  {
    name: 'Sec 7 Neg 2 - Pago realizado; sin embargo no se refleja',
    text: 'El pago fue realizado; sin embargo, no se refleja.',
    expectedCategory: 'PAGOS / ABONOS'
  },
  {
    name: 'Sec 7 Neg 3 - Sin embargo información sobre mi crédito',
    text: 'Sin embargo, necesito información sobre mi crédito.'
  },
  {
    name: 'Sec 7 Neg 4 - No obstante revisar cuenta',
    text: 'No obstante, solicito revisar mi cuenta.'
  },
  {
    name: 'Sec 7 Neg 5 - Retención por validación de seguridad',
    text: 'La operación quedó retenida por validación de seguridad.'
  },
  {
    name: 'Sec 7 Neg 6 - Tarjeta bloqueada',
    text: 'Mi tarjeta está bloqueada.',
    expectedCategory: 'TARJETAS'
  },
  {
    name: 'Variante espacio doble / salto de línea / coma en sin embargo',
    text: 'Sin  embargo, el pago realizado ayer todavía no se ve aplicado en mi obligación.',
    expectedCategory: 'PAGOS / ABONOS'
  },
  {
    name: 'Variante salto de línea en sin\\nembargo',
    text: 'Realicé un pago ayer.\nSin\nembargo, el abono no aparece reflejado en mi tarjeta de crédito.',
    expectedCategory: 'PAGOS / ABONOS'
  },
  {
    name: 'Variante coma en sin, embargo',
    text: 'Sin, embargo, realicé el pago de mi crédito de consumo ayer y todavía no se refleja.',
    expectedCategory: 'PAGOS / ABONOS'
  },
  {
    name: 'Juzgado sin embargo real (sucesión + extractos)',
    text: 'El caso está en juzgado de familia por sucesión y solicito copia de extractos bancarios.',
    expectedCategory: 'INFORMACIÓN Y DOCUMENTOS'
  }
];

for (const tc of negativePipelineCases) {
  const { analysis } = analyze(tc.text);
  assert.notEqual(
    analysis.categoria_principal,
    'EMBARGOS',
    `[${tc.name}] NO debe clasificarse como EMBARGOS (obtuvo ${analysis.categoria_principal} > ${analysis.subcategoria})`
  );
  if (tc.expectedCategory) {
    assert.equal(
      analysis.categoria_principal,
      tc.expectedCategory,
      `[${tc.name}] Esperaba ${tc.expectedCategory}, obtuvo ${analysis.categoria_principal}`
    );
  }
  console.log(`  ✓ [NEG] ${tc.name} -> ${analysis.categoria_principal} > ${analysis.subcategoria}`);
}

// ---------------------------------------------------------------------------
// 3. Casos POSITIVOS obligatorios (Sección 4 y Sección 7)
// ---------------------------------------------------------------------------
const positivePipelineCases: Array<{
  name: string;
  text: string;
  expectedSubcategory: 'APLICACIÓN DE EMBARGO' | 'DESEMBARGO';
}> = [
  {
    name: 'Sec 4 Caso 1 - Bloqueo cuenta de ahorros por orden de embargo judicial',
    text: 'El cliente manifiesta que su cuenta de ahorros presenta un bloqueo debido a una orden de embargo judicial.',
    expectedSubcategory: 'APLICACIÓN DE EMBARGO'
  },
  {
    name: 'Sec 4 Caso 2 - Información sobre embargo aplicado a recursos',
    text: 'Solicita información sobre el embargo aplicado a los recursos de su cuenta.',
    expectedSubcategory: 'APLICACIÓN DE EMBARGO'
  },
  {
    name: 'Sec 4 Caso 3 - Levantamiento del embargo de cuenta bancaria',
    text: 'El cliente solicita el levantamiento del embargo de su cuenta bancaria.',
    expectedSubcategory: 'DESEMBARGO'
  },
  {
    name: 'Sec 4 Caso 4 - Autoridad judicial ordenó desembargo sin liberar dinero',
    text: 'Manifiesta que la autoridad judicial ordenó el desembargo de sus recursos, pero el banco todavía no libera el dinero.',
    expectedSubcategory: 'DESEMBARGO'
  },
  {
    name: 'Sec 4 Caso 5 - Retención de dinero por concepto de embargo',
    text: 'Solicita verificar la retención de dinero realizada por concepto de embargo.',
    expectedSubcategory: 'APLICACIÓN DE EMBARGO'
  },
  {
    name: 'Sec 4 Caso 6 - Oficio de desembargo para liberar recursos',
    text: 'El cliente informa que ya cuenta con el oficio de desembargo y solicita que se liberen los recursos.',
    expectedSubcategory: 'DESEMBARGO'
  },
  {
    name: 'Sec 7 Pos 1 - Embargo judicial aplicado a cuenta de ahorros',
    text: 'Embargo judicial aplicado a cuenta de ahorros.',
    expectedSubcategory: 'APLICACIÓN DE EMBARGO'
  },
  {
    name: 'Sec 7 Pos 2 - Solicito el desembargo de mi cuenta',
    text: 'Solicito el desembargo de mi cuenta.',
    expectedSubcategory: 'DESEMBARGO'
  },
  {
    name: 'Sec 7 Pos 3 - Dinero retenido por orden de embargo',
    text: 'El dinero fue retenido por orden de embargo.',
    expectedSubcategory: 'APLICACIÓN DE EMBARGO'
  },
  {
    name: 'Sec 7 Pos 4 - Levantar el embargo de mis recursos',
    text: 'Solicito levantar el embargo de mis recursos.',
    expectedSubcategory: 'DESEMBARGO'
  },
  {
    name: 'Sec 7 Pos 5 - Banco no ha aplicado oficio de desembargo',
    text: 'El banco no ha aplicado el oficio de desembargo.',
    expectedSubcategory: 'DESEMBARGO'
  },
  {
    name: 'Sec 7 Pos 6 - Información sobre embargo de cuenta bancaria',
    text: 'Solicito información sobre el embargo de mi cuenta bancaria.',
    expectedSubcategory: 'APLICACIÓN DE EMBARGO'
  }
];

for (const tc of positivePipelineCases) {
  const { analysis } = analyze(tc.text);
  assert.equal(
    analysis.categoria_principal,
    'EMBARGOS',
    `[${tc.name}] DEBE clasificarse como EMBARGOS (obtuvo ${analysis.categoria_principal})`
  );
  assert.equal(
    analysis.subcategoria,
    tc.expectedSubcategory,
    `[${tc.name}] Esperaba subcategoría ${tc.expectedSubcategory}, obtuvo ${analysis.subcategoria}`
  );
  console.log(`  ✓ [POS] ${tc.name} -> ${analysis.categoria_principal} > ${analysis.subcategoria}`);
}

// ---------------------------------------------------------------------------
// 4. Caso MIXTO obligatorio (conector "Sin embargo" + embargo judicial real)
// ---------------------------------------------------------------------------
{
  const mixedText =
    'El cliente manifiesta que realizó un pago. Sin embargo, solicita revisar el embargo judicial aplicado a su cuenta.';
  const { analysis } = analyze(mixedText);
  assert.equal(analysis.categoria_principal, 'EMBARGOS', 'Caso mixto debe clasificarse como EMBARGOS');
  assert.equal(analysis.subcategoria, 'APLICACIÓN DE EMBARGO', 'Caso mixto debe ser APLICACIÓN DE EMBARGO');
  assert.ok(
    /sin embargo/i.test(analysis.evidencia_textual || ''),
    'El texto original (incluyendo "Sin embargo") NO debe eliminarse de la evidencia'
  );
  console.log(`  ✓ [MIXTO] Conector "Sin embargo" + embargo judicial -> ${analysis.categoria_principal} > ${analysis.subcategoria} (evidencia preservada)`);
}

// ---------------------------------------------------------------------------
// 5. Auditoría de normalizeCategoryName, validateClassificationConsistency y generatePropuestaRespuesta
// ---------------------------------------------------------------------------
{
  // normalizeCategoryName no debe activar EMBARGOS por falsos positivos
  assert.notEqual(normalizeCategoryName('Sin  embargo, solicito revisar mi tarjeta').categoria_principal, 'EMBARGOS');
  assert.notEqual(normalizeCategoryName('Sin\nembargo, el banco no responde').categoria_principal, 'EMBARGOS');
  assert.notEqual(normalizeCategoryName('Sin, embargo, considero que es incorrecto').categoria_principal, 'EMBARGOS');
  assert.notEqual(normalizeCategoryName('Sin embargo, levantamiento de prenda del vehículo').categoria_principal, 'EMBARGOS');
  assert.equal(normalizeCategoryName('EMBARGOS').categoria_principal, 'EMBARGOS');
  assert.equal(normalizeCategoryName('DESEMBARGO').subcategoria, 'DESEMBARGO');
  assert.equal(normalizeCategoryName('Embargo judicial de cuenta bancaria').categoria_principal, 'EMBARGOS');

  // validateClassificationConsistency corrige EMBARGOS erróneo de IA sin alterar ni borrar "Sin embargo" de la evidencia
  const rec: PQRInputRecord = {
    numero_expediente: 'EXP-VAL-01',
    resumen_original: '',
    descripcion_original: 'El cliente manifiesta que realizó el pago de su obligación. Sin embargo, el saldo todavía no se actualiza.'
  };
  const badAiResult = {
    expediente: 'EXP-VAL-01',
    categoria_principal: 'EMBARGOS',
    subcategoria: 'APLICACIÓN DE EMBARGO',
    resumen_requerimiento: 'Embargo en cuenta',
    intencion_cliente: 'Embargo',
    confianza: 90,
    requiere_revision_humana: false,
    producto_detectado: 'NO ESPECIFICADO',
    problema_principal: 'Embargo',
    solicitud_cliente: 'Revisar',
    evidencia_textual: rec.descripcion_original
  };
  const fixed = validateClassificationConsistency(rec, badAiResult);
  assert.equal(fixed.categoria_principal, 'PAGOS / ABONOS', 'Debe corregir falso positivo EMBARGOS a PAGOS / ABONOS');
  assert.ok(
    /sin embargo/i.test(fixed.evidencia_textual || ''),
    'Al corregir falso positivo no se debe mutar ni eliminar "Sin embargo" del texto original / evidencia'
  );

  // generatePropuestaRespuesta no debe marcar validación interna por "sin  embargo" con doble espacio
  const propFalse = generatePropuestaRespuesta(
    'Realicé el pago de mi tarjeta de crédito; sin  embargo, el abono no se refleja todavía.',
    'PAGOS / ABONOS',
    'APLICACIÓN DE PAGO',
    'TARJETA DE CRÉDITO',
    'Pago no reflejado',
    false,
    false
  );
  assert.notEqual(
    propFalse,
    'NO APLICA - REQUIERE VALIDACIÓN INTERNA.',
    'Conector "sin  embargo" no debe disparar validación interna de embargo en propuesta de respuesta'
  );

  const propMixedReal = generatePropuestaRespuesta(
    'Realicé el pago de mi obligación. Sin embargo, tengo un embargo judicial en mi cuenta de ahorros.',
    'PAGOS / ABONOS',
    'APLICACIÓN DE PAGO',
    'CUENTA DE AHORROS',
    'Embargo judicial',
    false,
    false
  );
  assert.equal(
    propMixedReal,
    'NO APLICA - REQUIERE VALIDACIÓN INTERNA.',
    'Caso mixto con embargo judicial real SÍ debe exigir validación interna'
  );

  console.log('✓ 5. Guardias en normalizeCategoryName, validateClassificationConsistency y generatePropuestaRespuesta OK');
}

console.log('\n✅ TODAS LAS PRUEBAS DE EMBARGOS Y DESEMBARGOS PASARON EXITOSAMENTE.');
