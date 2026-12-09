import {
  AttachmentRole,
  DocumentPageContent,
  EmailMetadata
} from './documentTypes';

export interface RawExtractedAttachment {
  fileName: string;
  mimeType: string;
  content: Uint8Array;
  size: number;
  format: string;
  fileType: 'pdf' | 'image' | 'docx' | 'unsupported';
}

export interface ParsedEmailEnvelope {
  metadata: EmailMetadata;
  attachments: RawExtractedAttachment[];
}

/**
 * Safely converts untrusted HTML email body into readable plain text.
 * Never evaluates scripts or injects HTML into the DOM.
 */
export function stripHtmlToPlainText(html: string): string {
  if (!html) return '';
  const namedEntities: Record<string, string> = {
    nbsp: ' ',
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    aacute: 'á',
    eacute: 'é',
    iacute: 'í',
    oacute: 'ó',
    uacute: 'ú',
    ntilde: 'ñ',
    uuml: 'ü',
    Aacute: 'Á',
    Eacute: 'É',
    Iacute: 'Í',
    Oacute: 'Ó',
    Uacute: 'Ú',
    Ntilde: 'Ñ',
    Uuml: 'Ü',
    iquest: '¿',
    iexcl: '¡'
  };
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&([a-zA-Z]+);/g, (m, name) => (name in namedEntities ? namedEntities[name] : m))
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code < 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/[ \t]+/g, ' ')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function getExtensionFormat(fileName: string, mimeType = ''): {
  format: string;
  fileType: 'pdf' | 'image' | 'docx' | 'unsupported';
} {
  const lower = (fileName || '').toLowerCase();
  const mime = (mimeType || '').toLowerCase();

  if (lower.endsWith('.pdf') || mime === 'application/pdf') {
    return { format: 'PDF', fileType: 'pdf' };
  }
  if (lower.endsWith('.jpg') || mime === 'image/jpg') {
    return { format: 'JPG', fileType: 'image' };
  }
  if (lower.endsWith('.jpeg') || mime === 'image/jpeg') {
    return { format: 'JPEG', fileType: 'image' };
  }
  if (lower.endsWith('.png') || mime === 'image/png') {
    return { format: 'PNG', fileType: 'image' };
  }
  if (
    lower.endsWith('.docx') ||
    mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    return { format: 'DOCX', fileType: 'docx' };
  }

  const extMatch = lower.match(/\.([a-z0-9]{1,8})$/);
  return {
    format: extMatch ? extMatch[1].toUpperCase() : 'DESCONOCIDO',
    fileType: 'unsupported'
  };
}

function toUint8Array(data: unknown): Uint8Array {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  if (typeof data === 'string') {
    return new TextEncoder().encode(data);
  }
  return new Uint8Array(0);
}

/**
 * Parses an RFC 5322 .eml email buffer using postal-mime and extracts
 * sender, date, subject, body text, and ALL attachments.
 */
export async function parseEmlBuffer(buffer: ArrayBuffer | Uint8Array): Promise<ParsedEmailEnvelope> {
  const postalMod: any = await import('postal-mime');
  const PostalMime = postalMod.default || postalMod;
  const parser = new PostalMime();
  const email = await parser.parse(buffer);

  const sender = email.from
    ? email.from.name
      ? `${email.from.name} <${email.from.address || ''}>`.trim()
      : email.from.address || 'Remitente no especificado'
    : 'Remitente no especificado';

  const recipients = Array.isArray(email.to)
    ? email.to
        .map((r: any) => (r.name ? `${r.name} <${r.address || ''}>` : r.address))
        .filter(Boolean)
        .join(', ')
    : undefined;

  const date = email.date ? String(email.date) : 'Fecha no especificada';
  const subject = (email.subject || '').trim() || 'Sin asunto';
  const bodyText =
    (email.text && email.text.trim()) ||
    stripHtmlToPlainText(email.html || '') ||
    '';

  const rawAttachments: RawExtractedAttachment[] = [];
  const list = Array.isArray(email.attachments) ? email.attachments : [];

  list.forEach((att: any, idx: number) => {
    const bytes = toUint8Array(att.content);
    const mime = String(att.mimeType || 'application/octet-stream');
    const fallbackExt =
      mime === 'application/pdf'
        ? '.pdf'
        : mime === 'image/png'
        ? '.png'
        : mime === 'image/jpeg'
        ? '.jpg'
        : '';
    const fileName = String(att.filename || `adjunto_${idx + 1}${fallbackExt}`).trim();
    const { format, fileType } = getExtensionFormat(fileName, mime);

    rawAttachments.push({
      fileName,
      mimeType: mime,
      content: bytes,
      size: bytes.byteLength,
      format,
      fileType
    });
  });

  return {
    metadata: {
      format: 'EML',
      sender,
      recipients,
      date,
      subject,
      bodyText
    },
    attachments: rawAttachments
  };
}

