import assert from 'node:assert/strict';
import {
  cleanTextForClassification,
  extractCleanEvidence
} from '../src/services/textNormalizer';
import {
  buildPQRSAnalysis,
  classifyPQRDeterministic,
  detectProduct,
  hasVehicleCreditMention
} from '../src/services/classifierEngine';

function analyze(descripcion: string, overrides?: Partial<{
  numero_expediente: string;
  resumen_original: string;
  submotivo_original: string;
  producto_original: string;
}>) {
  const rec = {
    numero_expediente: overrides?.numero_expediente || 'EXP-NORM-001',
    resumen_original: overrides?.resumen_original || '',
    descripcion_original: descripcion,
    submotivo_original: overrides?.submotivo_original || '',
    producto_original: overrides?.producto_original || ''
  };
  const originalCopy = rec.descripcion_original;
  const det = classifyPQRDeterministic(rec);
  const analysis = buildPQRSAnalysis(rec, det);
  assert.equal(rec.descripcion_original, originalCopy, 'No debe mutar el texto original del expediente');
  return { rec, det, analysis };
}

console.log('=== PRUEBAS NORMALIZACIÓN, DETECCIÓN Y EVIDENCIA LIMPIA ===');

// ---------------------------------------------------------------------------
// Caso 1. Producto marcado y productos vacíos
// ---------------------------------------------------------------------------
{
  const input = 'Tarjeta de Crédito ( X) Cta. Ahorros ( ) CDT ( )';
  const cleaned = cleanTextForClassification(input);
  assert.equal(cleaned, 'Tarjeta de Crédito ( X)', 'Debe conservar la opción marcada ( X) y eliminar las vacías');

  const prod = detectProduct(input);
  assert.equal(prod, 'TARJETA DE CRÉDITO', 'Debe detectar TARJETA DE CRÉDITO');
  assert.notEqual(prod, 'CDT', 'No debe detectar CDT por casilla vacía');
  assert.notEqual(prod, 'CUENTA DE AHORROS', 'No debe detectar cuenta de ahorros por casilla vacía');

  const fullCase =
    'Tarjeta de Crédito ( X) Cta. Ahorros (   ) Cta. Corriente (  ) Fiducia (   ) CDT (   ) Crédito (  ) TC (  ) ' +
    'Solicito devolución de la cuota de manejo cobrada este mes.';
  const { analysis } = analyze(fullCase);
  assert.equal(analysis.producto_detectado, 'TARJETA DE CRÉDITO');
  assert.equal(analysis.categoria_principal, 'CUOTAS DE MANEJO');
  console.log('✓ Caso 1: Producto marcado ( X) y productos vacíos ( )');
}

// ---------------------------------------------------------------------------
// Caso 2. CDT marcado
// ---------------------------------------------------------------------------
{
  const input = 'Tarjeta de Crédito ( ) CDT (X)';
  const cleaned = cleanTextForClassification(input);
  assert.equal(cleaned, 'CDT (X)', 'Debe conservar CDT (X) y eliminar Tarjeta de Crédito ( )');

  const prod = detectProduct(input);
  assert.equal(prod, 'CDT', 'Debe detectar CDT');
  assert.notEqual(prod, 'TARJETA DE CRÉDITO', 'No debe detectar tarjeta de crédito por casilla vacía');

  const lowerX = 'Tarjeta de Crédito ( ) CDT (x) Solicito certificado de saldo de mi inversión.';
  assert.equal(detectProduct(lowerX), 'CDT', 'Debe reconocer (x) en minúscula como marcada');
  console.log('✓ Caso 2: CDT marcado (X)/(x) con Tarjeta vacía');
}

// ---------------------------------------------------------------------------
// Caso 3. CDT mencionado en la petición real
// ---------------------------------------------------------------------------
{
  const input = 'CDT ( ) El cliente solicita información sobre los rendimientos de su CDT.';
  const cleaned = cleanTextForClassification(input);
  assert.equal(
    cleaned,
    'El cliente solicita información sobre los rendimientos de su CDT.',
    'Debe eliminar únicamente CDT ( ) y conservar la mención real del CDT'
  );

  const { analysis } = analyze(input);
  assert.equal(analysis.producto_detectado, 'CDT');
  assert.equal(analysis.categoria_principal, 'CDT');
  assert.equal(analysis.subcategoria, 'RENDIMIENTOS / INTERESES');
  console.log('✓ Caso 3: CDT ( ) vacío eliminado sin perder mención real de CDT');
}

