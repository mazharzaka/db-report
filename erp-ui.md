# Dream Park Financial ERP UI Rules (Strict)

1. **Audience:** Accountants & Financial Managers. ZERO developer jargon in UI.
   - Remove all: `DECIMAL(18,6)`, `Math.trunc`, `Read-Only`, `Type 1..6`, `SQL`, `API`, `Fetch`, `Sync`, `Total / 1.14`, `Cash & Visa & CL`, `(Accruals)`, `(Visitor Spend Analysis)`.
   - Replace `تصدير المصفوفة` with `تصدير التقرير (Excel)`.
   - Put calculation explanations inside a subtle `(?)` hover tooltip in clean Arabic, never printed directly under KPI numbers.

2. **Unified Layout (All 8 Sectors including Sharing & Dream Zoo):**
   - Every page must use the exact same `SectorHeader`, `FilterBar` (quick date presets + custom date range + export/refresh), and `KpiGrid` components.
   - Restore the missing top user bar & breadcrumb in `Dream Zoo`.

3. **Corporate Visuals (No AI Look):**
   - Remove all `bg-gradient`, neon glows, purple/rainbow per-page themes, and colored top borders on KPI cards.
   - Use a unified dark slate palette (`#020617` page bg, `#0f172a` card bg, `1px solid #1e293b` border) across ALL 8 pages.
   - Sector identity color should ONLY appear as a small indicator dot/icon in the sidebar, never tinting entire headers or cards.
   - Enforce `tabular-nums` on all numbers and align `ج.م` cleanly with `text-slate-400`.