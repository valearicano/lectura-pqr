import assert from 'assert';
import {
  buildPQRSAnalysis,
  classifyPQRDeterministic,
  ETIQUETA_MENCIONA_ITAU,
  isAttachmentWithoutContext,
  PQRInputRecord
} from '../src/services/classifierEngine';
import { isValidCatalogPair } from '../src/services/catalog';
import {
  buildExportRow,
  CANONICAL_ANALYSIS_COLUMNS
} from '../src/services/excelService';
import { EnrichedPQRSRecord } from '../src/types';

function makeRecord(
  id: string,
  descripcion: string,
  overrides: Partial<PQRInputRecord> = {}
): PQRInputRecord {
  return {
    numero_expediente: id,
    resumen_original: overrides.resumen_original || '',
    descripcion_original: descripcion,
    submotivo_original: overrides.submotivo_original || '',
    producto_original: overrides.producto_original || '',
    columnas_adicionales: overrides.columnas_adicionales || {
      NO_SS: id,
      SUBMOTIVO: overrides.submotivo_original || '',
      DESC_DETALLADA: descripcion
    }
  };
}

let passed = 0;
let failed = 0;

function runTest(name: string, fn: () => void) {
  try {
    fn();
    console.log(`✅ PASS: ${name}`);
    passed++;
  } catch (err: any) {
    console.error(`❌ FAIL: ${name}`);
    console.error(`   ${err?.message || err}`);
    failed++;
  }
}

console.log('\n=== PRUEBAS DE REGRESIÓN – REDUCCIÓN DE OTRAS Y TRAZABILIDAD ===\n');

// 1. Aclaración de cobros/deuda en tarjeta sin fraude -> TARJETAS > COMPRAS Y DEVOLUCIONES (NO FRAUDES, NO OTRAS)
runTest('1. Aclaración de ajuste/deuda en tarjeta sin fraude -> TARJETAS > COMPRAS Y DEVOLUCIONES', () => {
  const rec = makeRecord(
    'REG-01',
    'No conozco la procedencia de un ajuste en mi tarjeta de crédito Mastercard y solicito aclaración de la deuda actual.'
  );
  const res = buildPQRSAnalysis(rec, classifyPQRDeterministic(rec));
  assert.strictEqual(res.categoria_principal, 'TARJETAS');
  assert.strictEqual(res.subcategoria, 'COMPRAS Y DEVOLUCIONES');
  assert.strictEqual(res.producto_detectado, 'TARJETA DE CRÉDITO');
  assert.ok(isValidCatalogPair(res.categoria_principal, res.subcategoria));
});

// 2. "No entiendo" cobro desconocido con solicitud de aclaración -> NO FRAUDES
runTest('2. Expresión "no entiendo" + "solicito aclaración" en TC NO dispara FRAUDES', () => {
  const rec = makeRecord(
    'REG-02',
    'No entiendo el detalle de los movimientos de mi tarjeta Visa del mes pasado, solicito aclaración del valor total facturado.'
  );
  const res = buildPQRSAnalysis(rec, classifyPQRDeterministic(rec));
  assert.notStrictEqual(res.categoria_principal, 'FRAUDES');
  assert.notStrictEqual(res.categoria_principal, 'OTRAS');
  assert.strictEqual(res.categoria_principal, 'TARJETAS');
  assert.strictEqual(res.subcategoria, 'COMPRAS Y DEVOLUCIONES');
});

// 3. Fraude real sigue protegido -> FRAUDES > OPERACIÓN NO RECONOCIDA
runTest('3. Negación expresa de compra ("no reconozco" / "no autoricé") conserva FRAUDES', () => {
  const rec = makeRecord(
    'REG-03',
    'No reconozco una compra por $950.000 que nunca autoricé con mi tarjeta de crédito en un comercio online.'
  );
  const res = buildPQRSAnalysis(rec, classifyPQRDeterministic(rec));
  assert.strictEqual(res.categoria_principal, 'FRAUDES');
  assert.strictEqual(res.subcategoria, 'OPERACIÓN NO RECONOCIDA');
});

// 4. Consolidación y detalle de transacciones -> INFORMACIÓN Y DOCUMENTOS > EXTRACTOS Y DOCUMENTOS
runTest('4. Consolidación y detalle de transacciones -> INFORMACIÓN Y DOCUMENTOS > EXTRACTOS Y DOCUMENTOS', () => {
  const rec = makeRecord(
    'REG-04',
    'Solicito consolidación y detalle de transacciones realizadas con mi tarjeta de crédito durante el último semestre.'
  );
  const res = buildPQRSAnalysis(rec, classifyPQRDeterministic(rec));
  assert.strictEqual(res.categoria_principal, 'INFORMACIÓN Y DOCUMENTOS');
  assert.strictEqual(res.subcategoria, 'EXTRACTOS Y DOCUMENTOS');
  assert.strictEqual(res.producto_detectado, 'TARJETA DE CRÉDITO');
});

