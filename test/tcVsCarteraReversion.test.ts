import assert from 'node:assert/strict';
import {
  buildPQRSAnalysis,
  classifyPQRDeterministic,
  esTarjetaCredito,
  normalizeCategoryName,
  validateClassificationConsistency
} from '../src/services/classifierEngine.ts';
import { validateCatalogPair } from '../src/services/catalog.ts';

function makeRecord(id: string, descripcion: string, producto = '', submotivo = '') {
  return {
    numero_expediente: id,
    descripcion_original: descripcion,
    producto_original: producto,
    resumen_original: '',
    submotivo_original: submotivo
  };
}

function classify(id: string, descripcion: string, producto = '', submotivo = '') {
  const rec = makeRecord(id, descripcion, producto, submotivo);
  const raw = classifyPQRDeterministic(rec);
  const analysis = buildPQRSAnalysis(rec, raw);
  const validPair = validateCatalogPair(analysis.categoria_principal || '', analysis.subcategoria || '');
  assert.equal(
    validPair.valid,
    true,
    `[${id}] debe devolver una combinación válida del catálogo vigente, obtuvo: ${analysis.categoria_principal} > ${analysis.subcategoria}`
  );
  return analysis;
}

console.log('=== PRUEBAS REGLA A (TARJETA NUNCA ES CARTERA) Y REGLA B (REVERSIÓN) ===');

// ---------------------------------------------------------------------------
// 0. PRUEBAS EXACTAS SOLICITADAS (CASOS 1 AL 8)
// ---------------------------------------------------------------------------
{
  // 1. "Hice un pago por error a mi crédito de vehículo y necesito que lo reversen" → CRÉDITOS / CARTERA › REVERSIÓN.
  const r1 = classify('REQ-001', 'Hice un pago por error a mi crédito de vehículo y necesito que lo reversen');
  assert.equal(r1.categoria_principal, 'CRÉDITOS / CARTERA');
  assert.equal(r1.subcategoria, 'REVERSIÓN');
  console.log(`  [PASS] REQ-001: ${r1.categoria_principal} > ${r1.subcategoria} (${r1.producto_detectado})`);

  // 2. "Me debitaron dos veces la cuota de mi libranza y solicito la devolución" → CRÉDITOS / CARTERA › REVERSIÓN.
  const r2 = classify('REQ-002', 'Me debitaron dos veces la cuota de mi libranza y solicito la devolución');
  assert.equal(r2.categoria_principal, 'CRÉDITOS / CARTERA');
  assert.equal(r2.subcategoria, 'REVERSIÓN');
  console.log(`  [PASS] REQ-002: ${r2.categoria_principal} > ${r2.subcategoria} (${r2.producto_detectado})`);

  // 3. "Pagué mi tarjeta de crédito dos veces y quiero que me devuelvan el dinero" → PAGOS / ABONOS, nunca CARTERA.
  const r3 = classify('REQ-003', 'Pagué mi tarjeta de crédito dos veces y quiero que me devuelvan el dinero');
  assert.equal(r3.categoria_principal, 'PAGOS / ABONOS');
  assert.equal(r3.subcategoria, 'APLICACIÓN DE PAGO');
  assert.notEqual(r3.categoria_principal, 'CRÉDITOS / CARTERA');
  assert.equal(r3.producto_detectado, 'TARJETA DE CRÉDITO');
  console.log(`  [PASS] REQ-003: ${r3.categoria_principal} > ${r3.subcategoria} (${r3.producto_detectado})`);

  // 4. "En mi TC aparece un cobro doble de un comercio" → TARJETAS › COMPRAS Y DEVOLUCIONES.
  const r4 = classify('REQ-004', 'En mi TC aparece un cobro doble de un comercio');
  assert.equal(r4.categoria_principal, 'TARJETAS');
  assert.equal(r4.subcategoria, 'COMPRAS Y DEVOLUCIONES');
  assert.equal(r4.producto_detectado, 'TARJETA DE CRÉDITO');
  console.log(`  [PASS] REQ-004: ${r4.categoria_principal} > ${r4.subcategoria} (${r4.producto_detectado})`);

  // 5. "Pagué mi crédito de vivienda y no se ve reflejado" → PAGOS / ABONOS › APLICACIÓN DE PAGO, no REVERSIÓN.
  const r5 = classify('REQ-005', 'Pagué mi crédito de vivienda y no se ve reflejado');
  assert.equal(r5.categoria_principal, 'PAGOS / ABONOS');
  assert.equal(r5.subcategoria, 'APLICACIÓN DE PAGO');
  assert.notEqual(r5.subcategoria, 'REVERSIÓN');
  console.log(`  [PASS] REQ-005: ${r5.categoria_principal} > ${r5.subcategoria} (${r5.producto_detectado})`);

  // 6. "Hubo un pago duplicado en mi crédito" (sin pedir devolución) → no REVERSIÓN.
  const r6 = classify('REQ-006', 'Hubo un pago duplicado en mi crédito');
  assert.notEqual(r6.subcategoria, 'REVERSIÓN');
  assert.equal(r6.categoria_principal, 'PAGOS / ABONOS');
  assert.equal(r6.subcategoria, 'APLICACIÓN DE PAGO');
  console.log(`  [PASS] REQ-006: ${r6.categoria_principal} > ${r6.subcategoria} (${r6.producto_detectado})`);

  // 7. "Tengo una Visa y una libranza; el cobro doble fue en la libranza y pido que lo reversen" → CRÉDITOS / CARTERA › REVERSIÓN.
  const r7 = classify('REQ-007', 'Tengo una Visa y una libranza; el cobro doble fue en la libranza y pido que lo reversen');
  assert.equal(r7.categoria_principal, 'CRÉDITOS / CARTERA');
  assert.equal(r7.subcategoria, 'REVERSIÓN');
  assert.equal(r7.producto_detectado, 'LIBRANZA');
  console.log(`  [PASS] REQ-007: ${r7.categoria_principal} > ${r7.subcategoria} (${r7.producto_detectado})`);

  // 8. "Quiero la devolución de una compra con mi tarjeta de crédito" → TARJETAS › COMPRAS Y DEVOLUCIONES.
  const r8 = classify('REQ-008', 'Quiero la devolución de una compra con mi tarjeta de crédito');
  assert.equal(r8.categoria_principal, 'TARJETAS');
  assert.equal(r8.subcategoria, 'COMPRAS Y DEVOLUCIONES');
  assert.equal(r8.producto_detectado, 'TARJETA DE CRÉDITO');
  console.log(`  [PASS] REQ-008: ${r8.categoria_principal} > ${r8.subcategoria} (${r8.producto_detectado})`);
}

