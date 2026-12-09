import assert from 'assert';
import {
  analyzePaymentContext,
  buildPQRSAnalysis,
  classifyPQRDeterministic,
  PQRInputRecord
} from '../src/services/classifierEngine';
import { isValidCatalogPair } from '../src/services/catalog';
import { SAMPLE_PQRS_DATA } from '../src/services/sampleData';
import {
  buildExportRow,
  CANONICAL_ANALYSIS_COLUMNS,
  normalizeNivelConfianza
} from '../src/services/excelService';

export interface PaymentMatrixCase {
  id: string;
  group: 'A_TARJETAS' | 'B_CREDITOS' | 'C_VIVIENDA' | 'D_LIBRANZA' | 'E_VEH_LI_LEASING' | 'F_EXCLUSIONES' | 'G_MULTIMOV_CANALES';
  label: string;
  descripcion: string;
  submotivo?: string;
  producto?: string;
  expectedCategory: string;
  expectedSubcategory?: string;
  expectedProduct?: string;
  expectedReview?: boolean;
  forbiddenCategories?: string[];
  checkSummaryContains?: string[];
}

export const PAYMENT_MATRIX_CASES: PaymentMatrixCase[] = [
  // =========================================================================
  // A. TARJETAS (9 casos obligatorios)
  // =========================================================================
  {
    id: 'PAY-A1',
    group: 'A_TARJETAS',
    label: 'TC - Pago no aplicado',
    descripcion: 'El 12 de febrero pagué $850.000 a mi tarjeta de crédito Visa terminada en 4821 desde el portal web y aún no aparece aplicado en el saldo.',
    expectedCategory: 'PAGOS / ABONOS',
    expectedSubcategory: 'APLICACIÓN DE PAGO',
    expectedProduct: 'TARJETA DE CRÉDITO',
    expectedReview: false
  },
  {
    id: 'PAY-A2',
    group: 'A_TARJETAS',
    label: 'TC - Pago parcial',
    descripcion: 'Realicé un pago por $1.200.000 el 15/02/2026 a mi tarjeta de crédito Mastercard desde corresponsal bancario, pero solo aplicaron $700.000 y falta la diferencia.',
    expectedCategory: 'PAGOS / ABONOS',
    expectedSubcategory: 'APLICACIÓN DE PAGO',
    expectedProduct: 'TARJETA DE CRÉDITO',
    expectedReview: false
  },
  {
    id: 'PAY-A3',
    group: 'A_TARJETAS',
    label: 'TC - Pago duplicado',
    descripcion: 'Me debitaron dos veces el pago de mi tarjeta de crédito por $500.000 el 03/03/2026 desde mi cuenta de ahorros; solicito ajustar el pago duplicado.',
    expectedCategory: 'PAGOS / ABONOS',
    expectedSubcategory: 'APLICACIÓN DE PAGO',
    expectedProduct: 'TARJETA DE CRÉDITO',
    expectedReview: false
  },
  {
    id: 'PAY-A4',
    group: 'A_TARJETAS',
    label: 'TC - Pago aplicado a otra tarjeta',
    descripcion: 'Pagué $640.000 para mi tarjeta de crédito Visa 3310 en oficina, pero el abono quedó aplicado a otra tarjeta de crédito que tengo con el banco.',
    expectedCategory: 'PAGOS / ABONOS',
    expectedSubcategory: 'APLICACIÓN DE PAGO',
    expectedProduct: 'TARJETA DE CRÉDITO',
    expectedReview: false
  },
  {
    id: 'PAY-A5',
    group: 'A_TARJETAS',
    label: 'TC - Pago anterior a migración Itaú',
    descripcion: 'Antes de la migración de Itaú realicé un pago de $920.000 a mi tarjeta de crédito el 28 de enero y ese pago no fue reconocido en la tarjeta migrada.',
    expectedCategory: 'PAGOS / ABONOS',
    expectedSubcategory: 'APLICACIÓN DE PAGO',
    expectedProduct: 'TARJETA DE CRÉDITO',
    expectedReview: false
  },
  {
    id: 'PAY-A6',
    group: 'A_TARJETAS',
    label: 'TC - Devolución de compra (EXCLUSIÓN PAGOS)',
    descripcion: 'Cancelé un pedido en un comercio y el establecimiento ya tramitó la devolución de compra por $320.000 a mi tarjeta de crédito, pero no se refleja.',
    expectedCategory: 'TARJETAS',
    expectedSubcategory: 'COMPRAS Y DEVOLUCIONES',
    expectedProduct: 'TARJETA DE CRÉDITO',
    forbiddenCategories: ['PAGOS / ABONOS']
  },
  {
    id: 'PAY-A7',
    group: 'A_TARJETAS',
    label: 'TC - Reversión de compra (EXCLUSIÓN PAGOS)',
    descripcion: 'Solicito la reversión de compra por $410.000 realizada con mi tarjeta de crédito Visa porque el comercio me cobró por un producto nunca entregado.',
    expectedCategory: 'TARJETAS',
    expectedSubcategory: 'COMPRAS Y DEVOLUCIONES',
    expectedProduct: 'TARJETA DE CRÉDITO',
    forbiddenCategories: ['PAGOS / ABONOS']
  },
  {
    id: 'PAY-A8',
    group: 'A_TARJETAS',
    label: 'TC - Mercado Pago como comercio (EXCLUSIÓN PAGOS)',
    descripcion: 'Tengo un cargo duplicado en Mercado Pago con mi tarjeta de crédito Mastercard por $185.000 y el comercio aún no devuelve el valor.',
    expectedCategory: 'TARJETAS',
    expectedSubcategory: 'COMPRAS Y DEVOLUCIONES',
    expectedProduct: 'TARJETA DE CRÉDITO',
    forbiddenCategories: ['PAGOS / ABONOS']
  },
  {
    id: 'PAY-A9',
    group: 'A_TARJETAS',
    label: 'TC - Consulta de pago mínimo sin pago previo (EXCLUSIÓN PAGOS)',
    descripcion: 'Quisiera consultar cuál es el valor del pago mínimo y la fecha límite de pago de mi tarjeta de crédito para este mes.',
    expectedCategory: 'INFORMACIÓN Y DOCUMENTOS',
    expectedProduct: 'TARJETA DE CRÉDITO',
    forbiddenCategories: ['PAGOS / ABONOS', 'OTRAS']
  },

  // =========================================================================
  // B. CRÉDITOS / CARTERA (6 casos obligatorios)
  // =========================================================================
  {
    id: 'PAY-B1',
    group: 'B_CREDITOS',
    label: 'Crédito - Cuota no reflejada',
    descripcion: 'Pagué la cuota de mi crédito de consumo por $780.000 el 05/03/2026 en corresponsal bancario y todavía no se refleja en el sistema.',
    expectedCategory: 'PAGOS / ABONOS',
    expectedSubcategory: 'APLICACIÓN DE PAGO',
    expectedProduct: 'CRÉDITO DE CONSUMO',
    expectedReview: false
  },
  {
    id: 'PAY-B2',
    group: 'B_CREDITOS',
    label: 'Crédito - Abono a capital no aplicado',
    descripcion: 'Realicé un abono a capital de $3.000.000 a mi crédito de consumo mediante transferencia desde otra entidad el 18/02/2026 y no fue aplicado ni reconocido en el saldo.',
    expectedCategory: 'PAGOS / ABONOS',
    expectedSubcategory: 'APLICACIÓN DE PAGO',
    expectedProduct: 'CRÉDITO DE CONSUMO',
    expectedReview: false
  },
  {
    id: 'PAY-B3',
    group: 'B_CREDITOS',
    label: 'Crédito - Pago aplicado a otra obligación',
    descripcion: 'Realicé el pago de la cuota de mi crédito de consumo 8941 pero el dinero fue aplicado a otra obligación que tengo con el banco; solicito trasladar el pago.',
    expectedCategory: 'CRÉDITOS / CARTERA',
    expectedSubcategory: 'REAPLICACIONES',
    expectedProduct: 'CRÉDITO DE CONSUMO',
    expectedReview: false
  },
  {
    id: 'PAY-B4',
    group: 'B_CREDITOS',
    label: 'Crédito - Pago debitado que no disminuye el saldo',
    descripcion: 'El 20/02/2026 me debitaron $1.150.000 de mi cuenta de ahorros para el pago de mi crédito de consumo pero el saldo de la obligación no disminuye.',
    expectedCategory: 'PAGOS / ABONOS',
    expectedSubcategory: 'APLICACIÓN DE PAGO',
    expectedProduct: 'CRÉDITO DE CONSUMO',
    expectedReview: false
  },
  {
    id: 'PAY-B5',
    group: 'B_CREDITOS',
    label: 'Crédito - Pago duplicado con solicitud expresa de devolución',
    descripcion: 'Se realizó un pago duplicado de la cuota de mi crédito de consumo por $620.000 y solicito expresamente reversar y devolver el segundo pago a mi cuenta de ahorros.',
    expectedCategory: 'CRÉDITOS / CARTERA',
    expectedSubcategory: 'REVERSIÓN',
    expectedProduct: 'CRÉDITO DE CONSUMO',
    expectedReview: false
  },
  {
    id: 'PAY-B6',
    group: 'B_CREDITOS',
    label: 'Crédito - Pago reversado sin explicación',
    descripcion: 'El 02/03/2026 realicé el pago de mi crédito de consumo en oficina por $540.000, apareció registrado y al día siguiente el pago fue reversado dejándome en mora.',
    expectedCategory: 'PAGOS / ABONOS',
    expectedSubcategory: 'APLICACIÓN DE PAGO',
    expectedProduct: 'CRÉDITO DE CONSUMO',
    expectedReview: false
  },

  // =========================================================================
  // C. CRÉDITO DE VIVIENDA (5 casos obligatorios)
  // =========================================================================
  {
    id: 'PAY-C1',
    group: 'C_VIVIENDA',
    label: 'Vivienda - Cuota no aplicada',
    descripcion: 'Pagué la cuota mensual de mi crédito de vivienda por $2.450.000 desde mi cuenta de ahorros el 01/03/2026 y no aparece aplicada en la obligación.',
    expectedCategory: 'PAGOS / ABONOS',
    expectedSubcategory: 'APLICACIÓN DE PAGO',
    expectedProduct: 'CRÉDITO DE VIVIENDA',
    expectedReview: false
  },
  {
    id: 'PAY-C2',
    group: 'C_VIVIENDA',
    label: 'Vivienda - Abono extraordinario a capital no reconocido',
    descripcion: 'Hice un abono extraordinario a capital de $15.000.000 en mi crédito hipotecario en oficina el 14/02/2026 y no fue reconocido en el saldo.',
    expectedCategory: 'PAGOS / ABONOS',
    expectedSubcategory: 'APLICACIÓN DE PAGO',
    expectedProduct: 'CRÉDITO DE VIVIENDA',
    expectedReview: false
  },
  {
    id: 'PAY-C3',
    group: 'C_VIVIENDA',
    label: 'Vivienda - Prepago ya aplicado solicitando reducción de plazo',
    descripcion: 'Efectué un prepago de $10.000.000 a mi crédito de vivienda y solicito reaplicar el abono a capital con reducción de plazo.',
    expectedCategory: 'CRÉDITOS / CARTERA',
    expectedSubcategory: 'REAPLICACIONES',
    expectedProduct: 'CRÉDITO DE VIVIENDA',
    expectedReview: false
  },
  {
    id: 'PAY-C4',
    group: 'C_VIVIENDA',
    label: 'Vivienda - Pago aplicado parcialmente',
    descripcion: 'Transferí $2.800.000 para la cuota de mi crédito de vivienda y únicamente aplicaron $2.100.000; existe una diferencia de $700.000 sin aplicar.',
    expectedCategory: 'PAGOS / ABONOS',
    expectedSubcategory: 'APLICACIÓN DE PAGO',
    expectedProduct: 'CRÉDITO DE VIVIENDA',
    expectedReview: false
  },
  {
    id: 'PAY-C5',
    group: 'C_VIVIENDA',
    label: 'Vivienda - Pago debitado en cuenta origen que no reduce el saldo',
    descripcion: 'El pago de mi crédito de vivienda por $2.300.000 aparece debitado de mi cuenta corriente pero no aparece en el crédito ni reduce el saldo.',
    expectedCategory: 'PAGOS / ABONOS',
    expectedSubcategory: 'APLICACIÓN DE PAGO',
    expectedProduct: 'CRÉDITO DE VIVIENDA',
    expectedReview: false
  },

  // =========================================================================
  // D. LIBRANZA (5 casos obligatorios)
  // =========================================================================
  {
    id: 'PAY-D1',
    group: 'D_LIBRANZA',
    label: 'Libranza - Descuento de nómina no acreditado',
    descripcion: 'Mi empleador realizó el descuento de nómina de $480.000 el 28/02/2026 para mi libranza pero aún no aparece acreditado en la obligación.',
    expectedCategory: 'PAGOS / ABONOS',
    expectedSubcategory: 'APLICACIÓN DE PAGO',
    expectedProduct: 'LIBRANZA',
    expectedReview: false
  },
  {
    id: 'PAY-D2',
    group: 'D_LIBRANZA',
    label: 'Libranza - Descuento no realizado en nómina (NO hubo pago)',
    descripcion: 'Este mes no me realizaron el descuento de nómina correspondiente a la cuota de mi crédito de libranza y quiero verificar por qué no se descontó.',
    expectedCategory: 'CRÉDITOS / CARTERA',
    expectedProduct: 'LIBRANZA',
    forbiddenCategories: ['PAGOS / ABONOS', 'OTRAS']
  },
  {
    id: 'PAY-D3',
    group: 'D_LIBRANZA',
    label: 'Libranza - Descuento duplicado con solicitud de devolución',
    descripcion: 'Me hicieron un descuento duplicado en mi nómina para la libranza de febrero y solicito la devolución del valor cobrado dos veces a mi cuenta.',
    expectedCategory: 'CRÉDITOS / CARTERA',
    expectedSubcategory: 'REVERSIÓN',
    expectedProduct: 'LIBRANZA',
    expectedReview: false
  },
  {
    id: 'PAY-D4',
    group: 'D_LIBRANZA',
    label: 'Libranza - Pago directo no aplicado',
    descripcion: 'Realicé un pago directo adicional de $600.000 a mi libranza en oficina por fuera de nómina el 04/03/2026 y no ha sido aplicado.',
    expectedCategory: 'PAGOS / ABONOS',
    expectedSubcategory: 'APLICACIÓN DE PAGO',
    expectedProduct: 'LIBRANZA',
    expectedReview: false
  },
  {
    id: 'PAY-D5',
    group: 'D_LIBRANZA',
    label: 'Libranza - Descuento aplicado a otra obligación',
    descripcion: 'El descuento de nómina de mi libranza por $510.000 fue aplicado incorrectamente a otra obligación; solicito corregirlo y trasladarlo a mi libranza.',
    expectedCategory: 'CRÉDITOS / CARTERA',
    expectedSubcategory: 'REAPLICACIONES',
    expectedProduct: 'LIBRANZA',
    expectedReview: false
  },

  // =========================================================================
  // E. VEHÍCULO, LIBRE INVERSIÓN Y LEASING (5 casos obligatorios)
  // =========================================================================
  {
    id: 'PAY-E1',
    group: 'E_VEH_LI_LEASING',
    label: 'Vehículo - Cuota no reflejada',
    descripcion: 'Pagué la cuota de mi crédito de vehículo por $1.350.000 desde la aplicación móvil el 06/03/2026 y no se refleja en el saldo.',
    expectedCategory: 'PAGOS / ABONOS',
    expectedSubcategory: 'APLICACIÓN DE PAGO',
    expectedProduct: 'CRÉDITO DE VEHÍCULO',
    expectedReview: false
  },
  {
    id: 'PAY-E2',
    group: 'E_VEH_LI_LEASING',
    label: 'Libre Inversión - Abono no aplicado',
    descripcion: 'Realicé un abono de $950.000 a mi crédito de libre inversión por transferencia interbancaria desde Bancolombia el 07/03/2026 y no aparece aplicado.',
    expectedCategory: 'PAGOS / ABONOS',
    expectedSubcategory: 'APLICACIÓN DE PAGO',
    expectedProduct: 'CRÉDITO DE LIBRE INVERSIÓN',
    expectedReview: false
  },
  {
    id: 'PAY-E3',
    group: 'E_VEH_LI_LEASING',
    label: 'Leasing - Pago anticipado de canon no reconocido',
    descripcion: 'Efectué un pago anticipado del canon mensual de mi leasing habitacional por $3.200.000 el 10/02/2026 y ese pago anticipado no fue reconocido.',
    expectedCategory: 'PAGOS / ABONOS',
    expectedSubcategory: 'APLICACIÓN DE PAGO',
    expectedProduct: 'LEASING',
    expectedReview: false
  },
  {
    id: 'PAY-E4',
    group: 'E_VEH_LI_LEASING',
    label: 'Vehículo - Pago duplicado sin pedir devolución (revisión aplicación)',
    descripcion: 'En mi crédito de vehículo aparece registrado un pago duplicado del mes de febrero por $1.100.000; solicito revisar la aplicación del doble pago.',
    expectedCategory: 'PAGOS / ABONOS',
    expectedSubcategory: 'APLICACIÓN DE PAGO',
    expectedProduct: 'CRÉDITO DE VEHÍCULO',
    expectedReview: false
  },
  {
    id: 'PAY-E5',
    group: 'E_VEH_LI_LEASING',
    label: 'Leasing - Diferencia entre valor pagado y aplicado del canon',
    descripcion: 'Pagué el canon de mi leasing por $2.900.000 el 03/03/2026 pero solo aplicaron $2.400.000; solicito aclarar y aplicar la diferencia de $500.000.',
    expectedCategory: 'PAGOS / ABONOS',
    expectedSubcategory: 'APLICACIÓN DE PAGO',
    expectedProduct: 'LEASING',
    expectedReview: false
  },

  // =========================================================================
  // F. EXCLUSIONES OBLIGATORIAS (11 casos)
  // =========================================================================
  {
    id: 'PAY-F1',
    group: 'F_EXCLUSIONES',
    label: 'Exclusión - Compra con tarjeta (doble cobro comercio)',
    descripcion: 'Me cobraron dos veces una compra con mi tarjeta de crédito en un restaurante el sábado por $210.000.',
    expectedCategory: 'TARJETAS',
    expectedSubcategory: 'COMPRAS Y DEVOLUCIONES',
    forbiddenCategories: ['PAGOS / ABONOS']
  },
  {
    id: 'PAY-F2',
    group: 'F_EXCLUSIONES',
    label: 'Exclusión - Compra no reconocida (FRAUDES)',
    descripcion: 'No reconozco ni autoricé una compra por $1.400.000 realizada con mi tarjeta de crédito en una tienda online.',
    expectedCategory: 'FRAUDES',
    expectedSubcategory: 'OPERACIÓN NO RECONOCIDA',
    forbiddenCategories: ['PAGOS / ABONOS']
  },
  {
    id: 'PAY-F3',
    group: 'F_EXCLUSIONES',
    label: 'Exclusión - Reembolso de comercio',
    descripcion: 'La aerolínea emitió un reembolso de $750.000 a mi tarjeta de crédito Visa hace 10 días y aún no se ve reflejado.',
    expectedCategory: 'TARJETAS',
    expectedSubcategory: 'COMPRAS Y DEVOLUCIONES',
    forbiddenCategories: ['PAGOS / ABONOS']
  },
  {
    id: 'PAY-F4',
    group: 'F_EXCLUSIONES',
    label: 'Exclusión - Cashback no acreditado',
    descripcion: 'No me han acreditado el cashback prometido por los pagos y compras realizados con mi tarjeta de crédito este trimestre.',
    expectedCategory: 'TARJETAS',
    expectedSubcategory: 'MILLAS Y PROGRAMAS DE LEALTAD',
    forbiddenCategories: ['PAGOS / ABONOS']
  },
  {
    id: 'PAY-F5',
    group: 'F_EXCLUSIONES',
    label: 'Exclusión - Intereses corrientes / mora sin pago no aplicado',
    descripcion: 'Considero excesivos los intereses corrientes facturados en el último extracto de mi tarjeta de crédito.',
    expectedCategory: 'COMISIONES Y COBROS',
    expectedSubcategory: 'INTERESES',
    forbiddenCategories: ['PAGOS / ABONOS']
  },
  {
    id: 'PAY-F6',
    group: 'F_EXCLUSIONES',
    label: 'Exclusión - Cuota de manejo',
    descripcion: 'Me cobraron cuota de manejo en mi tarjeta de crédito Mastercard a pesar de tener beneficio de exoneración.',
    expectedCategory: 'CUOTAS DE MANEJO',
    forbiddenCategories: ['PAGOS / ABONOS']
  },
  {
    id: 'PAY-F7',
    group: 'F_EXCLUSIONES',
    label: 'Exclusión - Débito no autorizado (FRAUDES)',
    descripcion: 'No autoricé un débito por $650.000 que hicieron ayer en mi cuenta de ahorros; desconozco totalmente esa operación.',
    expectedCategory: 'FRAUDES',
    expectedSubcategory: 'OPERACIÓN NO RECONOCIDA',
    forbiddenCategories: ['PAGOS / ABONOS']
  },
  {
    id: 'PAY-F8',
    group: 'F_EXCLUSIONES',
    label: 'Exclusión - Certificado de pago / histórico',
    descripcion: 'Solicito certificado de los pagos realizados a mi crédito de vivienda durante el año 2025 para presentar en mi empresa.',
    expectedCategory: 'INFORMACIÓN Y DOCUMENTOS',
    forbiddenCategories: ['PAGOS / ABONOS']
  },
  {
    id: 'PAY-F9',
    group: 'F_EXCLUSIONES',
    label: 'Exclusión - Acuerdo de pago',
    descripcion: 'Solicito celebrar un acuerdo de pago para normalizar mi crédito de libre inversión porque tuve una calamidad laboral.',
    expectedCategory: 'CRÉDITOS / CARTERA',
    expectedSubcategory: 'REFINANCIACIÓN Y ACUERDOS',
    forbiddenCategories: ['PAGOS / ABONOS']
  },
  {
    id: 'PAY-F10',
    group: 'F_EXCLUSIONES',
    label: 'Exclusión - Refinanciación',
    descripcion: 'Deseo solicitar la refinanciación de mi crédito de consumo para ampliar el plazo y bajar la cuota mensual.',
    expectedCategory: 'CRÉDITOS / CARTERA',
    expectedSubcategory: 'REFINANCIACIÓN Y ACUERDOS',
    forbiddenCategories: ['PAGOS / ABONOS']
  },
  {
    id: 'PAY-F11',
    group: 'F_EXCLUSIONES',
    label: 'Exclusión - Consulta informativa sobre canales para pagar',
    descripcion: 'Quisiera información sobre cuáles son los canales disponibles para pagar la cuota mensual de mi crédito y las fechas límite de pago.',
    expectedCategory: 'INFORMACIÓN Y DOCUMENTOS',
    forbiddenCategories: ['PAGOS / ABONOS', 'OTRAS']
  },

  // =========================================================================
  // G. ESCENARIOS TRANSVERSALES: EXCEPCIÓN INTERESES, MÚLTIPLES PAGOS, AMBIGÜEDAD REVERSIÓN
  // =========================================================================
  {
    id: 'PAY-G1',
    group: 'G_MULTIMOV_CANALES',
    label: 'Excepción Sec.10 - Pago no aplicado generó intereses de mora',
    descripcion: 'Pagué mi tarjeta de crédito el 05/02/2026 por $720.000 en corresponsal bancario, el pago no fue aplicado y por eso me cobraron intereses de mora.',
    expectedCategory: 'PAGOS / ABONOS',
    expectedSubcategory: 'APLICACIÓN DE PAGO',
    expectedProduct: 'TARJETA DE CRÉDITO',
    expectedReview: false
  },
  {
    id: 'PAY-G2',
    group: 'G_MULTIMOV_CANALES',
    label: 'Sec.12 - Múltiples pagos con fechas y valores separados sin sumar',
    descripcion: 'Realicé dos pagos a mi tarjeta de crédito Visa 9012: uno el 10/02/2026 por $300.000 que sí aplicó y otro el 14/02/2026 por $450.000 que no aparece reflejado.',
    expectedCategory: 'PAGOS / ABONOS',
    expectedSubcategory: 'APLICACIÓN DE PAGO',
    expectedProduct: 'TARJETA DE CRÉDITO',
    expectedReview: false
  },
  {
    id: 'PAY-G3',
    group: 'G_MULTIMOV_CANALES',
    label: 'Sec.11 - Solicitud de reversar operación ambigua (no aclara si fue pago o compra)',
    descripcion: 'Solicito reversar una operación de $280.000 del 01/03/2026 en mi tarjeta de crédito porque hubo un error.',
    expectedCategory: 'REVISIÓN HUMANA',
    expectedSubcategory: 'INFORMACIÓN INSUFICIENTE',
    expectedReview: true
  },
  {
    id: 'PAY-G4',
    group: 'G_MULTIMOV_CANALES',
    label: 'Sec.5 - Pago realizado por tercero a crédito no aplicado',
    descripcion: 'Un familiar realizó el pago de la cuota de mi crédito de libre inversión por $530.000 en oficina el 08/03/2026 y aún no se ve reflejado.',
    expectedCategory: 'PAGOS / ABONOS',
    expectedSubcategory: 'APLICACIÓN DE PAGO',
    expectedProduct: 'CRÉDITO DE LIBRE INVERSIÓN',
    expectedReview: false
  }
];