// ---------------------------------------------------------------------------
// Caso 4. Falso positivo de vehículo por autorización / automático / automatizado
// ---------------------------------------------------------------------------
{
  const input = 'El cliente solicita remitir por el canal autorizado para su tarjeta Mastercard.';
  const { analysis } = analyze(input);
  assert.notEqual(analysis.producto_detectado, 'CRÉDITO DE VEHÍCULO', 'autorizado NO debe activar CRÉDITO DE VEHÍCULO');
  assert.equal(analysis.producto_detectado, 'TARJETA DE CRÉDITO', 'Debe conservar detección de tarjeta Mastercard');

  const nonVehiclePhrases = [
    'Con autorización expresa del cliente en su cuenta de ahorros',
    'El débito automático de mi tarjeta de crédito falló',
    'El proceso automatizado generó un cobro en mi cuenta corriente'
  ];
  for (const phrase of nonVehiclePhrases) {
    assert.equal(hasVehicleCreditMention(phrase), false, `No debe detectar vehículo en: "${phrase}"`);
    assert.notEqual(detectProduct(phrase), 'CRÉDITO DE VEHÍCULO', `Producto no debe ser CRÉDITO DE VEHÍCULO en: "${phrase}"`);
  }
  console.log('✓ Caso 4: Sin falsos positivos de vehículo por autorizado/autorización/automático/automatizado');
}

// ---------------------------------------------------------------------------
// Caso 5. Detección válida de vehículo (incluyendo palabra independiente "auto")
// ---------------------------------------------------------------------------
{
  const input =
    'El cliente manifiesta inconvenientes con su crédito de vehículo y solicita revisar las condiciones de financiación.';
  const { analysis } = analyze(input);
  assert.equal(analysis.producto_detectado, 'CRÉDITO DE VEHÍCULO', 'Debe mantener la detección de CRÉDITO DE VEHÍCULO');
  assert.equal(analysis.categoria_principal, 'CONDICIONES', 'Debe conservar las reglas existentes de condiciones/crédito');

  assert.equal(hasVehicleCreditMention('Solicito revisar la cuota de mi crédito de auto este mes.'), true, 'Debe aceptar la palabra independiente auto');
  assert.equal(hasVehicleCreditMention('Recibí auto judicial de embargo en mi cuenta de ahorros.'), false, 'Auto judicial no debe interpretarse como vehículo');
  console.log('✓ Caso 5: Detección válida de crédito de vehículo y palabra independiente auto');
}

// ---------------------------------------------------------------------------
// Caso 6. Evidencia limpia
// ---------------------------------------------------------------------------
{
  const input =
    'Producto asociado a la radicación: CDT; Detalle de tu solicitud: El cliente solicita revisar los rendimientos.';
  const ev = extractCleanEvidence(input);
  assert.ok(!ev.startsWith('Producto asociado a la radicación'), 'La evidencia no debe comenzar con encabezado CRM');
  assert.ok(!/Detalle de tu solicitud/i.test(ev), 'No debe incluir etiqueta técnica Detalle de tu solicitud');
  assert.equal(ev, 'El cliente solicita revisar los rendimientos.');

  const { analysis } = analyze(input);
  assert.ok(
    !(analysis.evidencia_textual || '').startsWith('Producto asociado a la radicación'),
    'La evidencia del análisis no debe comenzar con encabezado CRM'
  );
  assert.ok(
    (analysis.evidencia_textual || '').includes('revisar los rendimientos'),
    'Debe conservar el contenido real de la solicitud'
  );
  assert.notEqual(analysis.categoria_principal, 'CDT', 'El encabezado CRM eliminado no debe forzar CDT');

  const socialInput =
    'Nombre perfil social: @usuario_prueba Impacto: Alto ( ) Medio ( ) Bajo (X) Detalle de tu solicitud: Solicito devolución de cuota de manejo de mi tarjeta de crédito.';
  const socialClean = cleanTextForClassification(socialInput);
  assert.ok(!/Nombre perfil social|Impacto:/i.test(socialClean), 'Debe retirar perfil social e impacto');
  assert.ok(socialClean.includes('Solicito devolución de cuota de manejo'));
  console.log('✓ Caso 6: Evidencia limpia sin encabezados CRM');
}

// ---------------------------------------------------------------------------
// Caso 7. Seguridad negativa
// ---------------------------------------------------------------------------
{
  const input1 =
    'Titular informa que SI() NO(X)... El cliente desconoce una operación y solicita investigación.';
  const cleaned1 = cleanTextForClassification(input1);
  assert.ok(!/Titular informa que/i.test(cleaned1), 'Debe eliminar el fragmento de pregunta negativa acotada');
  assert.equal(
    cleaned1,
    'El cliente desconoce una operación y solicita investigación.',
    'Debe conservar intacta la manifestación de desconocimiento'
  );

  const { analysis: res1 } = analyze(input1);
  assert.equal(res1.categoria_principal, 'FRAUDES', 'No debe afectar reglas de FRAUDES');
  assert.equal(res1.subcategoria, 'OPERACIÓN NO RECONOCIDA');

  const input2 =
    'Si __No_x_... El cliente reporta fraude por compra no reconocida en su tarjeta de crédito.';
  const cleaned2 = cleanTextForClassification(input2);
  assert.ok(!/Si __No_x_/i.test(cleaned2), 'Debe eliminar plantilla Si __No_x_ acotada');
  assert.ok(cleaned2.includes('El cliente reporta fraude'));
  const { analysis: res2 } = analyze(input2);
  assert.equal(res2.categoria_principal, 'FRAUDES');
  console.log('✓ Caso 7: Plantillas de seguridad negativa eliminadas sin afectar FRAUDES');
}

