import assert from 'node:assert/strict';
import {
  buildPQRSAnalysis,
  classifyPQRDeterministic,
  extractCoreEvidence,
  normalizeProductName,
  preprocessCrmDescription
} from '../src/services/classifierEngine';
import { analyzePQRSBatchWithMetrics, clearAnalysisCacheForTests } from '../server/geminiService';

function analyzeCase(descripcion: string, overrides?: Partial<{
  numero_expediente: string;
  resumen_original: string;
  submotivo_original: string;
  producto_original: string;
}>) {
  const rec = {
    numero_expediente: overrides?.numero_expediente || 'EXP-PROTO-001',
    resumen_original: overrides?.resumen_original || '',
    descripcion_original: descripcion,
    submotivo_original: overrides?.submotivo_original || '',
    producto_original: overrides?.producto_original || ''
  };
  const det = classifyPQRDeterministic(rec);
  const analysis = buildPQRSAnalysis(rec, det);
  return { det, analysis };
}

async function runTests() {
  console.log('=== PRUEBAS PROTOCOLO DE LECTURA OBLIGATORIA ===');

  // ---------------------------------------------------------------------------
  // 1. LIMPIEZA Y FILTRADO DE RUIDO CRM + TEXTO INSUFICIENTE
  // ---------------------------------------------------------------------------
  {
    const noisyText = [
      'Producto asociado a la radicación: CDT',
      'Nombre perfil social: @cliente_twitter',
      'Seguidores: 4250',
      'Impacto: Alto',
      'Datos de contacto: cliente@ejemplo.com Tel: 3105559876 Calle 72 # 10-34 Bogotá',
      'ID: 6927196c-8b4e-4d9a-9f12-a1b2c3d4e5f6',
      'Solicito la devolución de la cuota de manejo cobrada en mi TC en marzo de 2026 porque tengo exoneración vigente.',
      '//aflor19'
    ].join('\n');

    const prep = preprocessCrmDescription(noisyText);
    assert.ok(!/6927196c/i.test(prep.cleanedText), 'UUID debe eliminarse del texto limpio');
    assert.ok(!/\/\/aflor19/i.test(prep.cleanedText), 'Firma de asesor //aflor19 debe eliminarse');
    assert.ok(!/cliente@ejemplo\.com/i.test(prep.cleanedText), 'Correo debe eliminarse');
    assert.ok(!/3105559876/i.test(prep.cleanedText), 'Teléfono debe eliminarse');
    assert.ok(!/Producto asociado a la radicaci/i.test(prep.cleanedText), 'Encabezado CRM debe eliminarse');
    assert.ok(!/Nombre perfil social/i.test(prep.cleanedText), 'Perfil social debe eliminarse');
    assert.ok(!/Seguidores/i.test(prep.cleanedText), 'Seguidores debe eliminarse');
    assert.ok(!/Impacto/i.test(prep.cleanedText), 'Impacto debe eliminarse');

    const { analysis } = analyzeCase(noisyText);
    assert.equal(analysis.categoria_principal, 'CUOTAS DE MANEJO', 'Debe clasificar por el núcleo real, no por el encabezado CDT');
    assert.equal(analysis.producto_detectado, 'TARJETA DE CRÉDITO', 'Debe normalizar TC a TARJETA DE CRÉDITO e ignorar CDT del encabezado CRM');
    assert.ok(!/Producto asociado|6927196c|\/\/aflor19|@cliente_twitter/i.test(analysis.evidencia_textual || ''), 'EVIDENCIA no debe contener ruido CRM');
    assert.ok(/cuota de manejo/i.test(analysis.evidencia_textual || ''), 'EVIDENCIA debe contener el núcleo de la solicitud');
    console.log('✓ 1a. Limpieza de ruido CRM, UUID, correos, teléfonos y firma //aflor19');
  }

  {
    const insufficientCases = [
      '',
      'Descripción',
      'Descripcion:',
      'Producto asociado a la radicación: Cuenta\nDatos de contacto: test@mail.com\n6927196c-8b4e-4d9a-9f12-a1b2c3d4e5f6\n//aflor19',
      'Hola banco //aflor19'
    ];

    for (const txt of insufficientCases) {
      const { analysis } = analyzeCase(txt);
      assert.equal(analysis.categoria_principal, 'REVISIÓN HUMANA', `Caso "${txt}" debe ir a REVISIÓN HUMANA`);
      assert.equal(analysis.subcategoria, 'INFORMACIÓN INSUFICIENTE', `Caso "${txt}" debe ser INFORMACIÓN INSUFICIENTE`);
      assert.equal(analysis.nivel_confianza, 'Baja', `Caso "${txt}" debe tener confianza BAJO (Baja)`);
      assert.equal(analysis.requiere_revision, true, `Caso "${txt}" debe requerir revisión`);
      assert.equal(analysis.requiere_revision_humana, 'SI', `Caso "${txt}" debe marcar REQUIERE REVISIÓN = SI`);
    }
    console.log('✓ 1b. Descripción vacía, literal "Descripción" o <20 caracteres útiles -> REVISIÓN HUMANA / INFORMACIÓN INSUFICIENTE / BAJO / SI');
  }

  // ---------------------------------------------------------------------------
  // 2. LECTURA DE PLANTILLAS CON CASILLAS (SI / NO / PRODUCTOS)
  // ---------------------------------------------------------------------------
  {
    const templateTC =
      'Seleccione producto: Tarjeta de Crédito ( X) Cta. Ahorros ( ) CDT ( ) Crédito Vivienda ( ). ' +
      'El cliente manifiesta cobro de cuota de manejo no pactada y solicita reverso del cobro.';
    const { analysis: resTC } = analyzeCase(templateTC);
    assert.equal(resTC.producto_detectado, 'TARJETA DE CRÉDITO', 'Debe leer únicamente la casilla marcada ( X)');
    assert.notEqual(resTC.categoria_principal, 'CDT', 'Prohibido asignar CDT por casilla vacía ( )');

    const templateAhorros =
      'Producto: Tarjeta de Crédito ( ) Cta. Ahorros (x) CDT ( ). ' +
      'Solicito el envío de mis extractos bancarios de los últimos tres meses.';
    const { analysis: resAh } = analyzeCase(templateAhorros);
    assert.equal(resAh.producto_detectado, 'CUENTA DE AHORROS', 'Debe reconocer Cta. Ahorros (x) como CUENTA DE AHORROS');
    assert.equal(resAh.categoria_principal, 'INFORMACIÓN Y DOCUMENTOS');

    const templateNoFraud =
      'Producto: Tarjeta de Crédito (X) Cta. Ahorros ( ) | ¿Operación fraudulenta?: SI ( ) NO (X) | ¿Titular reconoce la operación?: SI (X) NO ( ). ' +
      'El titular solicita desbloqueo preventivo de su plástico ya que confirmó que la compra fue realizada por él.';
    const { analysis: resUnblock } = analyzeCase(templateNoFraud);
    assert.notEqual(resUnblock.categoria_principal, 'FRAUDES', 'Prohibido asignar FRAUDES cuando está marcado NO (X)');
    assert.equal(resUnblock.categoria_principal, 'TARJETAS');
    assert.equal(resUnblock.subcategoria, 'PLÁSTICO Y BLOQUEO');
    console.log('✓ 2. Plantillas con casillas (X) vs ( ) y NO (X)');
  }

  // ---------------------------------------------------------------------------
  // 3. PROHIBICIÓN DE COINCIDENCIA POR SUBCADENAS Y PALABRAS AISLADAS
  // ---------------------------------------------------------------------------
  {
    const substringCases = [
      'Solicito verificar el pago automático autorizado en mi cuenta de ahorros porque no se aplicó el día 15 de marzo.',
      'Con mi autorización previa se programó el débito automático de mi crédito de consumo y quiero revisar el estado de mi saldo.',
      'Requiero copia de la autorización firmada y certificado de saldo de mi tarjeta de crédito.'
    ];
    for (const txt of substringCases) {
      const { analysis } = analyzeCase(txt);
      assert.notEqual(
        analysis.producto_detectado,
        'CRÉDITO DE VEHÍCULO',
        `"autorizado/autorización/automático" NUNCA debe interpretarse como CRÉDITO DE VEHÍCULO: "${txt}"`
      );
    }
    console.log('✓ 3a. "autorizado", "autorización", "automático" NUNCA disparan CRÉDITO DE VEHÍCULO');
  }

  {
    // FRAUDES negaciones y contexto
    const moraDesconoce =
      'El cliente desconoce por qué le aparece estado de mora en su crédito de consumo y solicita revisión del saldo y aclaración.';
    const { analysis: resMora } = analyzeCase(moraDesconoce);
    assert.notEqual(resMora.categoria_principal, 'FRAUDES', '"desconoce" sobre mora NO debe ser FRAUDES');

    const cobroAdminDesconoce =
      'El cliente desconoce el cobro administrativo de $18.500 por comisión bancaria en su cuenta de ahorros y solicita aclaración.';
    const { analysis: resAdmin } = analyzeCase(cobroAdminDesconoce);
    assert.notEqual(resAdmin.categoria_principal, 'FRAUDES', '"desconoce" sobre cobro administrativo NO debe ser FRAUDES');

    const unblockConfirmed =
      'Solicito desbloqueo de mi tarjeta de crédito terminada en 4521, ya que el titular confirmó que la operación sí fue reconocida y autorizada por él.';
    const { analysis: resConf } = analyzeCase(unblockConfirmed);
    assert.notEqual(resConf.categoria_principal, 'FRAUDES', 'Desbloqueo por operación SÍ reconocida NO debe ser FRAUDES');
    assert.equal(resConf.categoria_principal, 'TARJETAS');
    assert.equal(resConf.subcategoria, 'PLÁSTICO Y BLOQUEO');

    const realFraud =
      'No reconozco dos compras realizadas en mi tarjeta de crédito por $920.000 que yo no hice ni autoricé; solicito reverso por fraude.';
    const { analysis: resFraud } = analyzeCase(realFraud);
    assert.equal(resFraud.categoria_principal, 'FRAUDES');
    assert.equal(resFraud.subcategoria, 'OPERACIÓN NO RECONOCIDA');
    console.log('✓ 3b. Negaciones y contexto en FRAUDES (mora, cobro admin, desbloqueo tras confirmar reconocimiento vs fraude real)');
  }

  {
    // Intención principal vs antecedente histórico (migración / integración)
    const migrationExtract =
      'Desde la migración de Itaú al Banco de Bogotá no he podido obtener los extractos mensuales ni el certificado tributario de mi cuenta de ahorros; solicito envío de estos documentos.';
    const { analysis: resMigDoc } = analyzeCase(migrationExtract);
    assert.equal(resMigDoc.categoria_principal, 'INFORMACIÓN Y DOCUMENTOS', 'Migración como antecedente con solicitud de extractos debe ir a INFORMACIÓN Y DOCUMENTOS');
    assert.notEqual(resMigDoc.subcategoria, 'CONDICIONES DESPUÉS DE MIGRACIÓN');

    const migrationPayment =
      'Después de la integración realicé el pago de mi tarjeta de crédito por $450.000 el 10 de febrero y todavía no se ve reflejado; solicito aplicar el pago.';
    const { analysis: resMigPay } = analyzeCase(migrationPayment);
    assert.equal(resMigPay.categoria_principal, 'PAGOS / ABONOS', 'Migración como antecedente con pago no reflejado debe ir a PAGOS / ABONOS');
    assert.notEqual(resMigPay.subcategoria, 'CONDICIONES DESPUÉS DE MIGRACIÓN');
    console.log('✓ 3c. Migración/integración como antecedente histórico no opaca solicitud concreta');
  }

  {
    // Inconformidad con respuesta anterior o queja contra asesor
    const priorWithParenthetical =
      'El usuario manifiesta que no está de acuerdo con la respuesta del radicado anterior 2026-4455 (cobro de cuota de manejo de tarjeta de crédito) y solicita nueva revisión.';
    const { analysis: resParen } = analyzeCase(priorWithParenthetical);
    assert.equal(resParen.categoria_principal, 'CUOTAS DE MANEJO', 'Con motivo de fondo entre paréntesis debe clasificar por el motivo de fondo');

    const priorWithoutMotif =
      'El usuario manifiesta que no está de acuerdo con la respuesta del radicado anterior ni con la gestión del expediente SAC 884422 y presenta queja contra el asesor que lo atendió.';
    const { analysis: resNoMotif } = analyzeCase(priorWithoutMotif);
    assert.equal(resNoMotif.categoria_principal, 'SERVICIO / ATENCIÓN', 'Sin motivo de fondo debe ir a SERVICIO / ATENCIÓN');
    assert.notEqual(resNoMotif.categoria_principal, 'OTRAS', 'NUNCA en OTRAS / CASOS ATÍPICOS');
    assert.notEqual(resNoMotif.categoria_principal, 'CANALES DIGITALES', 'NUNCA en CANALES DIGITALES por la palabra "usuario"');
    console.log('✓ 3d. Inconformidad con respuesta previa / expediente SAC / asesor (con y sin motivo de fondo)');
  }

  // ---------------------------------------------------------------------------
  // 4. EXTRACCIÓN REAL DE EVIDENCIA Y NORMALIZACIÓN DE PRODUCTOS
  // ---------------------------------------------------------------------------
  {
    assert.equal(normalizeProductName('CRÉDITOS / CARTERA'), 'CRÉDITO / CARTERA');
    assert.equal(normalizeProductName('CREDITOS / CARTERA'), 'CRÉDITO / CARTERA');
    assert.equal(normalizeProductName('TC'), 'TARJETA DE CRÉDITO');
    assert.equal(normalizeProductName('CTA AHORROS'), 'CUENTA DE AHORROS');
    assert.equal(normalizeProductName('Cta. Ahorros'), 'CUENTA DE AHORROS');

    const carteraCase =
      'Solicito información del estado de mi obligación de cartera y el plan de pagos actualizado de mi crédito.';
    const { analysis: resCartera } = analyzeCase(carteraCase, { producto_original: 'CRÉDITOS / CARTERA' });
    assert.notEqual(resCartera.producto_detectado, 'CRÉDITOS / CARTERA', 'Nunca debe usar el plural CRÉDITOS / CARTERA como nombre de producto');
    assert.equal(resCartera.producto_detectado, 'CRÉDITO / CARTERA');

    const noisyForEvidence =
      'Producto asociado a la radicación: Cta. Ahorros\nDatos de contacto: ana@test.com 3012223344\n6927196c-1111-2222-3333-444455556666\n' +
      'El día 12 de marzo realicé un pago por $380.000 a mi TC desde mi CTA AHORROS y aún no aparece aplicado en el extracto. Solicito la aplicación inmediata del pago y la reversión de los intereses generados.\n//aflor19';
    const ev = extractCoreEvidence(noisyForEvidence);
    assert.ok(!/Producto asociado|Datos de contacto|6927196c|\/\/aflor19/i.test(ev), 'extractCoreEvidence debe omitir ruido CRM');
    assert.ok(/realicé un pago/i.test(ev) && /Solicito la aplicación inmediata/i.test(ev), 'Debe extraer 1-2 oraciones textuales del núcleo (qué pasó + qué pide)');
    console.log('✓ 4. Normalización de productos (CRÉDITO / CARTERA, TC, CTA AHORROS) y extracción de evidencia limpia');
  }

  // ---------------------------------------------------------------------------
  // 5. CALIBRACIÓN DE CONFIANZA Y REVISIÓN HUMANA
  // ---------------------------------------------------------------------------
  {
    // a) Dos o más categorías en conflicto (fraude + acuerdo de pago)
    const conflictCase =
      'No reconozco una compra fraudulenta en mi tarjeta de crédito por $500.000 que yo no realicé, pero también solicito un acuerdo de pago y refinanciación de toda mi deuda porque estoy en mora.';
    const { analysis: resConflict } = analyzeCase(conflictCase);
    assert.equal(resConflict.nivel_confianza, 'Baja', 'Categorías en conflicto (fraude + acuerdo de pago) deben marcar confianza BAJO (Baja)');
    assert.equal(resConflict.requiere_revision, true, 'Categorías en conflicto deben marcar REQUIERE REVISIÓN = SI');
    assert.equal(resConflict.requiere_revision_humana, 'SI');

    // b) Solo "se adjunta derecho de petición"
    const onlyAttachDP = 'Se adjunta derecho de petición para su trámite correspondiente.';
    const { analysis: resAttachDP } = analyzeCase(onlyAttachDP);
    assert.equal(resAttachDP.categoria_principal, 'REVISIÓN HUMANA');
    assert.equal(resAttachDP.subcategoria, 'INFORMACIÓN INSUFICIENTE');
    assert.equal(resAttachDP.nivel_confianza, 'Baja');
    assert.equal(resAttachDP.requiere_revision, true);
    assert.equal(resAttachDP.requiere_revision_humana, 'SI');

    // c) OTRAS / CASOS ATÍPICOS -> BAJO + SI
    const atypicalCase =
      'Me dirijo a ustedes para proponer un convenio de patrocinio cultural para una feria gastronómica municipal en octubre del próximo año.';
    const { analysis: resOtras } = analyzeCase(atypicalCase);
    assert.equal(resOtras.categoria_principal, 'OTRAS');
    assert.equal(resOtras.subcategoria, 'CASOS ATÍPICOS');
    assert.equal(resOtras.nivel_confianza, 'Baja', 'OTRAS / CASOS ATÍPICOS siempre debe marcar confianza BAJO');
    assert.equal(resOtras.requiere_revision, true, 'OTRAS / CASOS ATÍPICOS siempre debe marcar REQUIERE REVISIÓN = SI');
    assert.equal(resOtras.requiere_revision_humana, 'SI');

    // d) Caso claro sin contradicciones -> ALTO y NO revisión
    const clearCase =
      'Solicito el envío del certificado de paz y salvo de mi crédito de consumo cancelado el 05 de febrero de 2026.';
    const { analysis: resClear } = analyzeCase(clearCase);
    assert.equal(resClear.categoria_principal, 'INFORMACIÓN Y DOCUMENTOS');
    assert.equal(resClear.producto_detectado, 'CRÉDITO DE CONSUMO');
    assert.equal(resClear.nivel_confianza, 'Alta', 'Caso con producto, hecho y petición alineados sin contradicciones debe ser ALTO (Alta)');
    assert.equal(resClear.requiere_revision, false);
    assert.equal(resClear.requiere_revision_humana, 'NO');

    // e) Integración con geminiService (OTRAS confirmado vía Pass 2 mantiene BAJO + SI y producto normalizado)
    clearAnalysisCacheForTests();
    const batchRes = await analyzePQRSBatchWithMetrics(
      [
        {
          numero_expediente: 'EXP-GEMINI-OTRAS',
          resumen_original: 'Solicitud institucional',
          descripcion_original:
            'Producto asociado a la radicación: Crédito\nSolicito alianza institucional para evento deportivo comunitario en el parque central de la ciudad.\n//aflor19',
          producto_original: 'CRÉDITOS / CARTERA'
        }
      ],
      undefined,
      {
        bypassCache: true,
        generateContentFn: async (params: any) => {
          const isSecondPass = String(params?.contents || '').includes('SEGUNDA VALIDACIÓN SEMÁNTICA');
          if (isSecondPass) {
            return {
              text: JSON.stringify([
                {
                  expediente: 'EXP-GEMINI-OTRAS',
                  decision: 'CONSERVAR_OTRAS',
                  categoria_principal: 'OTRAS',
                  subcategoria: 'CASOS ATÍPICOS',
                  producto_detectado: 'CRÉDITOS / CARTERA',
                  problema_principal: 'Propuesta de alianza institucional comunitaria',
                  solicitud_cliente: 'Alianza para evento deportivo comunitario',
                  evidencia_textual: 'Solicito alianza institucional para evento deportivo comunitario en el parque central de la ciudad.',
                  confianza: 80,
                  motivo_permanencia_otras: 'Solicitud institucional ajena a productos financieros.',
                  resultado_validacion: 'Confirmado en OTRAS.'
                }
              ])
            };
          }
          return {
            text: JSON.stringify([
              {
                expediente: 'EXP-GEMINI-OTRAS',
                categoria_principal: 'OTRAS',
                subcategoria: 'CASOS ATÍPICOS',
                producto_detectado: 'CRÉDITOS / CARTERA',
                problema_principal: 'Propuesta de alianza institucional',
                resumen_requerimiento: 'Alianza para evento deportivo comunitario',
                intencion_cliente: 'Solicitar patrocinio comunitario',
                evidencia_textual: 'Producto asociado a la radicación: Crédito //aflor19',
                confianza: 82,
                requiere_revision_humana: false
              }
            ])
          };
        }
      }
    );
    const gemOtras = batchRes.analyses[0];
    assert.equal(gemOtras.categoria_principal, 'OTRAS');
    assert.equal(gemOtras.nivel_confianza, 'Baja', 'OTRAS confirmado por Gemini debe forzarse a BAJO');
    assert.equal(gemOtras.requiere_revision, true, 'OTRAS confirmado por Gemini debe forzarse a SI');
    assert.equal(gemOtras.producto_detectado, 'CRÉDITO / CARTERA', 'Producto de Gemini debe normalizarse a CRÉDITO / CARTERA');
    assert.ok(!/Producto asociado|\/\/aflor19/i.test(gemOtras.evidencia_textual || ''), 'Evidencia de Gemini no debe conservar ruido CRM');

    console.log('✓ 5. Calibración de confianza (BAJO + SI para conflictos, derecho de petición sin fondo y OTRAS; ALTO gate; Gemini Pass 1/2)');
  }

  console.log('\n✅ TODAS LAS PRUEBAS DEL PROTOCOLO DE LECTURA OBLIGATORIA PASARON CORRECTAMENTE.');
}

runTests().catch(err => {
  console.error('❌ FALLO EN readingProtocol.test.ts:', err);
  process.exit(1);
});