// 5. Diferir / pasar a cuotas compra en TC -> TARJETAS > DIFERIDOS Y FINANCIACIÓN
runTest('5. Pasar a 12 cuotas transacción de TC -> TARJETAS > DIFERIDOS Y FINANCIACIÓN', () => {
  const rec = makeRecord(
    'REG-05',
    'Quisiera pasar a 12 cuotas una transacción que quedó a una sola cuota en mi TC.'
  );
  const res = buildPQRSAnalysis(rec, classifyPQRDeterministic(rec));
  assert.strictEqual(res.categoria_principal, 'TARJETAS');
  assert.strictEqual(res.subcategoria, 'DIFERIDOS Y FINANCIACIÓN');
  assert.strictEqual(res.producto_detectado, 'TARJETA DE CRÉDITO');
});

// 6. Tarjeta no migrada / no expedida / no recibida (contexto Itaú) -> TARJETAS > PLÁSTICO Y BLOQUEO
runTest('6. Tarjeta no migrada ni expedida tras migración Itaú -> TARJETAS > PLÁSTICO Y BLOQUEO + etiqueta Itaú', () => {
  const rec = makeRecord(
    'REG-06',
    'Mi tarjeta de crédito no fue migrada ni expedida después del cambio desde Itaú y sigo sin recibirla.'
  );
  const res = buildPQRSAnalysis(rec, classifyPQRDeterministic(rec));
  assert.strictEqual(res.categoria_principal, 'TARJETAS');
  assert.strictEqual(res.subcategoria, 'PLÁSTICO Y BLOQUEO');
  assert.strictEqual(res.producto_detectado, 'TARJETA DE CRÉDITO');
  assert.ok(res.etiquetas_informativas?.includes(ETIQUETA_MENCIONA_ITAU));
});

// 7. Reducción de límite de tarjeta -> TARJETAS > CUPO Y AVANCES
runTest('7. Reducir límite de tarjeta Mastercard -> TARJETAS > CUPO Y AVANCES', () => {
  const rec = makeRecord(
    'REG-07',
    'Necesito reducir el límite de mi tarjeta Mastercard porque me asignaron un monto demasiado alto.'
  );
  const res = buildPQRSAnalysis(rec, classifyPQRDeterministic(rec));
  assert.strictEqual(res.categoria_principal, 'TARJETAS');
  assert.strictEqual(res.subcategoria, 'CUPO Y AVANCES');
  assert.strictEqual(res.producto_detectado, 'TARJETA DE CRÉDITO');
});

// 8. Demora / falta de respuesta -> SERVICIO / ATENCIÓN > TIEMPOS DE RESPUESTA
runTest('8. Espera sin respuesta a radicado -> SERVICIO / ATENCIÓN > TIEMPOS DE RESPUESTA', () => {
  const rec = makeRecord(
    'REG-08',
    'Llevo más de 20 días esperando respuesta a mi radicado anterior y nadie me contesta.'
  );
  const res = buildPQRSAnalysis(rec, classifyPQRDeterministic(rec));
  assert.strictEqual(res.categoria_principal, 'SERVICIO / ATENCIÓN');
  assert.strictEqual(res.subcategoria, 'TIEMPOS DE RESPUESTA');
});

// 9. Inconformidad con solución de respuesta anterior (sin demora) -> NO confundir con TIEMPOS DE RESPUESTA
runTest('9. Inconformidad con solución de respuesta anterior sobre atención -> ATENCIÓN ASESOR Y SUCURSAL (NO TIEMPOS DE RESPUESTA)', () => {
  const rec = makeRecord(
    'REG-09',
    'No estoy conforme con la solución que me dieron en el radicado 2026-8891 sobre la mala orientación recibida por el funcionario en la oficina.'
  );
  const res = buildPQRSAnalysis(rec, classifyPQRDeterministic(rec));
  assert.strictEqual(res.categoria_principal, 'SERVICIO / ATENCIÓN');
  assert.strictEqual(res.subcategoria, 'ATENCIÓN ASESOR Y SUCURSAL');
  assert.notStrictEqual(res.subcategoria, 'TIEMPOS DE RESPUESTA');
});