// ---------------------------------------------------------------------------
// 1. FUNCIÓN COMPARTIDA esTarjetaCredito (LÍMITE DE PALABRA, DÉBITO, MIXTOS)
// ---------------------------------------------------------------------------
{
  assert.equal(esTarjetaCredito('En mi TC aparece un cobro'), true, 'TC con límite de palabra debe detectarse');
  assert.equal(esTarjetaCredito('Pagué mi crédito de consumo, etc. y necesito ayuda'), false, '"etc" no debe coincidir con TC');
  assert.equal(esTarjetaCredito('Retiro en cajero con tarjeta débito'), false, 'tarjeta débito no es tarjeta de crédito');
  assert.equal(esTarjetaCredito('Tengo una Mastercard y un pago mínimo elevado'), true, 'Mastercard y pago mínimo son tarjeta');
  assert.equal(esTarjetaCredito('Cargo con Diners en datáfono'), true, 'Diners y datáfono son tarjeta');
  assert.equal(esTarjetaCredito('Tengo una Visa y una libranza; el cobro doble fue en la libranza y pido que lo reversen'), false, 'acción en libranza -> cartera');
  assert.equal(esTarjetaCredito('Tengo una Visa y una libranza; el cobro doble fue en la Visa y pido que lo devuelvan'), true, 'acción en Visa -> tarjeta');
  console.log('  [PASS] esTarjetaCredito: límites de palabra, débito y resolución de productos mixtos OK');

  // Caso ambiguo con señales de tarjeta y cartera sin aclarar sobre cuál pide la acción -> Revisión humana
  const rAmb = classify('AMB-001', 'Tengo una Visa y una libranza y necesito ayuda con un pago duplicado');
  assert.equal(rAmb.categoria_principal, 'REVISIÓN HUMANA');
  assert.equal(rAmb.requiere_revision, true);
  console.log(`  [PASS] AMB-001 (ambiguo tarjeta + cartera): ${rAmb.categoria_principal} > ${rAmb.subcategoria}`);
}

