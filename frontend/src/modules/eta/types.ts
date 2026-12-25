export type DocumentType = 'invoice' | 'receipt';

export interface NormalizedLineItem {
  itemCode: string;
  description: string;
  quantity: number;
  unitPrice: number;
  tax: number;
  total: number;
}

export interface NormalizedDoc {
  id: string;
  uuid: string;
  date: string;
  type: DocumentType;
  status: string;
  netAmount: number;
  taxTotal: number;
  totalAmount: number;
  items: NormalizedLineItem[];
  errorMessage?: string;
}

export interface EtaTaxTotal {
  taxType?: string;
  amount: number;
}

export interface EtaRawReceiptItem {
  internalCode?: string;
  itemCode?: string;
  description?: string;
  itemName?: string;
  quantity: number;
  unitPrice: number;
  netSale?: number;
  totalSale?: number;
  total?: number;
  taxableItems?: Array<{ taxType?: string; amount: number }>;
  tax?: number;
}

export interface EtaRawReceipt {
  header: {
    receiptNumber: string;
    uuid: string;
    dateTimeIssued?: string;
    status?: string;
  };
  itemData: EtaRawReceiptItem[];
  netAmount?: number;
  totalSales?: number;
  totalAmount: number;
  taxTotals?: EtaTaxTotal[];
  errors?: Array<{ message?: string; code?: string }>;
  errorMessage?: string;
}

export interface EtaRawInvoiceLine {
  internalCode?: string;
  itemCode?: string;
  description?: string;
  quantity: number;
  unitValue?: {
    amountEGP?: number;
    amountSold?: number;
  };
  unitPrice?: number;
  salesTotal?: number;
  netTotal?: number;
  total?: number;
  taxableItems?: Array<{ taxType?: string; amount: number }>;
  tax?: number;
}

export interface EtaRawInvoice {
  internalID: string;
  uuid: string;
  dateTimeIssued?: string;
  status?: string;
  invoiceLines: EtaRawInvoiceLine[];
  netAmount?: number;
  totalSalesAmount?: number;
  totalAmount: number;
  taxTotals?: EtaTaxTotal[];
  validationResults?: {
    status?: string;
    validationSteps?: Array<{
      name?: string;
      status?: string;
      error?: {
        error?: string;
        errorCode?: string;
        innerError?: Array<{ error?: string; errorCode?: string }>;
      };
    }>;
  };
  errorMessage?: string;
}

export interface ReconciliationSummary {
  totalLocal: number;
  totalEta: number;
  matched: number;
  missing: number;
  rejected: number;
  modified: number;
}

export interface ItemDiff {
  itemCode: string;
  description: string;
  etaQty: number;
  localQty: number;
  etaUnitPrice: number;
  localUnitPrice: number;
  etaTotal: number;
  localTotal: number;
  diffAmount: number;
}

export interface MissingRecord {
  id: string;
  uuid: string;
  date: string;
  type: DocumentType;
  localStatus: string;
  netAmount: number;
  taxTotal: number;
  totalAmount: number;
  itemCount: number;
}

export interface RejectedRecord {
  id: string;
  uuid: string;
  date: string;
  type: DocumentType;
  etaStatus: string;
  localStatus: string;
  errorMessage: string;
  etaTotal: number;
  localTotal: number;
}

export interface ModifiedRecord {
  id: string;
  uuid: string;
  date: string;
  type: DocumentType;
  etaTotal: number;
  localTotal: number;
  etaTaxTotal: number;
  localTaxTotal: number;
  diffAmount: number;
  itemDiffs: ItemDiff[];
}

export interface ReconciliationResult {
  summary: ReconciliationSummary;
  missing: MissingRecord[];
  rejected: RejectedRecord[];
  modified: ModifiedRecord[];
}

export interface AvailablePosDevice {
  submitterName: string;
  posSerialNumber: string;
}

export type AutoFixRule = 'CF317' | 'CF311' | 'VALIDATION_ERROR' | 'UNKNOWN';
export type Cf317SubRule =
  | 'CF317_WHITESPACE'
  | 'CF317_CASE_MISMATCH'
  | 'CF317_TOKEN_MISMATCH';

export interface FailingItemDetail {
  index?: number;
  internalCode: string;
  description: string;
  issue: string;
}

export interface AutoFixResult {
  fixable: boolean;
  rule: AutoFixRule;
  subRule?: Cf317SubRule;
  subGroupLabelAr?: string;
  explanationAr: string;
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
  patchedJson?: Record<string, unknown>;
  failingItems?: FailingItemDetail[];
}