// ---------------------------------------------------------------------------
// Caso 8. Identificadores y firmas
// ---------------------------------------------------------------------------
{
  const input =
    '___________\n' +
    'Expediente EXP-2026-00451 con código CUS 987654321 y referencia de transacción REF-TX-884412 por pago PSE no aplicado. ' +
    '6927196c-8b4e-4d9a-9f12-a1b2c3d4e5f6\n' +
    '___________\n' +
    '//aflor19';
  const cleaned = cleanTextForClassification(input);
  assert.ok(!/6927196c-8b4e-4d9a-9f12-a1b2c3d4e5f6/i.test(cleaned), 'Debe eliminar UUID técnico completo');
  assert.ok(!/\/\/aflor19/i.test(cleaned), 'Debe eliminar firma final //usuario');
  assert.ok(!/____/.test(cleaned), 'Debe eliminar separadores largos de guiones bajos');
  assert.ok(cleaned.includes('EXP-2026-00451'), 'Debe conservar número de expediente');
  assert.ok(cleaned.includes('CUS 987654321'), 'Debe conservar código CUS');
  assert.ok(cleaned.includes('REF-TX-884412'), 'Debe conservar referencia de transacción');
  console.log('✓ Caso 8: Limpieza de UUID, firmas //usuario y guiones bajos conservando EXP/CUS/REF');
}

// ---------------------------------------------------------------------------
// Caso 9. Recorte de evidencia y normalización de CRÉDITOS / CARTERA -> CRÉDITO / CARTERA
// ---------------------------------------------------------------------------
{
  // Texto corto
  assert.equal(extractCleanEvidence('Solicito certificado de saldo.', 180), 'Solicito certificado de saldo.');

  // Espacios repetidos y saltos de línea
  assert.equal(
    extractCleanEvidence('Solicito   certificado\n\n\tde   saldo   actualizado.', 180),
    'Solicito certificado de saldo actualizado.'
  );

  // Texto largo: no divide palabras y respeta maxLen incluyendo "..."
  const longText =
    'El cliente manifiesta que realizó un pago extraordinario a su obligación financiera el pasado lunes y solicita verificación inmediata del abono aplicado en el extracto mensual correspondiente.';
  const cut60 = extractCleanEvidence(longText, 60);
  assert.ok(cut60.endsWith('...'), 'Debe agregar "..." cuando se trunca');
  assert.ok(cut60.length <= 60, `Debe respetar límite maxLen=60 (obtenido: ${cut60.length})`);
  const withoutEllipsis = cut60.slice(0, -3);
  assert.ok(
    longText.startsWith(`${withoutEllipsis} `) || longText === withoutEllipsis,
    `No debe cortar palabras a la mitad: "${cut60}"`
  );

  // Palabra extensa sin espacios
  const giantWord = 'supercalifragilisticoespialidosoextraordinariamentelarguisimo';
  const cutGiant = extractCleanEvidence(giantWord, 25);
  assert.ok(cutGiant.length <= 25, 'Incluso con palabra extensa debe respetar maxLen');
  assert.ok(cutGiant.endsWith('...'));

  // Entradas vacías / nulas / indefinidas de forma segura
  assert.equal(extractCleanEvidence(''), '');
  assert.equal(extractCleanEvidence('   \n\t  '), '');
  assert.equal(extractCleanEvidence(null as unknown as string), '');
  assert.equal(extractCleanEvidence(undefined as unknown as string), '');

  // Normalización producto_detectado: CRÉDITOS / CARTERA -> CRÉDITO / CARTERA
  const { analysis: resProd } = analyze(
    'Solicito el plan de pagos y estado actualizado de mi obligación crediticia.',
    { producto_original: 'CRÉDITOS / CARTERA' }
  );
  assert.equal(resProd.producto_detectado, 'CRÉDITO / CARTERA', 'CRÉDITOS / CARTERA debe normalizarse a CRÉDITO / CARTERA');
  console.log('✓ Caso 9: Recorte seguro de evidencia sin dividir palabras y normalización CRÉDITO / CARTERA');
}

console.log('\n✅ TODAS LAS PRUEBAS DE NORMALIZACIÓN, DETECCIÓN Y EVIDENCIA PASARON (9/9).');
