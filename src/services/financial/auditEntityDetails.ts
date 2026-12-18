import { db } from '../../database/db';
import { formatDateTime, formatNativeCurrency } from '../../utils/formatters';
import type { AuditFinding } from './financialAuditEngine';

export interface ResolvedAuditEntityDetail {
  status: 'ok' | 'forbidden' | 'not_found';
  entityType: AuditFinding['entityType'];
  entityId: string;
  title: string;
  subtitle?: string;
  message?: string;
  fields: Array<{ label: string; value: string }>;
}

const ALLOWED_ENTITY_INSPECT_ROLES = new Set(['admin', 'owner', 'accountant']);

/**
 * Checks whether the current actor is permitted to inspect detailed financial entities.
 */
export function canInspectFinancialEntity(user?: { role?: string | null } | null): boolean {
  return Boolean(user?.role && ALLOWED_ENTITY_INSPECT_ROLES.has(String(user.role).toLowerCase()));
}

/**
 * Resolves full details for an audit finding or treasury row strictly by internal entityId and entityType.
 * Never falls back to display reference numbers (ticketNumber / shiftNumber / code), guaranteeing uniqueness
 * when two records share the same display reference.
 */
export function resolveAuditEntityDetails(
  entityType: AuditFinding['entityType'],
  entityId: string,
  user?: { role?: string | null } | null
): ResolvedAuditEntityDetail {
  if (!canInspectFinancialEntity(user)) {
    return {
      status: 'forbidden',
      entityType,
      entityId,
      title: 'صلاحية غير كافية',
      message: 'صلاحيات حسابك لا تسمح بعرض تفاصيل هذا الكيان المالي.',
      fields: []
    };
  }

  const trimmedId = String(entityId || '').trim();
  if (!trimmedId) {
    return {
      status: 'not_found',
      entityType,
      entityId,
      title: 'كيان غير متاح',
      message: 'المعرّف الداخلي للكيان غير متوفر.',
      fields: []
    };
  }

  if (entityType === 'ticket') {
    const t =
      db.getTickets().find(x => x.id === trimmedId) ||
      db.getDealerTickets().find(x => x.id === trimmedId);
    if (!t) {
      return {
        status: 'not_found',
        entityType,
        entityId: trimmedId,
        title: 'التذكرة غير متاحة',
        message: `لم يتم العثور على تذكرة بالمعرّف الداخلي (${trimmedId}) في السجل النشط.`,
        fields: []
      };
    }
    return {
      status: 'ok',
      entityType,
      entityId: t.id,
      title: `تفاصيل التذكرة #${t.ticketNumber || t.id}`,
      subtitle: `المعرّف الداخلي الفريد: ${t.id}`,
      fields: [
        { label: 'المعرّف الداخلي', value: t.id },
        { label: 'المرجع الظاهر', value: `#${t.ticketNumber || '-'}` },
        { label: 'القسم', value: t.department === 'dealers' ? 'التجار' : 'الزبائن' },
        { label: 'الحالة', value: String(t.status || '-') },
        { label: 'العميل / التاجر', value: t.customerName || '-' },
        { label: 'المطلوب / الإجمالي', value: formatNativeCurrency(Number(t.requiredAmount || 0), 'EGP') },
        {
          label: 'المقبوض الفعلي',
          value:
            t.receivedAmount !== undefined && t.receivedAmount !== null
              ? formatNativeCurrency(Number(t.receivedAmount), 'EGP')
              : 'غير مسجل'
        },
        {
          label: 'الكاش باك المستخدم / المكتسب',
          value: `${formatNativeCurrency(Number(t.cashbackUsed || 0), 'EGP')} / +${formatNativeCurrency(Number(t.cashbackEarned || 0), 'EGP')}`
        },
        { label: 'صافي الربح', value: t.netProfit !== undefined && t.netProfit !== null ? formatNativeCurrency(Number(t.netProfit), 'EGP') : 'غير مكتمل' },
        { label: 'تاريخ الإنشاء', value: formatDateTime(t.createdAt) }
      ]
    };
  }

  if (entityType === 'customer' || entityType === 'dealer') {
    const list = entityType === 'dealer' ? db.getDealers(true) : db.getCustomers(true);
    const party = list.find(p => p.id === trimmedId);
    if (!party) {
      return {
        status: 'not_found',
        entityType,
        entityId: trimmedId,
        title: entityType === 'dealer' ? 'التاجر غير متاح' : 'العميل غير متاح',
        message: `لم يتم العثور على السجل بالمعرّف الداخلي (${trimmedId}).`,
        fields: []
      };
    }
    return {
      status: 'ok',
      entityType,
      entityId: party.id,
      title: `${entityType === 'dealer' ? 'ملف التاجر' : 'ملف العميل'}: ${party.name}`,
      subtitle: `المعرّف الداخلي الفريد: ${party.id}`,
      fields: [
        { label: 'المعرّف الداخلي', value: party.id },
        { label: 'الكود', value: party.code || '-' },
        { label: 'الهاتف', value: party.phone || '-' },
        { label: 'رصيد الكاش باك', value: formatNativeCurrency(Number(party.cashbackBalance || 0), 'EGP') },
        { label: 'رصيد الإحالات', value: formatNativeCurrency(Number(party.referralWalletBalance || 0), 'EGP') },
        { label: 'الرصيد الأساسي (الأمانات)', value: formatNativeCurrency(Number(party.accountBalance || 0), 'EGP') }
      ]
    };
  }

  if (entityType === 'wallet' || entityType === 'treasury') {
    const wallet =
      db.getStoreWallets().find(w => w.id === trimmedId) ||
      db.getDealerWallets().find(w => w.id === trimmedId);
    if (!wallet) {
      return {
        status: 'not_found',
        entityType,
        entityId: trimmedId,
        title: 'المحفظة / الخزنة غير متاحة',
        message: `لم يتم العثور على وعاء مالي بالمعرّف (${trimmedId}).`,
        fields: []
      };
    }
    const cur = String(wallet.currency || 'EGP').toUpperCase();
    return {
      status: 'ok',
      entityType,
      entityId: wallet.id,
      title: wallet.name,
      subtitle: `المعرّف الداخلي: ${wallet.id}`,
      fields: [
        { label: 'المعرّف الداخلي', value: wallet.id },
        { label: 'النوع', value: String(wallet.type || '-') },
        { label: 'العملة', value: cur },
        { label: 'الرصيد الحالي', value: formatNativeCurrency(Number(wallet.balance || 0), cur) },
        { label: 'الحالة', value: wallet.isFrozen ? 'مجمدة' : 'نشطة' }
      ]
    };
  }

  if (entityType === 'settlement') {
    const st =
      db.getSettlements().find(s => s.id === trimmedId) ||
      db.getDealerDailySettlements().find(s => s.id === trimmedId);
    if (!st) {
      return {
        status: 'not_found',
        entityType,
        entityId: trimmedId,
        title: 'تسوية الوردية غير متاحة',
        message: `لم يتم العثور على التسوية بالمعرّف (${trimmedId}).`,
        fields: []
      };
    }
    return {
      status: 'ok',
      entityType,
      entityId: st.id,
      title: `تسوية الوردية ${st.shiftNumber}`,
      subtitle: `المعرّف الداخلي: ${st.id}`,
      fields: [
        { label: 'المعرّف الداخلي', value: st.id },
        { label: 'رقم الوردية', value: st.shiftNumber },
        { label: 'الحالة', value: st.status },
        { label: 'القائم بالإغلاق', value: st.closedBy || st.employeeName || '-' },
        { label: 'المتوقع / الفعلي', value: `${formatNativeCurrency(st.expectedCash, 'EGP')} / ${formatNativeCurrency(st.actualCash, 'EGP')}` },
        { label: 'الفارق', value: formatNativeCurrency(st.difference, 'EGP') },
        { label: 'تاريخ الإغلاق', value: formatDateTime(st.closedAt || st.createdAt) }
      ]
    };
  }

  if (entityType === 'withdrawal') {
    const wd =
      db.getBalanceWithdrawals().find(w => w.id === trimmedId) ||
      db.getDealerBalanceWithdrawals().find(w => w.id === trimmedId);
    if (!wd) {
      return {
        status: 'not_found',
        entityType,
        entityId: trimmedId,
        title: 'طلب السحب غير متاح',
        message: `لم يتم العثور على عملية السحب بالمعرّف (${trimmedId}).`,
        fields: []
      };
    }
    return {
      status: 'ok',
      entityType,
      entityId: wd.id,
      title: `سحب رصيد #${wd.id}`,
      subtitle: `الطرف: ${wd.partyName}`,
      fields: [
        { label: 'المعرّف الداخلي', value: wd.id },
        { label: 'الطرف', value: `${wd.partyName} (${wd.partyId})` },
        { label: 'الإجمالي', value: formatNativeCurrency(wd.totalAmount, 'EGP') },
        { label: 'الحالة', value: wd.status },
        { label: 'التاريخ', value: formatDateTime(wd.createdAt) }
      ]
    };
  }

  if (entityType === 'vault') {
    if (trimmedId === 'cash_EGP' || trimmedId === 'cash_USD' || trimmedId === 'vault_main') {
      const summary = db.getMainVaultSummary();
      const isUsd = trimmedId === 'cash_USD';
      return {
        status: 'ok',
        entityType,
        entityId: trimmedId,
        title: isUsd ? 'الخزنة الرئيسية (USD)' : 'الخزنة الرئيسية (EGP)',
        subtitle: `المعرّف: ${trimmedId}`,
        fields: [
          { label: 'الرصيد الحالي بالجنيه', value: formatNativeCurrency(summary.balanceEGP, 'EGP') },
          { label: 'الرصيد الحالي بالدولار', value: formatNativeCurrency(summary.balanceUSD, 'USD') },
          { label: 'آخر تحديث', value: formatDateTime(summary.lastUpdated) }
        ]
      };
    }
  }

  return {
    status: 'not_found',
    entityType,
    entityId: trimmedId,
    title: 'كيان غير متاح',
    message: `لا توجد تفاصيل متاحة للكيان (${entityType}:${trimmedId}).`,
    fields: []
  };
}