// ---------------------------------------------------------------------------
// 2. normalizeCategoryName (GUARDA TARJETA Y SIN REVERSIÓN POR PAGO DOBLE / MÍNIMO VITAL)
// ---------------------------------------------------------------------------
{
  const n1 = normalizeCategoryName('CREDITO PAGO DOBLE');
  assert.notEqual(n1.subcategoria, 'REVERSIÓN', 'normalizeCategoryName no debe asignar REVERSIÓN solo por PAGO DOBLE');

  const n2 = normalizeCategoryName('CREDITO MINIMO VITAL');
  assert.notEqual(n2.subcategoria, 'REVERSIÓN', 'normalizeCategoryName no debe asignar REVERSIÓN solo por MINIMO VITAL');

  const n3 = normalizeCategoryName('TC CREDITO PAGO DUPLICADO');
  assert.notEqual(n3.categoria_principal, 'CRÉDITOS / CARTERA', 'normalizeCategoryName debe aplicar guarda de tarjeta antes de CARTERA');
  assert.equal(n3.categoria_principal, 'PAGOS / ABONOS');

  const n4 = normalizeCategoryName('TARJETA VISA INTERESES CREDITO');
  assert.notEqual(n4.categoria_principal, 'CRÉDITOS / CARTERA');
  assert.equal(n4.categoria_principal, 'COMISIONES Y COBROS');

  const n5 = normalizeCategoryName('TARJETA DE CREDITO DEBITO AUTOMATICO');
  assert.equal(n5.categoria_principal, 'PAGOS / ABONOS');
  assert.equal(n5.subcategoria, 'DÉBITOS AUTOMÁTICOS');
  console.log('  [PASS] normalizeCategoryName: guarda TC y exclusión PAGO DOBLE / MINIMO VITAL OK');
}

// ---------------------------------------------------------------------------
// 3. COBERTURA ADICIONAL DE TARJETA DE CRÉDITO (NUNCA CRÉDITOS / CARTERA)
// ---------------------------------------------------------------------------
const tcCases = [
  {
    id: 'TC-001',
    desc: 'Pagué mi tarjeta de crédito y no veo reflejado el pago',
    expectedCat: 'PAGOS / ABONOS',
    expectedSub: 'APLICACIÓN DE PAGO'
  },
  {
    id: 'TC-002',
    desc: 'Me cobraron dos veces el pago de mi tarjeta',
    expectedCat: 'PAGOS / ABONOS',
    expectedSub: 'APLICACIÓN DE PAGO'
  },
  {
    id: 'TC-003',
    desc: 'Solicito reversar un pago realizado a mi tarjeta de crédito',
    expectedCat: 'PAGOS / ABONOS',
    expectedSub: 'APLICACIÓN DE PAGO'
  },
  {
    id: 'TC-004',
    desc: 'No estoy de acuerdo con los intereses cobrados en mi tarjeta',
    expectedCat: 'COMISIONES Y COBROS',
    expectedSub: 'INTERESES'
  },
  {
    id: 'TC-005',
    desc: 'Solicito devolución de un cobro realizado a mi tarjeta',
    expectedCat: 'TARJETAS',
    expectedSub: 'COMPRAS Y DEVOLUCIONES'
  },
  {
    id: 'TC-006',
    desc: 'Me debitaron automáticamente dos veces el pago de mi tarjeta de crédito',
    expectedCat: 'PAGOS / ABONOS',
    expectedSub: 'DÉBITOS AUTOMÁTICOS'
  },
  {
    id: 'TC-007',
    desc: 'No reconozco una compra realizada en mi TC por valor de $500.000',
    expectedCat: 'FRAUDES',
    expectedSub: 'OPERACIÓN NO RECONOCIDA'
  }
];

