/**
 * Local browser OCR service powered by Tesseract.js.
 * Runs entirely in the browser Web Worker without transmitting document images
 * to any third-party OCR API.
 */

export interface OcrRecognitionResult {
  text: string;
  confidence: number; // 0 to 100
  lowQuality: boolean;
}

export type OcrProviderFn = (
  imageSource: Blob | HTMLCanvasElement | string,
  onProgress?: (progress: number) => void
) => Promise<OcrRecognitionResult>;

export const OCR_LOW_QUALITY_THRESHOLD = 65;

let sharedWorkerPromise: Promise<any> | null = null;

async function getOcrWorker(): Promise<any> {
  if (!sharedWorkerPromise) {
    sharedWorkerPromise = (async () => {
      const Tesseract = await import('tesseract.js');
      // Use Spanish language model for Colombian banking PQRS documents
      const worker = await Tesseract.createWorker('spa');
      return worker;
    })().catch(err => {
      sharedWorkerPromise = null;
      throw err;
    });
  }
  return sharedWorkerPromise;
}

/**
 * Recognizes text from an image Blob, File, Canvas or Data URL using local Tesseract.js.
 * Registers low quality when confidence < 65 or text density is severely degraded.
 */
export async function runLocalOcr(
  imageSource: Blob | HTMLCanvasElement | string,
  onProgress?: (progress: number) => void
): Promise<OcrRecognitionResult> {
  onProgress?.(0.1);
  const worker = await getOcrWorker();
  onProgress?.(0.35);

  const result = await worker.recognize(imageSource);
  onProgress?.(1);

  const rawText = String(result?.data?.text || '').trim();
  const confidenceRaw = Number(result?.data?.confidence);
  const confidence = Number.isFinite(confidenceRaw) ? Math.max(0, Math.min(100, Math.round(confidenceRaw))) : 0;

  const lowQuality = isLowQualityOcrText(rawText, confidence);

  return {
    text: rawText,
    confidence,
    lowQuality
  };
}

/**
 * Evaluates whether OCR output should be flagged as low quality.
 */
export function isLowQualityOcrText(text: string, confidence: number): boolean {
  const cleaned = text.trim();
  if (cleaned.length < 20) return true;
  if (confidence < OCR_LOW_QUALITY_THRESHOLD) return true;

  // Check ratio of valid alphabetic/numeric/Spanish characters vs gibberish symbols
  const validChars = (cleaned.match(/[A-Za-zÁÉÍÓÚÜÑáéíóúüñ0-9\s.,;:$%()/\-]/g) || []).length;
  const validityRatio = validChars / Math.max(1, cleaned.length);
  if (validityRatio < 0.78) return true;

  // Check if too many isolated 1-character tokens appear (classic noisy OCR)
  const tokens = cleaned.split(/\s+/).filter(Boolean);
  if (tokens.length >= 10) {
    const singleCharRatio = tokens.filter(t => t.length === 1 && !/^[aeyo0-9]$/i.test(t)).length / tokens.length;
    if (singleCharRatio > 0.35) return true;
  }

  return false;
}

/**
 * Releases the background Tesseract worker if initialized.
 */
export async function terminateOcrWorker(): Promise<void> {
  if (!sharedWorkerPromise) return;
  try {
    const worker = await sharedWorkerPromise;
    await worker.terminate();
  } catch {
    // ignore cleanup errors
  } finally {
    sharedWorkerPromise = null;
  }
}
