import assert from 'assert';
import {
  createQueuedDocumentRecords,
  evaluateParsedEmailWithAttachments,
  ParsedRawDocument,
  processEmailBytes
} from '../src/services/documentParser';
import {
  detectAttachmentRole,
  stripHtmlToPlainText
} from '../src/services/documentEmailService';
import {
  EmailAttachmentRecord,
  EmailMetadata,
  isDocumentEligibleForMassApproval
} from '../src/services/documentTypes';
import { classifyApprovedDocumentsWithIRIS } from '../src/services/documentClassifierAdapter';
import { buildExportRow, CANONICAL_ANALYSIS_COLUMNS } from '../src/services/excelService';
import { isValidCatalogPair } from '../src/services/catalog';

function makeFakeFile(name: string, type: string, size = 8192): File {
  return { name, type, size } as unknown as File;
}

/**
 * Builds a real RFC 5322 multipart/mixed .eml file with multiple base64 attachments.
 */
function buildMultipartEml(params: {
  from: string;
  to: string;
  date: string;
  subject: string;
  bodyText?: string;
  bodyHtml?: string;
  attachments: Array<{ filename: string; mimeType: string; content: string }>;
}): Uint8Array {
  const boundary = '----IRIS_TEST_BOUNDARY_2026';
  const lines: string[] = [
    `From: ${params.from}`,
    `To: ${params.to}`,
    `Date: ${params.date}`,
    `Subject: ${params.subject}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    ''
  ];

  if (params.bodyHtml) {
    lines.push(
      `--${boundary}`,
      'Content-Type: text/html; charset="utf-8"',
      '',
      params.bodyHtml,
      ''
    );
  } else {
    lines.push(
      `--${boundary}`,
      'Content-Type: text/plain; charset="utf-8"',
      '',
      params.bodyText || '',
      ''
    );
  }

  for (const att of params.attachments) {
    const b64 = Buffer.from(att.content, 'utf-8').toString('base64');
    lines.push(
      `--${boundary}`,
      `Content-Type: ${att.mimeType}; name="${att.filename}"`,
      `Content-Disposition: attachment; filename="${att.filename}"`,
      'Content-Transfer-Encoding: base64',
      '',
      b64,
      ''
    );
  }

  lines.push(`--${boundary}--`, '');
  return new Uint8Array(Buffer.from(lines.join('\r\n'), 'utf-8'));
}

async function runEmailAttachmentTests() {
  console.log('='.repeat(84));
  console.log('PRUEBAS LECTURA AUTOMÁTICA DE CORREOS (EML/MSG) Y ADJUNTOS EN LECTOR DOCUMENTAL');
  console.log('='.repeat(84));

  // -------------------------------------------------------------------------
  // 1. Real EML parsing + PDF (digital + OCR + failed page) + JPG + unsupported ZIP
  // -------------------------------------------------------------------------
  {
    const emlBytes = buildMultipartEml({
      from: 'Carlos Perez <carlos.perez@correo.com>',
      to: 'servicio@banco.com',
      date: 'Mon, 09 Mar 2026 10:15:00 -0500',
      subject: 'Reclamo pago no aplicado - Expediente EXP-2026-5050',
      bodyText: [
        'Respetados señores,',
        'El 04/03/2026 realicé un pago en oficina por $850.000 a mi tarjeta de crédito terminada en 4412 y aún no se ve reflejado en el saldo.',
        'Solicito verificar la aplicación del pago de $850.000 y actualizar el saldo de mi tarjeta de crédito.',
        'Adjunto derecho de petición, comprobante del pago y archivo comprimido.'
      ].join('\n'),
      attachments: [
        {
          filename: 'derecho_peticion.pdf',
          mimeType: 'application/pdf',
          content: 'PDF_PLACEHOLDER_MULTI_PAGE'
        },
        {
          filename: 'comprobante_pago.jpg',
          mimeType: 'image/jpeg',
          content: 'IMG_PLACEHOLDER_RECEIPT'
        },
        {
          filename: 'respuesta_anterior_banco.pdf',
          mimeType: 'application/pdf',
          content: 'PDF_PLACEHOLDER_BANK_REPLY'
        },
        {
          filename: 'soportes_extra.zip',
          mimeType: 'application/zip',
          content: 'PK_UNSUPPORTED_ARCHIVE'
        }
      ]
    });

    const [baseDoc] = createQueuedDocumentRecords([makeFakeFile('reclamo_cliente.eml', 'message/rfc822')]);
    assert.strictEqual(baseDoc.fileType, 'email');

    const customPdfParser = async (_bytes: Uint8Array, fileName: string): Promise<ParsedRawDocument> => {
      if (fileName === 'derecho_peticion.pdf') {
        return {
          fileType: 'pdf',
          pageCount: 3,
          failedPages: [3],
          extractionMethod: 'HIBRIDO_PDF_OCR',
          ocrAverageConfidence: 88,
          hasLowQualityOcr: false,
          rawText: 'Derecho de petición multipágina',
          pages: [
            {
              pageNumber: 1,
              method: 'PDF_TEXT',
              text: 'DERECHO DE PETICIÓN\nExpediente: EXP-2026-5050\nHECHOS:\nRealicé un pago en oficina por $850.000 el 04/03/2026 a mi tarjeta de crédito terminada en 4412 con referencia de pago 77889911.'
            },
            {
              pageNumber: 2,
              method: 'OCR',
              ocrConfidence: 88,
              text: 'SOLICITO:\nSolicito la aplicación inmediata del pago con fecha valor del 04/03/2026 y reversión de intereses de mora generados.'
            },
            {
              pageNumber: 3,
              method: 'PDF_TEXT',
              text: '',
              pageError: 'Página escaneada dañada'
            }
          ]
        };
      }
      // respuesta_anterior_banco.pdf
      return {
        fileType: 'pdf',
        pageCount: 1,
        failedPages: [],
        extractionMethod: 'PDF_TEXTO_DIGITAL',
        hasLowQualityOcr: false,
        rawText: '',
        pages: [
          {
            pageNumber: 1,
            method: 'PDF_TEXT',
            text: 'Gerencia de Servicio al Cliente. En respuesta a su solicitud anterior del 15/01/2026, nos permitimos informar que una vez realizadas las validaciones internas el caso previo fue cerrado.'
          }
        ]
      };
    };

    const customOcr = async () => ({
      text: 'Comprobante de pago oficina. Fecha 04/03/2026. Valor $850.000. Referencia 77889911. Transacción aprobada.',
      confidence: 89,
      lowQuality: false
    });

    const processed = await processEmailBytes(baseDoc, emlBytes, 'EML', {
      pdfParser: customPdfParser,
      ocrProvider: customOcr,
      enableGeminiBackup: false
    });

    assert.strictEqual(processed.extractionMethod, 'CORREO_CON_ADJUNTOS');
    assert.strictEqual(processed.emailMetadata?.sender, 'Carlos Perez <carlos.perez@correo.com>');
    assert.strictEqual(processed.emailMetadata?.subject, 'Reclamo pago no aplicado - Expediente EXP-2026-5050');
    assert.strictEqual(processed.attachments?.length, 4, 'Debe identificar los 4 adjuntos');

    const pdfAtt = processed.attachments!.find(a => a.fileName === 'derecho_peticion.pdf')!;
    const imgAtt = processed.attachments!.find(a => a.fileName === 'comprobante_pago.jpg')!;
    const bankAtt = processed.attachments!.find(a => a.fileName === 'respuesta_anterior_banco.pdf')!;
    const zipAtt = processed.attachments!.find(a => a.fileName === 'soportes_extra.zip')!;

    assert.strictEqual(pdfAtt.role, 'ESCRITO_CLIENTE');
    assert.deepStrictEqual(pdfAtt.failedPages, [3], 'Debe registrar la página 3 con error sin omitir páginas 1 y 2');
    assert.strictEqual(imgAtt.role, 'SOPORTE_COMPROBANTE');
    assert.strictEqual(bankAtt.role, 'RESPUESTA_ANTERIOR_BANCO');
    assert.strictEqual(zipAtt.status, 'NO_COMPATIBLE', 'ZIP debe marcarse no compatible sin detener el correo');

    // Verify integrated description has Sections A, B, C and keeps bank response clearly separated
    assert.ok(processed.structuredDescription.includes('A. INFORMACIÓN DEL CORREO:'));
    assert.ok(processed.structuredDescription.includes('B. INFORMACIÓN DE ADJUNTOS Y SOPORTES:'));
    assert.ok(processed.structuredDescription.includes('C. RELACIÓN ENTRE DOCUMENTOS (EVIDENCIAS):'));
    assert.ok(processed.structuredDescription.includes('respuesta anterior emitida por el banco'));
    assert.ok(processed.structuredDescription.includes('soportes_extra.zip'));
    assert.ok(processed.structuredDescription.includes('77889911'), 'Debe integrar referencia del adjunto');

    // Because ZIP is unsupported and page 3 failed, mass approval must be blocked (REVISION_INDIVIDUAL)
    assert.strictEqual(processed.status, 'REVISION_INDIVIDUAL');
    assert.strictEqual(isDocumentEligibleForMassApproval(processed), false);

    // After user reviews & approves, send to IRIS's existing classifier
    const approvedDoc = { ...processed, status: 'APROBADO' as const };
    const mockFetchNoNetwork = (async () => {
      throw new Error('No se esperaba llamada de red');
    }) as unknown as typeof fetch;

    const classified = await classifyApprovedDocumentsWithIRIS([approvedDoc], {
      fetchFn: mockFetchNoNetwork
    });

    assert.strictEqual(classified.classifiedCount, 1);
    const rec = classified.orchestratorResult.records[0];
    assert.ok(rec.analisis);
    const cat = rec.analisis.categoria_principal || rec.analisis.categoria;
    const sub = rec.analisis.subcategoria_ia || rec.analisis.subcategoria;
    assert.ok(isValidCatalogPair(cat, sub));
    assert.strictEqual(cat, 'PAGOS / ABONOS');
    assert.strictEqual(sub, 'APLICACIÓN DE PAGO');
    assert.strictEqual(rec.trazabilidad_documental?.attachmentsSummary?.length, 4);

    // Verify Excel canonical 10 columns untouched
    const row = buildExportRow(rec);
    for (const col of CANONICAL_ANALYSIS_COLUMNS) {
      assert.ok(col in row, `Falta columna canónica ${col}`);
    }
    console.log('✅ 1. EML multiparte + PDF (texto/OCR/página error) + JPG + respuesta banco + ZIP + IRIS OK');
  }

  // -------------------------------------------------------------------------
  // 2. Conflicting Expedientes across attachments MUST trigger alert & NOT mix content
  // -------------------------------------------------------------------------
  {
    const [baseDoc] = createQueuedDocumentRecords([makeFakeFile('varios_casos.eml', 'message/rfc822')]);
    const emailMeta: EmailMetadata = {
      format: 'EML',
      sender: 'ana.gomez@correo.com',
      date: '2026-03-10',
      subject: 'Expediente EXP-2026-1001 - Cobro de cuota de manejo',
      bodyText: 'Solicito exoneración y devolución de la cuota de manejo cobrada en mi tarjeta de crédito.'
    };

    const conflictingAttachment: EmailAttachmentRecord = {
      id: 'att-conflict',
      fileName: 'otro_caso_cdt.pdf',
      format: 'PDF',
      mimeType: 'application/pdf',
      size: 5120,
      fileType: 'pdf',
      status: 'PROCESADO_CORRECTAMENTE',
      readSummary: 'PDF texto (1 pág.) · Escrito del cliente',
      role: 'ESCRITO_CLIENTE',
      extractionMethod: 'PDF_TEXTO_DIGITAL',
      pageCount: 1,
      pages: [
        {
          pageNumber: 1,
          method: 'PDF_TEXT',
          text: 'Expediente: EXP-2026-9999. Solicito cancelación de CDT por $50.000.000.'
        }
      ],
      failedPages: [],
      rawText: 'Expediente: EXP-2026-9999. Solicito cancelación de CDT por $50.000.000.',
      detectedExpediente: 'EXP-2026-9999',
      extractedFields: {
        numeroExpediente: 'EXP-2026-9999',
        expedienteFuente: 'DOCUMENTO',
        tipoDocumental: 'Solicitud',
        hechos: 'Solicito cancelación de CDT por $50.000.000.',
        peticion: 'Solicito cancelación de CDT por $50.000.000.',
        pretensiones: '',
        producto: 'CDT (Certificado de Depósito a Término)',
        fechas: [],
        valores: [{ value: '$50.000.000', context: 'CDT por $50.000.000', page: 1, sourceFile: 'otro_caso_cdt.pdf' }],
        tarjetaUltimos4: [],
        cus: [],
        referencias: [],
        entidadRelacionada: [],
        seccionesDetectadas: []
      },
      evidences: [],
      alerts: []
    };

    const evaluated = await evaluateParsedEmailWithAttachments(
      baseDoc,
      emailMeta,
      [conflictingAttachment],
      { enableGeminiBackup: false }
    );

    assert.strictEqual(evaluated.hasConflictingExpedientes, true, 'Debe detectar expedientes distintos');
    assert.strictEqual(evaluated.attachments?.[0].excludedDueToConflict, true, 'Adjunto conflictivo debe excluirse');
    assert.strictEqual(evaluated.status, 'REVISION_INDIVIDUAL');
    assert.strictEqual(isDocumentEligibleForMassApproval(evaluated), false);
    assert.ok(
      !evaluated.structuredDescription.includes('$50.000.000'),
      'NO debe mezclar el valor del expediente conflictivo ($50.000.000) en la descripción integrada'
    );
    assert.ok(
      evaluated.alerts.some(a => a.includes('expedientes diferentes')),
      'Debe registrar alerta clara de expedientes diferentes'
    );
    console.log('✅ 2. Protección contra mezcla de expedientes distintos OK');
  }

  // -------------------------------------------------------------------------
  // 3. HTML-only EML XSS sanitization + attachment without headings NOT discarded
  // -------------------------------------------------------------------------
  {
    const safeText = stripHtmlToPlainText(
      '<html><head><style>body{color:red}</style><script>alert("xss")</script></head><body><p>Hola banco,</p><p>No reconozco una compra por $450.000 en mi tarjeta de cr&eacute;dito.</p></body></html>'
    );
    assert.ok(!safeText.includes('alert("xss")'), 'Scripts deben eliminarse por completo');
    assert.ok(!safeText.includes('color:red'), 'Estilos deben eliminarse por completo');
    assert.ok(safeText.includes('$450.000'));

    const roleSupport = detectAttachmentRole('Transacción aprobada. Recibo de pago CUS 12345678.', 'soporte.png');
    assert.strictEqual(roleSupport, 'SOPORTE_COMPROBANTE');
    const roleBank = detectAttachmentRole('Damos respuesta a su solicitud radicada el 10 de febrero.', 'rta.pdf');
    assert.strictEqual(roleBank, 'RESPUESTA_ANTERIOR_BANCO');

    // Attachment without headings must still preserve text & evidence
    const emlNoHeadings = buildMultipartEml({
      from: 'laura@correo.com',
      to: 'pqr@banco.com',
      date: 'Tue, 10 Mar 2026 09:00:00 -0500',
      subject: 'Expediente EXP-2026-7123 - Adjunto detalle de reclamo',
      bodyHtml: '<p>Buenos d&iacute;as, adjunto el documento con el detalle de mi reclamo de fraude.</p><script>window.evil=1</script>',
      attachments: [
        {
          filename: 'carta_sin_titulos.pdf',
          mimeType: 'application/pdf',
          content: 'PDF_NO_HEADINGS'
        }
      ]
    });

    const [baseDoc] = createQueuedDocumentRecords([makeFakeFile('html_email.eml', 'message/rfc822')]);
    const processed = await processEmailBytes(baseDoc, emlNoHeadings, 'EML', {
      pdfParser: async () => ({
        fileType: 'pdf',
        pageCount: 1,
        failedPages: [],
        extractionMethod: 'PDF_TEXTO_DIGITAL',
        hasLowQualityOcr: false,
        rawText: 'Ayer se efectuó una compra no reconocida por $1.350.000 en mi tarjeta de crédito terminada en 8890 que yo nunca autoricé. Les solicito reversar ese cobro fraudulento.',
        pages: [
          {
            pageNumber: 1,
            method: 'PDF_TEXT',
            text: 'Ayer se efectuó una compra no reconocida por $1.350.000 en mi tarjeta de crédito terminada en 8890 que yo nunca autoricé. Les solicito reversar ese cobro fraudulento.'
          }
        ]
      }),
      enableGeminiBackup: false
    });

    assert.ok(!processed.emailMetadata!.bodyText.includes('window.evil'));
    assert.ok(processed.structuredDescription.includes('$1.350.000'), 'No debe descartar adjunto sin encabezados');
    assert.ok(processed.evidences.some(e => e.sourceFile === 'carta_sin_titulos.pdf'));
    console.log('✅ 3. Sanitización HTML segura y preservación de adjunto sin encabezados OK');
  }

  console.log('-'.repeat(84));
  console.log('✅ TODAS LAS PRUEBAS DE CORREOS Y ADJUNTOS PASARON EXITOSAMENTE.');
}

runEmailAttachmentTests().catch(err => {
  console.error('❌ ERROR EN PRUEBAS DE CORREOS Y ADJUNTOS:', err);
  process.exit(1);
});