for (const tc of tcCases) {
  const res = classify(tc.id, tc.desc);
  assert.notEqual(
    res.categoria_principal,
    'CRÉDITOS / CARTERA',
    `[${tc.id}] PROHIBIDO clasificar tarjeta de crédito en CRÉDITOS / CARTERA (obtuvo ${res.categoria_principal} > ${res.subcategoria})`
  );
  assert.equal(res.producto_detectado, 'TARJETA DE CRÉDITO');
  assert.equal(res.categoria_principal, tc.expectedCat);
  assert.equal(res.subcategoria, tc.expectedSub);
  console.log(`  [PASS] ${tc.id}: ${res.categoria_principal} > ${res.subcategoria} (${res.producto_detectado})`);
}

// ---------------------------------------------------------------------------
// 4. CASOS VÁLIDOS DE CRÉDITOS / CARTERA > REVERSIÓN (REGLA B — 3 CONDICIONES)
// ---------------------------------------------------------------------------
const validReversionCases = [
  {
    id: 'REV-OK-001',
    desc: 'Realicé un pago a mi crédito por error y necesito que sea reversado.',
    expectedProd: 'CRÉDITO / CARTERA'
  },
  {
    id: 'REV-OK-002',
    desc: 'Solicito la devolución del pago que ingresó a mi crédito.',
    expectedProd: 'CRÉDITO / CARTERA'
  },
  {
    id: 'REV-OK-003',
    desc: 'Deseo anular el abono realizado a mi leasing.',
    expectedProd: 'LEASING'
  },
  {
    id: 'REV-OK-004',
    desc: 'Me debitaron dos veces la cuota de la libranza y pido que me devuelvan una.',
    expectedProd: 'LIBRANZA'
  },
  {
    id: 'REV-OK-005',
    desc: 'Necesito que el dinero del pago de mi crédito vuelva a mi cuenta',
    expectedProd: 'CRÉDITO / CARTERA'
  }
];

for (const c of validReversionCases) {
  const res = classify(c.id, c.desc);
  assert.equal(res.categoria_principal, 'CRÉDITOS / CARTERA');
  assert.equal(res.subcategoria, 'REVERSIÓN');
  assert.equal(res.producto_detectado, c.expectedProd);
  console.log(`  [PASS] ${c.id}: ${res.categoria_principal} > ${res.subcategoria} (${res.producto_detectado})`);
}

// ---------------------------------------------------------------------------
// 5. CASOS PROHIBIDOS EN CRÉDITOS / CARTERA > REVERSIÓN
// ---------------------------------------------------------------------------
const forbiddenReversionCases = [
  {
    id: 'REV-NO-001',
    desc: 'Hice un pago a mi crédito de vivienda pero todavía no aparece aplicado en el saldo',
    expectedCat: 'PAGOS / ABONOS',
    expectedSub: 'APLICACIÓN DE PAGO'
  },
  {
    id: 'REV-NO-002',
    desc: 'Necesito rastrear un pago de mi crédito de consumo y validar dónde quedó aplicado',
    expectedCat: 'PAGOS / ABONOS',
    expectedSub: 'APLICACIÓN DE PAGO'
  },
  {
    id: 'REV-NO-003',
    desc: 'Solicito trasladar un pago de mi crédito de consumo a mi crédito de vivienda',
    expectedCat: 'CRÉDITOS / CARTERA',
    expectedSub: 'REAPLICACIONES'
  },
  {
    id: 'REV-NO-004',
    desc: 'Solicito corregir la aplicación de un pago en mi crédito de vivienda para abono a capital',
    expectedCat: 'CRÉDITOS / CARTERA',
    expectedSub: 'REAPLICACIONES'
  },
  {
    id: 'REV-NO-005',
    desc: 'Solicito reliquidación y aclaración de saldo de mi crédito de vivienda por un error en el ajuste',
    expectedCat: 'CRÉDITOS / CARTERA',
    expectedSub: 'ESTADO DE OBLIGACIÓN / SALDOS'
  },
  {
    id: 'REV-NO-006',
    desc: 'Solicito histórico de pagos realizados a mi crédito de libranza',
    expectedCat: 'CRÉDITOS / CARTERA',
    expectedSub: 'HISTÓRICO DE PAGO'
  },
  {
    id: 'REV-NO-007',
    desc: 'Consulto qué significa el proceso de reversión en mi crédito de consumo',
    expectedCat: 'CRÉDITOS / CARTERA',
    expectedSub: 'ESTADO DE OBLIGACIÓN / SALDOS'
  }
];