// 10. Adjuntos sin contexto -> REVISIÓN HUMANA > INFORMACIÓN INSUFICIENTE con confianza < 50
runTest('10. Adjuntos sin contexto ("Adjunto", "Se anexa", "Ver correo", "Remito soporte", "Según documento adjunto") -> REVISIÓN HUMANA (confianza < 50)', () => {
  const samples = [
    'Adjunto',
    'Se anexa soporte para su revisión',
    'Ver correo anterior y documento adjunto.',
    'Remito soporte',
    'Según documento adjunto'
  ];
  for (const text of samples) {
    assert.strictEqual(isAttachmentWithoutContext(text), true, `Debió detectarse adjunto sin contexto: "${text}"`);
    const rec = makeRecord(`REG-10-${text.slice(0, 6)}`, text);
    const res = buildPQRSAnalysis(rec, classifyPQRDeterministic(rec));
    assert.strictEqual(res.categoria_principal, 'REVISIÓN HUMANA', `Falló categoría para "${text}"`);
    assert.strictEqual(res.subcategoria, 'INFORMACIÓN INSUFICIENTE', `Falló subcategoría para "${text}"`);
    assert.ok(res.confianza < 50, `Confianza debe ser < 50 para "${text}", recibido: ${res.confianza}`);
    assert.strictEqual(res.requiere_revision, true, `Debe requerir revisión humana para "${text}"`);
  }
  // Ensure attachment WITH substantive banking content is NOT treated as attachment-only
  assert.strictEqual(
    isAttachmentWithoutContext('Realicé el pago de la cuota mensual y no se refleja. Adjunto comprobante.'),
    false
  );
});

// 11. Múltiples solicitudes: prioriza impacto económico real sobre consulta informativa
runTest('11. Múltiples solicitudes: doble cobro en restaurante con TC prevalece sobre consulta informativa de movimientos', () => {
  const rec = makeRecord(
    'REG-11',
    'Me cobraron doble en un restaurante con mi tarjeta de crédito Visa y además quiero saber cómo consultar mis movimientos en línea.'
  );
  const res = buildPQRSAnalysis(rec, classifyPQRDeterministic(rec));
  assert.strictEqual(res.categoria_principal, 'TARJETAS');
  assert.strictEqual(res.subcategoria, 'COMPRAS Y DEVOLUCIONES');
  assert.strictEqual(res.producto_detectado, 'TARJETA DE CRÉDITO');
});

// 12. Caso genuinamente atípico permanece en OTRAS con evidencia fiel, motivo concreto y calibración BAJO + revisión humana (Regla 5)
runTest('12. Caso genuinamente atípico -> OTRAS con evidencia original completa, motivo concreto y calibración BAJO + SI', () => {
  const fullDesc =
    'Quisiera que el banco evalúe un convenio cultural para patrocinar las olimpiadas escolares del municipio en noviembre y apoyar con logística comunitaria.';
  const rec = makeRecord('REG-12', fullDesc);
  const res = buildPQRSAnalysis(rec, classifyPQRDeterministic(rec));
  assert.strictEqual(res.categoria_principal, 'OTRAS');
  assert.strictEqual(res.subcategoria, 'CASOS ATÍPICOS');
  assert.strictEqual(res.nivel_confianza, 'Baja', 'Regla 5: OTRAS / CASOS ATÍPICOS debe marcar nivel de confianza BAJO');
  assert.strictEqual(res.requiere_revision, true, 'Regla 5: OTRAS / CASOS ATÍPICOS debe marcar REQUIERE REVISIÓN = SI');
  assert.strictEqual(res.evidencia_textual, fullDesc, 'Debe conservar la descripción original completa como evidencia');
  assert.ok(res.motivo_permanencia_otras && res.motivo_permanencia_otras.includes('genuinamente atípico'));
  assert.ok(res.motivo_permanencia_otras!.includes('olimpiadas escolares') || res.motivo_permanencia_otras!.includes('patrocinar'));
  assert.ok(!res.problema_principal.includes('Requerimiento bancario atípico'));
  assert.ok(!res.motivo_permanencia_otras!.includes('Solicitud particular'));
});

