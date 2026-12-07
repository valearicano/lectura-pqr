import assert from 'assert';
import {
  computeDocumentBatchStats,
  DocumentRecord,
  isDocumentEligibleForMassApproval
} from '../src/services/documentTypes';
import {
  createQueuedDocumentRecords,
  evaluateParsedDocument,
  ParsedRawDocument
} from '../src/services/documentParser';
import {
  extractDocumentInformation
} from '../src/services/documentExtractor';
import {
  classifyApprovedDocumentsWithIRIS
} from '../src/services/documentClassifierAdapter';
import {
  buildExportRow,
  CANONICAL_ANALYSIS_COLUMNS
} from '../src/services/excelService';
import { isValidCatalogPair } from '../src/services/catalog';

function makeFakeFile(name: string, type: string, size = 4096): File {
  return {
    name,
    type,
    size
  } as unknown as File;
}

async function runDocumentReaderTests() {
  console.log('='.repeat(84));
  console.log('PRUEBAS OBLIGATORIAS MÓDULO LECTOR DOCUMENTAL + INTEGRACIÓN CON IRIS');
  console.log('='.repeat(84));

  // -------------------------------------------------------------------------
  // 1. PDF digital con encabezados + separación de ANEXOS
  // -------------------------------------------------------------------------
  {
    const [base] = createQueuedDocumentRecords([makeFakeFile('derecho_peticion_pago.pdf', 'application/pdf')]);
    const parsed: ParsedRawDocument = {
      fileType: 'pdf',
      pageCount: 2,
      extractionMethod: 'PDF_TEXTO_DIGITAL',
      hasLowQualityOcr: false,
      rawText: '',
      pages: [
        {
          pageNumber: 1,
          method: 'PDF_TEXT',
          text: [
            'DERECHO DE PETICIÓN',
            'Expediente: EXP-2026-8841',
            'DATOS DEL PRODUCTO:',
            'Tarjeta de crédito Visa terminada en 4821.',
            'HECHOS:',
            'El 12/02/2026 realicé un pago por $650.000 a través de PSE con CUS 991234567 a mi tarjeta de crédito terminada en 4821 y a la fecha el pago no se refleja en el saldo.'
          ].join('\n')
        },
        {
          pageNumber: 2,
          method: 'PDF_TEXT',
          text: [
            'SOLICITO:',
            'Solicito verificar la aplicación del pago de $650.000 y actualizar el saldo de mi tarjeta de crédito.',
            'PRETENSIONES:',
            'Espero que se aplique el pago con fecha valor del 12/02/2026 y se reversen intereses moratorios derivados.',
            'ANEXOS:',
            'Comprobante PSE histórico del 01/01/2024 por $9.999.999 y copia de cédula.'
          ].join('\n')
        }
      ]
    };
    parsed.rawText = parsed.pages.map(p => p.text).join('\n\n');

    const doc = await evaluateParsedDocument(base, parsed, { enableGeminiBackup: false });
    assert.strictEqual(doc.status, 'PROCESADO_CORRECTAMENTE');
    assert.strictEqual(doc.extractionQuality, 'ALTA');
    assert.strictEqual(doc.fields.numeroExpediente, 'EXP-2026-8841');
    assert.strictEqual(doc.fields.expedienteFuente, 'DOCUMENTO');
    assert.strictEqual(doc.fields.tipoDocumental, 'Derecho de petición');
    assert.ok(doc.fields.producto.toLowerCase().includes('tarjeta de crédito'));
    assert.ok(doc.fields.tarjetaUltimos4.includes('4821'));
    assert.ok(doc.fields.cus.some(c => c.value === '991234567'));
    assert.strictEqual(isDocumentEligibleForMassApproval(doc), true);

    // Annex date/amount must be flagged isAnnex=true and excluded from structured description
    const annexAmount = doc.fields.valores.find(v => v.value.includes('9.999.999'));
    assert.ok(annexAmount?.isAnnex === true, 'Monto del anexo debe marcarse isAnnex=true');
    assert.ok(!doc.structuredDescription.includes('9.999.999'), 'Descripción estructurada no debe mezclar montos de anexos');
    assert.ok(doc.structuredDescription.includes('Página 2, apartado SOLICITO'));
    console.log('✅ 1. PDF digital con encabezados y separación de ANEXOS OK');
  }

  // -------------------------------------------------------------------------
  // 2. PDF escaneado (OCR con buena confianza)
  // -------------------------------------------------------------------------
  {
    const [base] = createQueuedDocumentRecords([makeFakeFile('escaneado_cdt.pdf', 'application/pdf')]);
    const parsed: ParsedRawDocument = {
      fileType: 'pdf',
      pageCount: 1,
      extractionMethod: 'OCR_PDF_ESCANEADO',
      ocrAverageConfidence: 88,
      hasLowQualityOcr: false,
      rawText: '',
      pages: [
        {
          pageNumber: 1,
          method: 'OCR',
          ocrConfidence: 88,
          text: [
            'Asunto: Solicitud cancelación de CDT',
            'Radicado: RAD-2026-3012',
            'HECHOS:',
            'Tengo un CDT número 77889900 con vencimiento el 20/03/2026 por valor de $15.000.000.',
            'SOLICITUD:',
            'Solicito la cancelación del CDT al vencimiento y el abono del capital e intereses a mi cuenta de ahorros.'
          ].join('\n')
        }
      ]
    };
    parsed.rawText = parsed.pages[0].text;

    const doc = await evaluateParsedDocument(base, parsed, { enableGeminiBackup: false });
    assert.strictEqual(doc.extractionMethod, 'OCR_PDF_ESCANEADO');
    assert.strictEqual(doc.status, 'PROCESADO_CORRECTAMENTE');
    assert.ok(doc.fields.producto.toLowerCase().includes('cdt'));
    console.log('✅ 2. PDF escaneado (OCR) OK');
  }

  // -------------------------------------------------------------------------
  // 3. Imagen JPG
  // -------------------------------------------------------------------------
  {
    const [base] = createQueuedDocumentRecords([makeFakeFile('reclamo_fraude.jpg', 'image/jpeg')]);
    const parsed: ParsedRawDocument = {
      fileType: 'image',
      pageCount: 1,
      extractionMethod: 'OCR_IMAGEN',
      ocrAverageConfidence: 84,
      hasLowQualityOcr: false,
      rawText: '',
      pages: [
        {
          pageNumber: 1,
          method: 'OCR',
          ocrConfidence: 84,
          text: [
            'Asunto: Reclamo por operación fraudulenta',
            'Caso: CASO-55401',
            'HECHOS:',
            'El 05/03/2026 realizaron una compra no reconocida por $1.250.000 en mi tarjeta de crédito terminada en 9012 que yo no autoricé.',
            'PETICIONES:',
            'Solicito investigar el fraude, bloquear la tarjeta y reversar el valor cobrado.'
          ].join('\n')
        }
      ]
    };
    parsed.rawText = parsed.pages[0].text;

    const doc = await evaluateParsedDocument(base, parsed, { enableGeminiBackup: false });
    assert.strictEqual(doc.fileType, 'image');
    assert.strictEqual(doc.extractionMethod, 'OCR_IMAGEN');
    assert.strictEqual(doc.status, 'PROCESADO_CORRECTAMENTE');
    assert.ok(doc.fields.tarjetaUltimos4.includes('9012'));
    console.log('✅ 3. Imagen JPG OK');
  }

  // -------------------------------------------------------------------------
  // 4. Imagen PNG
  // -------------------------------------------------------------------------
  {
    const [base] = createQueuedDocumentRecords([makeFakeFile('queja_gmf.png', 'image/png')]);
    const parsed: ParsedRawDocument = {
      fileType: 'image',
      pageCount: 1,
      extractionMethod: 'OCR_IMAGEN',
      ocrAverageConfidence: 87,
      hasLowQualityOcr: false,
      rawText: '',
      pages: [
        {
          pageNumber: 1,
          method: 'OCR',
          ocrConfidence: 87,
          text: [
            'Asunto: Queja por cobro de GMF 4x1000',
            'Expediente: EXP-77410',
            'HECHOS:',
            'Mi cuenta de ahorros se encuentra marcada como exenta de GMF 4x1000 y me descontaron $84.000 el 10/03/2026.',
            'SOLICITO:',
            'Solicito la devolución del cobro del 4x1000 y confirmar la marcación exenta de mi cuenta de ahorros.'
          ].join('\n')
        }
      ]
    };
    parsed.rawText = parsed.pages[0].text;

    const doc = await evaluateParsedDocument(base, parsed, { enableGeminiBackup: false });
    assert.strictEqual(doc.fileType, 'image');
    assert.strictEqual(doc.status, 'PROCESADO_CORRECTAMENTE');
    assert.ok(doc.fields.producto.toLowerCase().includes('cuenta de ahorros'));
    console.log('✅ 4. Imagen PNG OK');
  }

  // -------------------------------------------------------------------------
  // 5. Documento de varias páginas (3 páginas)
  // -------------------------------------------------------------------------
  {
    const [base] = createQueuedDocumentRecords([makeFakeFile('multipage_vivienda.pdf', 'application/pdf')]);
    const parsed: ParsedRawDocument = {
      fileType: 'pdf',
      pageCount: 3,
      extractionMethod: 'PDF_TEXTO_DIGITAL',
      hasLowQualityOcr: false,
      rawText: '',
      pages: [
        {
          pageNumber: 1,
          method: 'PDF_TEXT',
          text: 'Expediente: EXP-90112\nANTECEDENTES:\nTengo un crédito de vivienda activo desde el 15/06/2022.'
        },
        {
          pageNumber: 2,
          method: 'PDF_TEXT',
          text: 'DESCRIPCIÓN DE LOS HECHOS:\nRealicé un abono extraordinario a capital por $8.500.000 el 02/03/2026 y no se refleja aplicado al saldo.'
        },
        {
          pageNumber: 3,
          method: 'PDF_TEXT',
          text: 'PETICIONES:\nSolicito verificar la aplicación del abono de $8.500.000 a mi crédito de vivienda y expedir plan de pagos actualizado.'
        }
      ]
    };
    parsed.rawText = parsed.pages.map(p => p.text).join('\n\n');

    const doc = await evaluateParsedDocument(base, parsed, { enableGeminiBackup: false });
    assert.strictEqual(doc.pageCount, 3);
    assert.ok(doc.evidences.some(e => e.page === 1), 'Debe conservar evidencia de página 1');
    assert.ok(doc.evidences.some(e => e.page === 2), 'Debe conservar evidencia de página 2');
    assert.ok(doc.evidences.some(e => e.page === 3), 'Debe conservar evidencia de página 3');
    console.log('✅ 5. Documento de varias páginas OK');
  }

  // -------------------------------------------------------------------------
  // 6. Documento sin encabezados (+ prueba de respaldo controlado Gemini)
  // -------------------------------------------------------------------------
  {
    const [base] = createQueuedDocumentRecords([makeFakeFile('carta_sin_encabezados.pdf', 'application/pdf')]);
    const parsed: ParsedRawDocument = {
      fileType: 'pdf',
      pageCount: 1,
      extractionMethod: 'PDF_TEXTO_DIGITAL',
      hasLowQualityOcr: false,
      rawText: '',
      pages: [
        {
          pageNumber: 1,
          method: 'PDF_TEXT',
          text: 'Expediente EXP-44102. Respetados señores del Banco de Bogotá, me dirijo a ustedes porque desde hace dos meses me están cobrando una cuota de manejo de $34.900 en mi tarjeta de crédito pese a que cuento con beneficio de exoneración vigente. Por favor revisar mi caso cuanto antes.'
        }
      ]
    };
    parsed.rawText = parsed.pages[0].text;

    let geminiBackupCalled = false;
    const mockFetch = (async (url: string) => {
      assert.strictEqual(url, '/api/extract-document');
      geminiBackupCalled = true;
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({
          success: true,
          extracted: {
            peticion: 'Solicita revisar el cobro de cuota de manejo de $34.900 en su tarjeta de crédito por contar con beneficio de exoneración vigente.',
            pretensiones: 'Revisión y reversión de la cuota de manejo cobrada.'
          }
        })
      } as unknown as Response;
    }) as unknown as typeof fetch;

    const doc = await evaluateParsedDocument(base, parsed, {
      enableGeminiBackup: true,
      fetchFn: mockFetch
    });

    assert.strictEqual(geminiBackupCalled, true, 'Debe invocar respaldo Gemini cuando no hay encabezados ni petición clara');
    assert.strictEqual(doc.geminiTrace.used, true);
    assert.ok(doc.geminiTrace.reason && doc.geminiTrace.reason.length > 0);
    assert.ok(doc.fields.peticion.includes('cuota de manejo'));
    console.log('✅ 6. Documento sin encabezados + respaldo controlado Gemini OK');
  }

  // -------------------------------------------------------------------------
  // 7. Documento con información incompleta (NO elegible para aprobación masiva)
  // -------------------------------------------------------------------------
  {
    const [base] = createQueuedDocumentRecords([makeFakeFile('incompleto.pdf', 'application/pdf')]);
    const parsed: ParsedRawDocument = {
      fileType: 'pdf',
      pageCount: 1,
      extractionMethod: 'PDF_TEXTO_DIGITAL',
      hasLowQualityOcr: false,
      rawText: 'Cordial saludo. Adjunto comprobante.',
      pages: [{ pageNumber: 1, method: 'PDF_TEXT', text: 'Cordial saludo. Adjunto comprobante.' }]
    };

    const doc = await evaluateParsedDocument(base, parsed, { enableGeminiBackup: false });
    assert.strictEqual(doc.status, 'INFORMACION_INCOMPLETA');
    assert.strictEqual(isDocumentEligibleForMassApproval(doc), false);
    console.log('✅ 7. Documento con información incompleta bloqueado para aprobación masiva OK');
  }

  // -------------------------------------------------------------------------
  // 8. Documento con OCR de baja calidad (NO elegible para aprobación masiva)
  // -------------------------------------------------------------------------
  {
    const [base] = createQueuedDocumentRecords([makeFakeFile('borroso_scan.jpg', 'image/jpeg')]);
    const parsed: ParsedRawDocument = {
      fileType: 'image',
      pageCount: 1,
      extractionMethod: 'OCR_IMAGEN',
      ocrAverageConfidence: 41,
      hasLowQualityOcr: true,
      rawText: 'Exp 12345 ### p@go n0 @pl1c@do ### $$$',
      pages: [
        {
          pageNumber: 1,
          method: 'OCR',
          ocrConfidence: 41,
          hasLowQualityOcr: true,
          text: 'Exp 12345 ### p@go n0 @pl1c@do ### $$$'
        }
      ]
    };

    const doc = await evaluateParsedDocument(base, parsed, { enableGeminiBackup: false });
    assert.strictEqual(doc.status, 'OCR_BAJA_CALIDAD');
    assert.strictEqual(doc.extractionQuality, 'BAJA');
    assert.strictEqual(isDocumentEligibleForMassApproval(doc), false);
    console.log('✅ 8. Documento con OCR de baja calidad OK');
  }

  // -------------------------------------------------------------------------
  // 9 & 10. Carga simultánea + archivos con nombres repetidos (sin mezclar datos)
  // -------------------------------------------------------------------------
  {
    const files = [
      makeFakeFile('soporte.pdf', 'application/pdf'),
      makeFakeFile('soporte.pdf', 'application/pdf'),
      makeFakeFile('otro.png', 'image/png')
    ];
    const queued = createQueuedDocumentRecords(files);
    assert.strictEqual(queued.length, 3);
    assert.notStrictEqual(queued[0].id, queued[1].id, 'Archivos repetidos deben tener IDs internos únicos');
    assert.strictEqual(queued[0].displayFileName, 'soporte.pdf');
    assert.strictEqual(queued[1].displayFileName, 'soporte.pdf (#2)');
    assert.strictEqual(queued[0].fileName, 'soporte.pdf');
    assert.strictEqual(queued[1].fileName, 'soporte.pdf');
    console.log('✅ 9 y 10. Carga simultánea y archivos con nombres repetidos OK');
  }

  // -------------------------------------------------------------------------
  // 11. Documento sin número de expediente vs expediente solo en nombre de archivo
  //     + protección contra palabras genéricas ("por cuenta propia", "tarjeta de identidad")
  // -------------------------------------------------------------------------
  {
    const noExpEval = extractDocumentInformation(
      [
        {
          pageNumber: 1,
          method: 'PDF_TEXT',
          text: [
            'HECHOS:',
            'Actúo por cuenta propia y adjunto tarjeta de identidad de mi hijo. Presento inconveniente con un seguro de vida cobrado sin autorización por $45.000.',
            'SOLICITO:',
            'Solicito cancelar el seguro de vida y devolver el cobro realizado.'
          ].join('\n')
        }
      ],
      'carta_cliente.pdf'
    );
    assert.strictEqual(noExpEval.fields.expedienteFuente, 'NO_IDENTIFICADO');
    assert.strictEqual(noExpEval.fields.numeroExpediente, '');
    assert.ok(noExpEval.alerts.some(a => a.includes('No se encontró número de expediente')));
    // Must NOT infer Cuenta de ahorros or Tarjeta de crédito from generic phrases
    assert.ok(
      !noExpEval.fields.producto.toLowerCase().includes('cuenta') &&
        !noExpEval.fields.producto.toLowerCase().includes('tarjeta'),
      `No debe inferir cuenta ni tarjeta por palabras genéricas; obtuvo: ${noExpEval.fields.producto}`
    );

    const fileNameExpEval = extractDocumentInformation(
      [
        {
          pageNumber: 1,
          method: 'PDF_TEXT',
          text: 'HECHOS:\nMe cobraron $120.000 por una póliza no autorizada.\nSOLICITO:\nSolicito cancelar el seguro de desempleo y reintegrar el valor.'
        }
      ],
      'EXP-2026-99001_reclamo.pdf'
    );
    assert.strictEqual(fileNameExpEval.fields.numeroExpediente, 'EXP-2026-99001');
    assert.strictEqual(fileNameExpEval.fields.expedienteFuente, 'NOMBRE_ARCHIVO');
    assert.strictEqual(fileNameExpEval.status, 'REVISION_INDIVIDUAL');
    console.log('✅ 11. Sin expediente, expediente de nombre de archivo y guarda de palabras genéricas OK');
  }

  // -------------------------------------------------------------------------
  // 12. Documento con varias temáticas bancarias + integración completa con IRIS y Excel
  // -------------------------------------------------------------------------
  {
    const multiDocsConfig: Array<{
      fileName: string;
      text: string;
      expectedCategory: string;
    }> = [
      {
        fileName: 'EXP-DOC-001_pago.pdf',
        text: 'Expediente: EXP-DOC-001\nHECHOS:\nRealicé un pago por $800.000 en oficina el 04/03/2026 a mi tarjeta de crédito terminada en 4821 y no se refleja aplicado en el saldo.\nSOLICITO:\nSolicito verificar y aplicar el pago de $800.000 a mi tarjeta de crédito.',
        expectedCategory: 'PAGOS / ABONOS'
      },
      {
        fileName: 'EXP-DOC-002_pse.pdf',
        text: 'Expediente: EXP-DOC-002\nHECHOS:\nRealicé un pago por PSE con CUS 55112233 por $420.000 el 04/03/2026 y la transacción PSE falló descontando el dinero.\nSOLICITO:\nSolicito revisar la transacción PSE con CUS 55112233.',
        expectedCategory: 'PSE'
      },
      {
        fileName: 'EXP-DOC-003_tarjetas.pdf',
        text: 'Expediente: EXP-DOC-003\nHECHOS:\nRealicé una compra con mi tarjeta de crédito en un comercio por $310.000 y me cobraron dos veces la misma compra.\nSOLICITO:\nSolicito la reversión de la compra duplicada en mi tarjeta de crédito.',
        expectedCategory: 'TARJETAS'
      },
      {
        fileName: 'EXP-DOC-004_cartera.pdf',
        text: 'Expediente: EXP-DOC-004\nHECHOS:\nTengo un crédito de vivienda y solicito información sobre el plan de pagos y refinanciación del saldo actual.\nSOLICITO:\nSolicito acuerdo de pago y refinanciación para mi crédito de vivienda.',
        expectedCategory: 'CRÉDITOS / CARTERA'
      },
      {
        fileName: 'EXP-DOC-005_cdt.pdf',
        text: 'Expediente: EXP-DOC-005\nHECHOS:\nMi CDT número 445566 venció el 10/03/2026 y deseo cancelarlo.\nSOLICITO:\nSolicito la cancelación del CDT y abono a mi cuenta de ahorros.',
        expectedCategory: 'CDT'
      },
      {
        fileName: 'EXP-DOC-006_fraude.pdf',
        text: 'Expediente: EXP-DOC-006\nHECHOS:\nSe realizaron compras no reconocidas por $1.900.000 en mi tarjeta de crédito terminada en 3311 sin mi autorización.\nSOLICITO:\nSolicito investigación por fraude y reversión de las compras no reconocidas.',
        expectedCategory: 'FRAUDES'
      },
      {
        fileName: 'EXP-DOC-007_cuota_manejo.pdf',
        text: 'Expediente: EXP-DOC-007\nHECHOS:\nMe cobraron cuota de manejo de $32.000 en mi tarjeta de crédito pese a tener beneficio de exoneración vigente.\nSOLICITO:\nSolicito la devolución y exoneración de la cuota de manejo.',
        expectedCategory: 'CUOTAS DE MANEJO'
      },
      {
        fileName: 'EXP-DOC-008_gmf.pdf',
        text: 'Expediente: EXP-DOC-008\nHECHOS:\nMe cobraron GMF 4x1000 en mi cuenta de ahorros marcada como exenta.\nSOLICITO:\nSolicito devolución del 4x1000 y revisión de la exención GMF.',
        expectedCategory: 'GMF'
      },
      {
        fileName: 'EXP-DOC-009_seguro.pdf',
        text: 'Expediente: EXP-DOC-009\nHECHOS:\nEn mi extracto aparece un cobro mensual de seguro de vida y desempleo que nunca autoricé ni contraté.\nSOLICITO:\nSolicito la cancelación inmediata del seguro no autorizado y el reintegro de las primas cobradas.',
        expectedCategory: 'SEGUROS'
      },
      {
        fileName: 'EXP-DOC-010_multi_tema.pdf',
        text: 'Expediente: EXP-DOC-010\nHECHOS:\nEn mi tarjeta de crédito terminada en 7788 observo dos novedades: primero, el 02/03/2026 se realizó una compra no reconocida por $950.000 que no autoricé; adicionalmente me cobraron cuota de manejo del mes.\nSOLICITO:\nSolicito investigar el fraude por la compra no reconocida de $950.000 y revisar el cobro de cuota de manejo.',
        expectedCategory: 'CUOTAS DE MANEJO'
      }
    ];

    const preparedDocs: DocumentRecord[] = [];
    for (const item of multiDocsConfig) {
      const [base] = createQueuedDocumentRecords([makeFakeFile(item.fileName, 'application/pdf')]);
      const parsed: ParsedRawDocument = {
        fileType: 'pdf',
        pageCount: 1,
        extractionMethod: 'PDF_TEXTO_DIGITAL',
        hasLowQualityOcr: false,
        rawText: item.text,
        pages: [{ pageNumber: 1, method: 'PDF_TEXT', text: item.text }]
      };
      const evaluated = await evaluateParsedDocument(base, parsed, { enableGeminiBackup: false });
      assert.strictEqual(evaluated.status, 'PROCESADO_CORRECTAMENTE', `Falló lectura de ${item.fileName}`);
      // Approve explicitly before classification (hybrid validation gate)
      preparedDocs.push({ ...evaluated, status: 'APROBADO' });
    }

    // Verify multi-topic structured description preserves BOTH topics faithfully without truncating
    const multiDoc = preparedDocs[preparedDocs.length - 1];
    assert.ok(
      multiDoc.structuredDescription.toLowerCase().includes('compra no reconocida') &&
        multiDoc.structuredDescription.toLowerCase().includes('cuota de manejo'),
      'El documento multitemático debe conservar ambas temáticas en la descripción estructurada'
    );

    // Add 1 unapproved document to verify it is NOT sent to IRIS
    const [unapprovedBase] = createQueuedDocumentRecords([makeFakeFile('no_aprobado.pdf', 'application/pdf')]);
    preparedDocs.push({
      ...unapprovedBase,
      status: 'REVISION_INDIVIDUAL',
      structuredDescription: 'HECHOS:\nPendiente de revisión.'
    });

    const batchStatsBefore = computeDocumentBatchStats(preparedDocs);
    assert.strictEqual(batchStatsBefore.aprobados, multiDocsConfig.length);
    assert.strictEqual(batchStatsBefore.requierenRevision, 1);

    const mockFetchNoNetwork = (async () => {
      throw new Error('No se esperaba llamada de red en reglas deterministas');
    }) as unknown as typeof fetch;

    const classificationRun = await classifyApprovedDocumentsWithIRIS(preparedDocs, {
      fetchFn: mockFetchNoNetwork
    });

    assert.strictEqual(classificationRun.classifiedCount, multiDocsConfig.length);
    assert.strictEqual(classificationRun.skippedCount, 1, 'Documento no aprobado debe omitirse');
    assert.strictEqual(classificationRun.errors.length, 0);

    for (let i = 0; i < multiDocsConfig.length; i++) {
      const rec = classificationRun.orchestratorResult.records[i];
      const expected = multiDocsConfig[i].expectedCategory;
      assert.ok(rec.analisis, `Registro ${rec.numero_expediente} debe tener análisis IRIS`);
      const actualCat = rec.analisis.categoria_principal || rec.analisis.categoria;
      const actualSub = rec.analisis.subcategoria_ia || rec.analisis.subcategoria;
      assert.ok(isValidCatalogPair(actualCat, actualSub), `Par catálogo inválido: ${actualCat} > ${actualSub}`);
      assert.strictEqual(
        actualCat,
        expected,
        `[${rec.numero_expediente}] Esperado=${expected}, obtenido=${actualCat} > ${actualSub}`
      );
      assert.ok(rec.trazabilidad_documental?.fileName === multiDocsConfig[i].fileName);

      // Verify Excel export keeps exact 10 canonical columns and NO extra/duplicate columns
      const row = buildExportRow(rec);
      for (const col of CANONICAL_ANALYSIS_COLUMNS) {
        assert.ok(col in row, `Falta columna Excel canónica: ${col}`);
      }
      assert.ok(!('trazabilidad_documental' in row), 'Trazabilidad interna no debe alterar columnas del Excel');
    }

    // Verify unapproved doc remained untouched
    const stillPending = classificationRun.updatedDocuments.find(d => d.fileName === 'no_aprobado.pdf');
    assert.strictEqual(stillPending?.status, 'REVISION_INDIVIDUAL');
    console.log('✅ 12. Multitemática, clasificación vía motor actual de IRIS y Excel canónico intacto OK');
  }

  console.log('-'.repeat(84));
  console.log('✅ TODAS LAS PRUEBAS DEL MÓDULO LECTOR DOCUMENTAL PASARON EXITOSAMENTE.');
}

runDocumentReaderTests().catch(err => {
  console.error('❌ ERROR EN PRUEBAS LECTOR DOCUMENTAL:', err);
  process.exit(1);
});
