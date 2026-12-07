import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import type { GeminiDocumentExtractionPayload } from '../src/services/documentExtractor';

const GEMINI_DOC_MODEL = 'gemini-4-hydrogen';
const GEMINI_DOC_TIMEOUT_MS = 45000;

let docAiInstance: GoogleGenAI | null = null;

function getDocAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY no está configurada en el servidor.');
  }
  if (!docAiInstance) {
    docAiInstance = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build'
        }
      }
    });
  }
  return docAiInstance;
}

const DOCUMENT_EXTRACTION_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    tipoDocumental: {
      type: Type.STRING,
      description: 'Tipo de documento bancario/PQRS si hay evidencia expresa (ej. Derecho de petición, Queja, Reclamo, Solicitud, Recurso, Comunicación de cliente, Defensor del Consumidor Financiero, Remisión de entidad de control). Si no consta, devolver "No identificado".'
    },
    numeroExpediente: {
      type: Type.STRING,
      description: 'Número de expediente o radicado SOLO si aparece expresamente en el texto del documento. Si no aparece, cadena vacía.'
    },
    hechos: {
      type: Type.STRING,
      description: 'Relato fiel de lo que manifiesta el cliente en el documento (qué ocurrió y qué inconveniente presenta), sin transformar manifestaciones en hechos comprobados por el banco y sin perder términos bancarios clave.'
    },
    peticion: {
      type: Type.STRING,
      description: 'Qué solicita exactamente el cliente al banco. No inventar peticiones si no están en el texto.'
    },
    pretensiones: {
      type: Type.STRING,
      description: 'Qué solución o resultado espera obtener el cliente, si se menciona expresamente.'
    },
    producto: {
      type: Type.STRING,
      description: 'Producto financiero mencionado EXPRESAMENTE (ej. Tarjeta de crédito, Crédito de vivienda, Crédito de consumo, Libranza, Leasing, CDT, Cuenta de ahorros, Cuenta corriente, Seguro). NO inferir por palabras genéricas aisladas como "cuenta", "crédito" o "tarjeta". Si no consta expresamente, devolver "No especificado expresamente".'
    },
    fechas: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          value: { type: Type.STRING },
          context: { type: Type.STRING },
          page: { type: Type.INTEGER }
        }
      },
      description: 'Fechas principales del caso con su contexto (excluyendo fechas solo de anexos).'
    },
    valores: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          value: { type: Type.STRING },
          context: { type: Type.STRING },
          page: { type: Type.INTEGER }
        }
      },
      description: 'Montos principales mencionados en el caso con su contexto (excluyendo anexos). No sumar montos distintos.'
    },
    tarjetaUltimos4: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: 'Únicamente los últimos 4 dígitos de tarjeta si están visibles y son pertinentes.'
    },
    cus: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          value: { type: Type.STRING },
          context: { type: Type.STRING },
          page: { type: Type.INTEGER }
        }
      },
      description: 'Códigos CUS mencionados y su contexto.'
    },
    referencias: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          value: { type: Type.STRING },
          context: { type: Type.STRING },
          page: { type: Type.INTEGER }
        }
      },
      description: 'Referencias de operación, transacción o comprobante mencionadas.'
    },
    entidadRelacionada: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
      description: 'Entidades mencionadas expresamente en el documento.'
    }
  }
};

/**
 * Controlled server-side Gemini backup for document information extraction ONLY.
 * Strictly forbidden from classifying PQRS, assigning categories/subcategories,
 * or inventing facts not present in the source document.
 */
export async function extractDocumentFieldsWithGeminiBackup(
  documentText: string,
  fileName: string,
  reason: string
): Promise<GeminiDocumentExtractionPayload> {
  const ai = getDocAiClient();

  const systemInstruction = [
    'Eres un asistente especializado EXCLUSIVAMENTE en extracción fiel de información documental bancaria para PQRS.',
    'REGLAS ESTRICTAS:',
    '1. NO clasifiques el expediente, NO asignes categorías ni subcategorías PQRS.',
    '2. Extrae ÚNICAMENTE información que exista expresamente en el texto suministrado. Nunca inventes ni completes datos faltantes.',
    '3. Distingue con rigor entre HECHOS (lo que relata/manifiesta el cliente), PETICIÓN (lo que solicita exactamente) y PRETENSIONES (lo que espera obtener).',
    '4. Nunca transformes manifestaciones del cliente en hechos comprobados por el banco.',
    '5. Conserva las expresiones bancarias relevantes (ej. pago no aplicado, compra no reconocida, cuota de manejo, libranza, CDT, PSE, GMF, seguro, embargo, intereses, etc.) sin recortar información clave.',
    '6. NO infieras un producto financiero por palabras genéricas aisladas ("cuenta", "crédito", "tarjeta").',
    '7. No confundas fechas, valores o referencias que pertenezcan únicamente a anexos con los datos principales del caso.',
    '8. Si hay varios montos o fechas, consérvalos separados sin sumarlos.'
  ].join('\n');

  const prompt = [
    `Archivo de origen: ${fileName}`,
    `Motivo del respaldo de extracción: ${reason}`,
    '--- INICIO DEL TEXTO EXTRAÍDO DEL DOCUMENTO ---',
    documentText,
    '--- FIN DEL TEXTO EXTRAÍDO DEL DOCUMENTO ---',
    'Devuelve exclusivamente el objeto JSON conforme al esquema.'
  ].join('\n\n');

  const timeoutPromise = new Promise<never>((_, reject) =>
    setTimeout(() => reject(new Error('Tiempo de espera agotado en extracción documental asistida (45s).')), GEMINI_DOC_TIMEOUT_MS)
  );

  const response = await Promise.race([
    ai.models.generateContent({
      model: GEMINI_DOC_MODEL,
      contents: prompt,
      config: {
        systemInstruction,
        responseMimeType: 'application/json',
        responseSchema: DOCUMENT_EXTRACTION_SCHEMA,
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW }
      }
    }),
    timeoutPromise
  ]);

  const rawJson = (response.text ?? '{}').trim();
  const parsed = JSON.parse(rawJson) as GeminiDocumentExtractionPayload;
  return parsed;
}