// 13. Diferenciación OTRAS: relato ambiguo/no interpretable marca baja confianza y revisión humana sin inventar motivos
runTest('13. Diferenciación OTRAS: relato ambiguo/no interpretable marca baja confianza y revisión humana sin inventar motivos', () => {
  const vagueDesc =
    'Solicito comedidamente que me colaboren revisando mi caso porque no sé qué pasó con eso.';
  const rec = makeRecord('REG-13-AMB', vagueDesc);
  const res = buildPQRSAnalysis(rec, classifyPQRDeterministic(rec));
  assert.strictEqual(res.categoria_principal, 'OTRAS');
  assert.strictEqual(res.subcategoria, 'CASOS ATÍPICOS');
  assert.ok(res.confianza < 70, `Confianza debe reflejar incertidumbre (< 70), recibido: ${res.confianza}`);
  assert.strictEqual(res.nivel_confianza, 'Baja');
  assert.strictEqual(res.requiere_revision, true, 'Caso no interpretable debe quedar marcado para revisión humana');
  assert.strictEqual(res.evidencia_textual, vagueDesc, 'Debe conservar la descripción original completa como evidencia');
  assert.ok(res.motivo_permanencia_otras?.includes('no interpretable con certeza'));
});

// 14. Exportación única unificada: exactamente 10 columnas canónicas, incluye TODOS los expedientes (incluidos OTRAS) sin archivo aparte
runTest('14. Preservación de CDT/PAGOS + archivo Excel único unificado (10 columnas canónicas exactas con OTRAS incluido)', () => {
  const recCdt = makeRecord('REG-14-CDT', 'No puedo visualizar mi CDT en la banca virtual desde ayer.', {
    producto_original: 'CDT'
  });
  const recPago = makeRecord('REG-14-PAGO', 'Pagué mi tarjeta de crédito ayer y no se ve reflejado el pago.');
  const otrasDesc =
    'Solicitamos evaluar una alianza comunitaria para patrocinar el torneo deportivo escolar del municipio el próximo semestre.';
  const recOtras = makeRecord('REG-14-OTR', otrasDesc);

  const enriched: EnrichedPQRSRecord[] = [recCdt, recPago, recOtras].map(r => ({
    id: r.numero_expediente,
    numero_expediente: r.numero_expediente,
    resumen_original: r.resumen_original || '',
    descripcion_original: r.descripcion_original,
    columnas_adicionales: r.columnas_adicionales,
    analisis: buildPQRSAnalysis(r, classifyPQRDeterministic(r))
  }));

  assert.strictEqual(enriched[0].analisis?.categoria_principal, 'CDT');
  assert.strictEqual(enriched[0].analisis?.subcategoria, 'VISUALIZACIÓN');
  assert.strictEqual(enriched[1].analisis?.categoria_principal, 'PAGOS / ABONOS');
  assert.strictEqual(enriched[1].analisis?.subcategoria, 'APLICACIÓN DE PAGO');
  assert.strictEqual(enriched[2].analisis?.categoria_principal, 'OTRAS');

  // Verify exact 11 canonical columns (including Motivo de revisión, no MOTIVO EN OTRAS extra column)
  assert.strictEqual(CANONICAL_ANALYSIS_COLUMNS.length, 11);
  assert.strictEqual(CANONICAL_ANALYSIS_COLUMNS[CANONICAL_ANALYSIS_COLUMNS.length - 1], 'Tipo de caso');
  assert.ok((CANONICAL_ANALYSIS_COLUMNS as readonly string[]).includes('Motivo de revisión'));
  assert.ok(!(CANONICAL_ANALYSIS_COLUMNS as readonly string[]).includes('MOTIVO EN OTRAS'));

  const unifiedRows = enriched.map(item => buildExportRow(item));
  assert.strictEqual(unifiedRows.length, 3, 'El Excel único debe contener TODOS los expedientes procesados');
  assert.strictEqual(unifiedRows[0]['CATEGORIA PRINCIPAL'], 'CDT');
  assert.strictEqual(unifiedRows[1]['CATEGORIA PRINCIPAL'], 'PAGOS / ABONOS');
  assert.strictEqual(unifiedRows[2]['CATEGORIA PRINCIPAL'], 'OTRAS');
  assert.strictEqual(unifiedRows[2]['SUBCATEGORIA IA'], 'CASOS ATÍPICOS');
  assert.strictEqual(unifiedRows[2]['EVIDENCIA'], otrasDesc, 'EVIDENCIA en Excel debe conservar descripción original completa para OTRAS');
  assert.ok(!('MOTIVO EN OTRAS' in unifiedRows[2]), 'No debe existir columna extra MOTIVO EN OTRAS en el Excel');
});

console.log(`\nResumen regresión OTRAS: ${passed} pasaron, ${failed} fallaron.`);
if (failed > 0) {
  process.exit(1);
}