/**
 * Parses an Outlook .msg buffer using @kenjiuno/msgreader and extracts
 * sender, date, subject, body text, and ALL embedded attachments.
 */
export async function parseMsgBuffer(buffer: ArrayBuffer | Uint8Array): Promise<ParsedEmailEnvelope> {
  const msgMod: any = await import('@kenjiuno/msgreader');
  const MsgReaderCtor = msgMod?.default?.default || msgMod?.default || msgMod;

  const arrayBuffer =
    buffer instanceof ArrayBuffer
      ? buffer
      : buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);

  const reader = new MsgReaderCtor(arrayBuffer);
  const fileData = reader.getFileData();

  if (fileData?.error) {
    throw new Error(`Error leyendo archivo MSG: ${fileData.error}`);
  }

  const senderName = (fileData.senderName || '').trim();
  const senderEmail = (fileData.senderEmail || fileData.senderSmtpAddress || '').trim();
  const sender =
    senderName && senderEmail
      ? `${senderName} <${senderEmail}>`
      : senderName || senderEmail || 'Remitente no especificado';

  const recipients = Array.isArray(fileData.recipients)
    ? fileData.recipients
        .map((r: any) => r?.email || r?.name)
        .filter(Boolean)
        .join(', ')
    : undefined;

  const date =
    String(
      fileData.messageDeliveryTime ||
        fileData.clientSubmitTime ||
        fileData.creationTime ||
        ''
    ).trim() || 'Fecha no especificada';

  const subject = String(fileData.subject || '').trim() || 'Sin asunto';
  const bodyText =
    (typeof fileData.body === 'string' && fileData.body.trim()) ||
    stripHtmlToPlainText(typeof fileData.bodyHtml === 'string' ? fileData.bodyHtml : '') ||
    '';

  const rawAttachments: RawExtractedAttachment[] = [];
  const msgAtts = Array.isArray(fileData.attachments) ? fileData.attachments : [];

  msgAtts.forEach((attMeta: any, idx: number) => {
    try {
      const attData = reader.getAttachment(attMeta);
      const bytes = toUint8Array(attData?.content);
      const fileName = String(
        attData?.fileName || attMeta?.fileName || attMeta?.fileNameShort || `adjunto_${idx + 1}`
      ).trim();
      const mime = String(attMeta?.attachMimeTag || 'application/octet-stream');
      const { format, fileType } = getExtensionFormat(fileName, mime);

      rawAttachments.push({
        fileName,
        mimeType: mime,
        content: bytes,
        size: bytes.byteLength,
        format,
        fileType
      });
    } catch {
      const fileName = String(attMeta?.fileName || attMeta?.fileNameShort || `adjunto_${idx + 1}`).trim();
      const { format, fileType } = getExtensionFormat(fileName, attMeta?.attachMimeTag || '');
      rawAttachments.push({
        fileName,
        mimeType: String(attMeta?.attachMimeTag || 'application/octet-stream'),
        content: new Uint8Array(0),
        size: 0,
        format,
        fileType
      });
    }
  });

  return {
    metadata: {
      format: 'MSG',
      sender,
      recipients,
      date,
      subject,
      bodyText
    },
    attachments: rawAttachments
  };
}

/**
 * Extracts raw text from a .docx buffer using mammoth (browser & Node compatible).
 */