export function evaluatePaymentBenchmark(): {
  total: number;
  matrixPassed: number;
  matrixFailed: number;
  pagosAbonosCount: number;
  otrasCount: number;
  revisionHumanaCount: number;
  byProduct: Record<string, number>;
  details: Array<{
    id: string;
    label: string;
    expectedCategory: string;
    actualCategory: string;
    actualSubcategory: string;
    actualProduct: string;
    confianza: number;
    requiereRevision: boolean;
    passed: boolean;
    reason?: string;
  }>;
} {
  const details: Array<{
    id: string;
    label: string;
    expectedCategory: string;
    actualCategory: string;
    actualSubcategory: string;
    actualProduct: string;
    confianza: number;
    requiereRevision: boolean;
    passed: boolean;
    reason?: string;
  }> = [];

  const allRecords: Array<{ id: string; label: string; record: PQRInputRecord; matrixCase?: PaymentMatrixCase }> = [
    ...SAMPLE_PQRS_DATA.map(s => ({
      id: s.numero_expediente,
      label: `SAMPLE: ${s.resumen_original}`,
      record: {
        numero_expediente: s.numero_expediente,
        resumen_original: s.resumen_original,
        descripcion_original: s.descripcion_original,
        submotivo_original: s.submotivo || '',
        producto_original: s.producto || ''
      }
    })),
    ...PAYMENT_MATRIX_CASES.map(mc => ({
      id: mc.id,
      label: mc.label,
      record: {
        numero_expediente: mc.id,
        resumen_original: mc.submotivo || '',
        descripcion_original: mc.descripcion,
        submotivo_original: mc.submotivo || '',
        producto_original: mc.producto || ''
      },
      matrixCase: mc
    }))
  ];

  let matrixPassed = 0;
  let matrixFailed = 0;
  let pagosAbonosCount = 0;
  let otrasCount = 0;
  let revisionHumanaCount = 0;
  const byProduct: Record<string, number> = {};

  for (const item of allRecords) {
    const det = classifyPQRDeterministic(item.record);
    const analysis = buildPQRSAnalysis(item.record, det);

    const cat = analysis.categoria_principal || '';
    const sub = analysis.subcategoria || '';
    const prod = analysis.producto_detectado || 'NO ESPECIFICADO';

    if (cat === 'PAGOS / ABONOS') pagosAbonosCount++;
    if (cat === 'OTRAS') otrasCount++;
    if (analysis.requiere_revision) revisionHumanaCount++;
    byProduct[prod] = (byProduct[prod] || 0) + 1;

    if (item.matrixCase) {
      const mc = item.matrixCase;
      const reasons: string[] = [];
      if (!isValidCatalogPair(cat, sub)) {
        reasons.push(`Par inválido catálogo: ${cat} > ${sub}`);
      }
      if (cat !== mc.expectedCategory) {
        reasons.push(`Cat esperada=${mc.expectedCategory}, obtenida=${cat}`);
      }
      if (mc.expectedSubcategory && sub !== mc.expectedSubcategory) {
        reasons.push(`Sub esperada=${mc.expectedSubcategory}, obtenida=${sub}`);
      }
      if (mc.expectedProduct && prod !== mc.expectedProduct) {
        reasons.push(`Prod esperado=${mc.expectedProduct}, obtenido=${prod}`);
      }
      if (mc.expectedReview !== undefined && analysis.requiere_revision !== mc.expectedReview) {
        reasons.push(`Rev esperada=${mc.expectedReview}, obtenida=${analysis.requiere_revision}`);
      }
      if (mc.forbiddenCategories && mc.forbiddenCategories.includes(cat)) {
        reasons.push(`Categoría prohibida asignada: ${cat}`);
      }
      const ok = reasons.length === 0;
      if (ok) matrixPassed++;
      else matrixFailed++;
      details.push({
        id: mc.id,
        label: mc.label,
        expectedCategory: mc.expectedCategory,
        actualCategory: cat,
        actualSubcategory: sub,
        actualProduct: prod,
        confianza: analysis.confianza,
        requiereRevision: Boolean(analysis.requiere_revision),
        passed: ok,
        reason: reasons.join(' | ')
      });
    } else {
      details.push({
        id: item.id,
        label: item.label,
        expectedCategory: '(SAMPLE)',
        actualCategory: cat,
        actualSubcategory: sub,
        actualProduct: prod,
        confianza: analysis.confianza,
        requiereRevision: Boolean(analysis.requiere_revision),
        passed: true
      });
    }
  }

  return {
    total: allRecords.length,
    matrixPassed,
    matrixFailed,
    pagosAbonosCount,
    otrasCount,
    revisionHumanaCount,
    byProduct,
    details
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const report = evaluatePaymentBenchmark();
  console.log('='.repeat(84));
  console.log(`MATRIZ INTEGRAL PAGOS / ABONOS (${PAYMENT_MATRIX_CASES.length} casos matriz + ${SAMPLE_PQRS_DATA.length} sample = ${report.total} expedientes)`);
  console.log('='.repeat(84));
  for (const d of report.details.filter(x => x.expectedCategory !== '(SAMPLE)')) {
    if (d.passed) {
      console.log(`✅ PASS [${d.id}] ${d.label} -> ${d.actualCategory} > ${d.actualSubcategory} (${d.actualProduct}) [conf=${d.confianza}, rev=${d.requiereRevision ? 'SI' : 'NO'}]`);
    } else {
      console.error(`❌ FAIL [${d.id}] ${d.label} -> ${d.actualCategory} > ${d.actualSubcategory} (${d.actualProduct}) | ${d.reason}`);
    }
  }
  console.log('-'.repeat(84));
  console.log(
    `RESUMEN: ${report.matrixPassed}/${PAYMENT_MATRIX_CASES.length} aprobadas, ${report.matrixFailed} fallidas | PAGOS/ABONOS=${report.pagosAbonosCount}/${report.total} | OTRAS=${report.otrasCount} | REV_HUMANA=${report.revisionHumanaCount}`
  );
  console.log('Distribución por producto:', JSON.stringify(report.byProduct));
  assert.strictEqual(report.matrixFailed, 0, `${report.matrixFailed} casos de la matriz PAGOS / ABONOS fallaron.`);

  // Verificaciones de calidad de campos (Secciones 6, 12, 13 y 14)
  // 1) Trazabilidad multipago sin sumar (PAY-G2)
  const payG2 = PAYMENT_MATRIX_CASES.find(c => c.id === 'PAY-G2')!;
  const payG2Rec: PQRInputRecord = {
    numero_expediente: payG2.id,
    resumen_original: '',
    descripcion_original: payG2.descripcion
  };
  const payG2Det = classifyPQRDeterministic(payG2Rec);
  const payG2Analysis = buildPQRSAnalysis(payG2Rec, payG2Det);
  const payG2Ctx = analyzePaymentContext(payG2.descripcion, '', 'TARJETA DE CRÉDITO');
  assert.ok(payG2Ctx.fechas.includes('10/02/2026') && payG2Ctx.fechas.includes('14/02/2026'), 'PAY-G2 debe conservar ambas fechas por separado');
  assert.ok(payG2Ctx.valores.includes('$300.000') && payG2Ctx.valores.includes('$450.000'), 'PAY-G2 debe conservar ambos valores por separado');
  assert.ok(payG2Ctx.cantidadMovimientos >= 2, 'PAY-G2 debe detectar múltiples movimientos');
  const payG2Resumen = payG2Analysis.resumen_requerimiento || '';
  const payG2Propuesta = payG2Analysis.propuesta_respuesta || '';
  assert.ok(
    payG2Resumen.includes('$300.000') && payG2Resumen.includes('$450.000'),
    'Resumen de PAY-G2 debe listar ambos valores'
  );
  assert.ok(
    !payG2Resumen.includes('750.000') && !payG2Propuesta.includes('750.000'),
    'PAY-G2 NO debe sumar $300.000 + $450.000 en $750.000'
  );

  // 2) Propuesta prudente para Libranza sin asumir que el banco recibió los recursos (PAY-D1)
  const payD1 = PAYMENT_MATRIX_CASES.find(c => c.id === 'PAY-D1')!;
  const payD1Rec: PQRInputRecord = {
    numero_expediente: payD1.id,
    resumen_original: '',
    descripcion_original: payD1.descripcion
  };
  const payD1Analysis = buildPQRSAnalysis(payD1Rec, classifyPQRDeterministic(payD1Rec));
  const payD1Propuesta = payD1Analysis.propuesta_respuesta || '';
  assert.ok(
    /pagadur|empleador|planilla|remitid/i.test(payD1Propuesta),
    'Propuesta de Libranza debe verificar remisión/planilla de la pagaduría sin asumir recaudo del banco'
  );
  assert.ok(
    !/ya validamos|se confirm[oó] que el pago fue recibido|se aplic[oó] exitosamente/i.test(payD1Propuesta),
    'Propuesta no debe afirmar validaciones bancarias no presentes en el texto'
  );

  // 3) Detección de entidad origen y canal interbancario (PAY-E2)
  const payE2 = PAYMENT_MATRIX_CASES.find(c => c.id === 'PAY-E2')!;
  const payE2Ctx = analyzePaymentContext(payE2.descripcion, '', 'CRÉDITO DE LIBRE INVERSIÓN');
  assert.strictEqual(payE2Ctx.entidadOrigen, 'Bancolombia', 'PAY-E2 debe identificar entidad origen Bancolombia');
  assert.strictEqual(payE2Ctx.canal, 'Transferencia interbancaria', 'PAY-E2 debe identificar canal Transferencia interbancaria');

  // 4) Nivel de confianza y conservación exacta de las 10 columnas canónicas del Excel
  const payA1 = PAYMENT_MATRIX_CASES.find(c => c.id === 'PAY-A1')!;
  const payA1Rec: PQRInputRecord = { numero_expediente: payA1.id, resumen_original: '', descripcion_original: payA1.descripcion };
  const payA1Analysis = buildPQRSAnalysis(payA1Rec, classifyPQRDeterministic(payA1Rec));
  assert.strictEqual(normalizeNivelConfianza(payA1Analysis), 'ALTO', 'PAY-A1 claro debe tener nivel ALTO');

  const payG3 = PAYMENT_MATRIX_CASES.find(c => c.id === 'PAY-G3')!;
  const payG3Rec: PQRInputRecord = { numero_expediente: payG3.id, resumen_original: '', descripcion_original: payG3.descripcion };
  const payG3Analysis = buildPQRSAnalysis(payG3Rec, classifyPQRDeterministic(payG3Rec));
  assert.strictEqual(normalizeNivelConfianza(payG3Analysis), 'BAJO', 'PAY-G3 ambiguo en revisión humana debe tener nivel BAJO');

  assert.strictEqual(CANONICAL_ANALYSIS_COLUMNS.length, 11, 'El Excel debe conservar exactamente 11 columnas canónicas de análisis (incluyendo Motivo de revisión)');
  const exportRow = buildExportRow({
    id: 'row-pay-a1',
    numero_expediente: payA1.id,
    resumen_original: '',
    descripcion_original: payA1.descripcion,
    analisis: payA1Analysis
  });
  for (const col of CANONICAL_ANALYSIS_COLUMNS) {
    assert.ok(col in exportRow, `Falta la columna canónica ${col} en buildExportRow`);
  }
  console.log('✅ Verificaciones de trazabilidad multipago, libranza prudente, entidad origen, confianza y 10 columnas Excel OK.');
}
