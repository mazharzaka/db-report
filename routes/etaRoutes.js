/**
 * دور الملف: تعريف مسارات ETA Guardian في Express وربطها بطبقة الصلاحيات والتحقق والمتحكم.
 * المدخلات: طلبات HTTP على /api/eta/*.
 * المخرجات: Express Router جاهز للتسجيل في server.js.
 */

import { Router } from "express";
import { rbacPlaceholder } from "../middlewares/rbacPlaceholder.js";
import {
  validateEtaErrorsQuery,
  validateEtaReceiptsQuery,
  validateEtaReceiptId,
  validateEtaReceiptLookupQuery,
  validateEtaBranchReconciliationQuery,
  validateEtaAllReceiptsQuery,
} from "../middlewares/etaValidator.js";
import {
  handleGetEtaErrors,
  handleGetResubmitted,
  handleReceiptLookup,
  handleGetEtaFilters,
  handleBranchReconciliation,
  handleCheckBeforeRetry,
  handleSafeRetry,
  handleStep2PortalAudit,
  handleGetAllEtaReceipts,
  handleExportInvalidExcel,
  handleGetEtaReceipts,
  handleDryRunFix,
  handleResubmitReceipt,
} from "../controllers/etaController.js";

const router = Router();
const viewerAccess = rbacPlaceholder(["CFO", "Admin", "BranchManager"]);
const adminAccess = rbacPlaceholder(["CFO", "Admin"]);

router.get("/api/eta/errors", viewerAccess, validateEtaErrorsQuery, handleGetEtaErrors);
router.get("/api/eta/resubmitted", viewerAccess, handleGetResubmitted);
router.get("/api/eta/receipt-lookup", viewerAccess, validateEtaReceiptLookupQuery, handleReceiptLookup);
router.get("/api/eta/filters", viewerAccess, handleGetEtaFilters);
router.get("/api/eta/branch-reconciliation", viewerAccess, validateEtaBranchReconciliationQuery, handleBranchReconciliation);
router.get("/api/eta/all-receipts", viewerAccess, validateEtaAllReceiptsQuery, handleGetAllEtaReceipts);
router.get("/api/eta/export-invalid", viewerAccess, validateEtaBranchReconciliationQuery, handleExportInvalidExcel);
router.get("/api/eta/receipts", viewerAccess, validateEtaReceiptsQuery, handleGetEtaReceipts);
router.post("/api/eta/dry-run-fix", viewerAccess, validateEtaReceiptId, handleDryRunFix);
router.post("/api/eta/resubmit", adminAccess, validateEtaReceiptId, handleResubmitReceipt);
router.post("/api/eta-reconciliation/check-before-retry", viewerAccess, handleCheckBeforeRetry);
router.post("/api/eta-reconciliation/safe-retry", adminAccess, handleSafeRetry);
router.get("/api/eta-reconciliation/step2-audit", viewerAccess, validateEtaBranchReconciliationQuery, handleStep2PortalAudit);

export default router;