export async function parseDocxArrayBuffer(buffer: ArrayBuffer | Uint8Array): Promise<DocumentPageContent[]> {
  const mammothMod: any = await import('mammoth');
  const mammoth = mammothMod.default || mammothMod;

  const arrayBuffer =
    buffer instanceof ArrayBuffer
      ? buffer
      : buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);

  // mammoth accepts { arrayBuffer } in browser and { buffer } in Node
  const isNodeBufferSupported = typeof Buffer !== 'undefined';
  const input = isNodeBufferSupported
    ? { buffer: Buffer.from(new Uint8Array(arrayBuffer)) }
    : { arrayBuffer };

  const result = await mammoth.extractRawText(input);
  const fullText = String(result?.value || '').trim();

  if (!fullText) {
    return [{ pageNumber: 1, text: '', method: 'DOCX_TEXT' }];
  }

  // Split by form feed if present; otherwise single logical page
  const chunks = fullText
    .split(/\f+/)
    .map(c => c.trim())
    .filter(Boolean);

  return chunks.map((text, idx) => ({
    pageNumber: idx + 1,
    text,
    method: 'DOCX_TEXT' as const
  }));
}

/**
 * Classifies the documentary role of an attachment so the integrator obeys Section 5 rules:
 * - Never confuse a bank's previous response with a new client request.
 * - Never assume a receipt/support PDF is a client petition.
 * - Recognize formal client filings (Derecho de petición, Queja, Reclamo, etc.).
 */
export function detectAttachmentRole(text: string, fileName: string): AttachmentRole {
  const norm = `${fileName}\n${text}`.toLowerCase();

  // 1. Previous bank response (antecedent — MUST NOT be treated as a new client petition)
  const bankResponseRegex =
    /\b(?:damos\s+respuesta\s+a\s+su|en\s+respuesta\s+a\s+su\s+(?:solicitud|comunicaci[oó]n|reclamaci[oó]n|derecho\s+de\s+petici[oó]n|pqr)|nos\s+permitimos\s+informar(?:le)?|respuesta\s+definitiva\s+al\s+caso|gerencia\s+de\s+servicio\s+al\s+cliente|atenci[oó]n\s+al\s+consumidor\s+financiero\s+del\s+banco|agradecemos\s+haberse\s+comunicado\s+con\s+(?:nosotros|el\s+banco)|una\s+vez\s+realizadas\s+las\s+validaciones\s+internas)\b/i;
  if (bankResponseRegex.test(text)) {
    return 'RESPUESTA_ANTERIOR_BANCO';
  }

  // 2. Formal client filing (Derecho de petición / escrito / carta con hechos y solicitudes)
  const clientFilingRegex =
    /\b(?:derecho\s+de\s+petici[oó]n|hechos\s*:|solicito\s*:|peticiones\s*:|pretensiones\s*:|interpongo\s+(?:queja|reclamo|recurso)|respetados\s+se[ñn]ores|me\s+dirijo\s+a\s+ustedes\s+para\s+solicitar)\b/i;
  if (clientFilingRegex.test(text)) {
    return 'ESCRITO_CLIENTE';
  }

  // 3. Support / receipt / voucher / bank statement / payroll slip
  const supportRegex =
    /\b(?:comprobante|recibo\s+de\s+pago|soporte\s+de\s+pago|constancia\s+de\s+pago|transacci[oó]n\s+(?:aprobada|exitosa)|cus\s*[:#]?\s*\d|voucher|extracto\s+(?:bancario|mensual|de\s+tarjeta)|desprendible\s+de\s+n[oó]mina|planilla\s+de\s+descuento|factura\s+electr[oó]nica|certificado\s+bancario)\b/i;
  if (supportRegex.test(norm)) {
    return 'SOPORTE_COMPROBANTE';
  }

  return 'DOCUMENTO_COMPLEMENTARIO';
}

/**
 * Helper to create a browser File from raw bytes when available (for PDF/image viewers).
 */
export function createFileFromAttachmentBytes(
  bytes: Uint8Array,
  fileName: string,
  mimeType: string
): { file?: File; previewUrl?: string } {
  try {
    if (typeof File === 'undefined') return {};
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const file = new File([copy], fileName, { type: mimeType });
    const previewUrl =
      typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
        ? URL.createObjectURL(file)
        : undefined;
    return { file, previewUrl };
  } catch {
    return {};
  }
}