for (const c of forbiddenReversionCases) {
  const res = classify(c.id, c.desc);
  assert.notEqual(
    `${res.categoria_principal} > ${res.subcategoria}`,
    'CRÉDITOS / CARTERA > REVERSIÓN',
    `[${c.id}] PROHIBIDO clasificar como CRÉDITOS / CARTERA > REVERSIÓN`
  );
  assert.equal(res.categoria_principal, c.expectedCat);
  assert.equal(res.subcategoria, c.expectedSub);
  console.log(`  [PASS] ${c.id}: ${res.categoria_principal} > ${res.subcategoria}`);
}

// ---------------------------------------------------------------------------
// 6. VALIDACIÓN FINAL DE CONSISTENCIA (GUARD CONTRA RESULTADOS ERRÓNEOS)
// ---------------------------------------------------------------------------
{
  const rec = makeRecord('GUARD-TC-001', 'Solicito reversar un pago realizado a mi tarjeta de crédito');
  const badAiOutput = {
    expediente: 'GUARD-TC-001',
    categoria_principal: 'CRÉDITOS / CARTERA',
    subcategoria: 'REVERSIÓN',
    resumen_requerimiento: 'Reversión de pago',
    intencion_cliente: 'Reversión',
    confianza: 92,
    requiere_revision_humana: false,
    producto_detectado: 'CRÉDITO / CARTERA',
    problema_principal: 'Pago en tarjeta',
    solicitud_cliente: 'Reversar pago',
    evidencia_textual: 'reversar un pago realizado a mi tarjeta de crédito'
  };
  const guarded = validateClassificationConsistency(rec, badAiOutput);
  assert.notEqual(guarded.categoria_principal, 'CRÉDITOS / CARTERA');
  assert.equal(guarded.producto_detectado, 'TARJETA DE CRÉDITO');
  console.log(`  [PASS] GUARD-TC-001: bloqueó CRÉDITOS/CARTERA -> ${guarded.categoria_principal} > ${guarded.subcategoria} (${guarded.producto_detectado})`);
}

{
  const rec = makeRecord('GUARD-REV-001', 'Hubo un pago duplicado en mi crédito');
  const badAiOutput = {
    expediente: 'GUARD-REV-001',
    categoria_principal: 'CRÉDITOS / CARTERA',
    subcategoria: 'REVERSIÓN',
    resumen_requerimiento: 'Pago duplicado',
    intencion_cliente: 'Reportar pago duplicado',
    confianza: 90,
    requiere_revision_humana: false,
    producto_detectado: 'CRÉDITO / CARTERA',
    problema_principal: 'Pago duplicado',
    solicitud_cliente: 'Revisar pago duplicado',
    evidencia_textual: 'pago duplicado en mi crédito'
  };
  const guarded = validateClassificationConsistency(rec, badAiOutput);
  assert.equal(guarded.categoria_principal, 'PAGOS / ABONOS');
  assert.equal(guarded.subcategoria, 'APLICACIÓN DE PAGO');
  console.log(`  [PASS] GUARD-REV-001: bloqueó REVERSIÓN sin devolución expresa -> ${guarded.categoria_principal} > ${guarded.subcategoria}`);
}

console.log('\n✅ TODAS LAS PRUEBAS REGLA A Y REGLA B PASARON EXITOSAMENTE.');
