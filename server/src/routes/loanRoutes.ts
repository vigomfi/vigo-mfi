import { Router, Request, Response } from 'express';
import mongoose from 'mongoose';
import { Loan } from '../models/Loan';
import { Customer } from '../models/Customer';
import { Group } from '../models/Group';
import { Branch } from '../models/Branch';
import { Installment } from '../models/Installment';
import { Payment } from '../models/Payment';
import { Expense } from '../models/Expense';
import { FollowUp } from '../models/FollowUp';
import { User } from '../models/User';
import { calculateLoanSchedule, getNextWeekdayDate, calculateInstallmentDueDate, shiftSundayToSaturday, applyLoanTierAndBalanceGuard } from '../services/loanCalculator';
import { calculateEarlySettlement, allocateEarlySettlementAcrossInstallments } from '../services/earlySettlementService';
import { adjustBranchCurrentAccountBalance, recordCashbookEntry, recordSavingsReturnRefundOnClosure } from '../services/cashbookService';
import { invalidateLedgerCache } from './cashbookRoutes';
import { invalidateDashboardCache, onDashboardCacheInvalidate } from './dashboardRoutes';

const LOAN_HEADER_COUNTS_CACHE_TTL_MS = 5 * 60 * 1000;
const loanHeaderCountsCache = new Map<string, { counts: [number, number]; expiresAt: number }>();
onDashboardCacheInvalidate(() => {
  loanHeaderCountsCache.clear();
});
import { getNextReceiptNumber } from '../services/receiptService';
import { getNextVoucherNumber } from '../services/expenseService';
import { getNextCustomerId } from '../services/customerService';
import {
  validatePhone10,
  normalizeGuardianRelation,
  validateAadhaar12,
  validateSmartCard12,
  validatePan10,
  validateVoterId
} from '../utils/phoneValidation';
import { parseGeoLocation } from '../utils/locationParser';
import { authenticate } from '../middleware/auth';
import {
  assertBranchActionPermission,
  enforceBranchScope,
  extractBranchIdString,
  getRequestTargetBranchId,
  requirePagePermission
} from '../middleware/roles';
import { getUserPagePermission, hasMinPermission } from '../utils/permissions';
import { Enquiry } from '../models/Enquiry';
import { AuditLog } from '../models/AuditLog';
import { LoanTier } from '../models/LoanTier';
import { Counter } from '../models/Counter';
import { tenantContext, withPrimary, withTenant } from '../config/tenantContext';
import { attachBranchRef, findTenantForId, mapAcrossUserBranches, resolveScopedBranchId } from '../utils/branchScope';
import { mergeLedgerReceipts } from '../utils/ledgerReceipts';
import {
  buildCustomerIdSearchRegex,
  buildLoanNumberSearchRegex,
  formatShortLoanNumber,
  parseGroupCodeSearchNumber,
  resolveAndValidateCustomerIdInput,
  resolveAndValidateLoanNumberInput
} from '../utils/loanNumberSearch';
import { getIstTodayNoonUtc } from '../utils/dateUtils';
import { archiveDeletedRecord, formatAuditFieldValue, recordDbAuditLog } from '../utils/auditLogger';
import {
  ACTIVE_PORTFOLIO_STATUSES,
  OVERDUE_STATUSES,
  isOverdueLoanStatus,
  syncTenantOverdueLoanStatuses
} from '../utils/loanStatus';

const router = Router();

async function buildUniqueLoanNumber(
  prefix: string,
  branchCode: string,
  groupCode: string | number,
  customerCode: string
): Promise<string> {
  const base = `${prefix}-${branchCode}-LN-${groupCode}-${customerCode}`;
  if (!(await Loan.exists({ loanNumber: base }))) {
    return base;
  }
  let suffix = 2;
  while (await Loan.exists({ loanNumber: `${base}-${suffix}` })) {
    suffix++;
  }
  return `${base}-${suffix}`;
}

router.use(authenticate);
router.use(enforceBranchScope);

router.param('id', (_req: Request, res: Response, next, idVal) => {
  if (!mongoose.Types.ObjectId.isValid(String(idVal))) {
    res.status(400).json({ success: false, message: 'Invalid loan ID format' });
    return;
  }
  next();
});

const OVERDUE_SYNC_COOLDOWN_MS = 5 * 60 * 1000;
const overdueSyncLastRun = new Map<string, number>();

async function syncOverdueLoansForBranch(branchId: any, _todayMidnight: Date): Promise<void> {
  await syncTenantOverdueLoanStatuses(branchId);
}

function scheduleOverdueSyncForBranch(branchId: any, todayMidnight: Date): Promise<void> | void {
  const tenantKey = branchId ? String(branchId) : 'PP';
  if (process.env.NODE_ENV === 'test') {
    return withTenant(tenantKey, () => syncOverdueLoansForBranch(branchId, todayMidnight));
  }
  const cacheKey = `${tenantKey}:${todayMidnight.toISOString().slice(0, 10)}`;
  const now = Date.now();
  const lastRun = overdueSyncLastRun.get(cacheKey) || 0;
  if (now - lastRun < OVERDUE_SYNC_COOLDOWN_MS) return;

  overdueSyncLastRun.set(cacheKey, now);
  void withTenant(tenantKey, () => syncOverdueLoansForBranch(branchId, todayMidnight)).catch(() => {
    overdueSyncLastRun.delete(cacheKey);
  });
}

const LOAN_DAY_ORDER: Record<string, number> = {
  MONDAY: 1, TUESDAY: 2, WEDNESDAY: 3, THURSDAY: 4, FRIDAY: 5, SATURDAY: 6, SUNDAY: 7, MONTHLY: 8
};

const getLoanMongoSortObj = (sortBy?: string): Record<string, 1 | -1> => {
  switch (sortBy) {
    case 'oldest':
      return { loanDate: 1, createdAt: 1 };
    case 'newest':
      return { loanDate: -1, createdAt: -1 };
    case 'loanNumber_asc':
      return { loanNumber: 1 };
    case 'loanNumber_desc':
      return { loanNumber: -1 };
    case 'name_asc':
      return { customerName: 1, createdAt: -1 };
    case 'name_desc':
      return { customerName: -1, createdAt: -1 };
    case 'route_asc':
      return { collectionDay: 1, groupName: 1 };
    case 'route_desc':
      return { collectionDay: -1, groupName: -1 };
    case 'staff_asc':
      return { assignedStaffName: 1, createdAt: -1 };
    case 'staff_desc':
      return { assignedStaffName: -1, createdAt: -1 };
    case 'amount_desc':
      return { principal: -1, createdAt: -1 };
    case 'amount_asc':
      return { principal: 1, createdAt: -1 };
    case 'total_desc':
      return { totalPayable: -1, createdAt: -1 };
    case 'total_asc':
      return { totalPayable: 1, createdAt: -1 };
    case 'balance_desc':
      return { outstandingTotal: -1, createdAt: -1 };
    case 'balance_asc':
      return { outstandingTotal: 1, createdAt: -1 };
    case 'paid_desc':
      return { totalPaid: -1, createdAt: -1 };
    case 'paid_asc':
      return { totalPaid: 1, createdAt: -1 };
    case 'closedDate_desc':
      return { closedDate: -1, createdAt: -1 };
    case 'closedDate_asc':
      return { closedDate: 1, createdAt: -1 };
    case 'status_asc':
      return { status: 1, createdAt: -1 };
    case 'status_desc':
      return { status: -1, createdAt: -1 };
    default:
      return { createdAt: -1 };
  }
};

const compareMergedLoans = (a: any, b: any, sortBy?: string, closedFirst = false): number => {
  if (closedFirst) {
    const isClosedA = a.status === 'CLOSED' || a.status === 'SETTLED';
    const isClosedB = b.status === 'CLOSED' || b.status === 'SETTLED';
    if (isClosedA !== isClosedB) return isClosedA ? -1 : 1;
  }
  switch (sortBy) {
    case 'oldest':
      return new Date(a.loanDate || a.createdAt || 0).getTime() - new Date(b.loanDate || b.createdAt || 0).getTime();
    case 'newest':
      return new Date(b.loanDate || b.createdAt || 0).getTime() - new Date(a.loanDate || a.createdAt || 0).getTime();
    case 'loanNumber_asc':
      return formatShortLoanNumber(String(a.loanNumber || '')).localeCompare(
        formatShortLoanNumber(String(b.loanNumber || '')),
        undefined,
        { numeric: true }
      );
    case 'loanNumber_desc':
      return formatShortLoanNumber(String(b.loanNumber || '')).localeCompare(
        formatShortLoanNumber(String(a.loanNumber || '')),
        undefined,
        { numeric: true }
      );
    case 'name_asc':
      return String(a.customerId?.name || a.customerName || '').localeCompare(String(b.customerId?.name || b.customerName || ''));
    case 'name_desc':
      return String(b.customerId?.name || a.customerName || '').localeCompare(String(a.customerId?.name || a.customerName || ''));
    case 'route_asc': {
      const dayA = LOAN_DAY_ORDER[String(a.groupId?.collectionDay || a.collectionDay || '').toUpperCase()] || 99;
      const dayB = LOAN_DAY_ORDER[String(b.groupId?.collectionDay || b.collectionDay || '').toUpperCase()] || 99;
      if (dayA !== dayB) return dayA - dayB;
      return String(a.groupId?.name || a.groupName || '').localeCompare(String(b.groupId?.name || b.groupName || ''));
    }
    case 'route_desc': {
      const dayA = LOAN_DAY_ORDER[String(a.groupId?.collectionDay || a.collectionDay || '').toUpperCase()] || 99;
      const dayB = LOAN_DAY_ORDER[String(b.groupId?.collectionDay || b.collectionDay || '').toUpperCase()] || 99;
      if (dayA !== dayB) return dayB - dayA;
      return String(b.groupId?.name || b.groupName || '').localeCompare(String(a.groupId?.name || a.groupName || ''));
    }
    case 'staff_asc': {
      const staffA = a.assignedStaffId?.name || a.assignedStaffName || a.collectorName || a.groupId?.staffName || '';
      const staffB = b.assignedStaffId?.name || b.assignedStaffName || b.collectorName || b.groupId?.staffName || '';
      return String(staffA).localeCompare(String(staffB));
    }
    case 'staff_desc': {
      const staffA = a.assignedStaffId?.name || a.assignedStaffName || a.collectorName || a.groupId?.staffName || '';
      const staffB = b.assignedStaffId?.name || b.assignedStaffName || b.collectorName || b.groupId?.staffName || '';
      return String(staffB).localeCompare(String(staffA));
    }
    case 'amount_desc':
      return (b.principal || 0) - (a.principal || 0);
    case 'amount_asc':
      return (a.principal || 0) - (b.principal || 0);
    case 'total_desc':
      return (b.totalPayable || 0) - (a.totalPayable || 0);
    case 'total_asc':
      return (a.totalPayable || 0) - (b.totalPayable || 0);
    case 'balance_desc':
      return (b.outstandingTotal || 0) - (a.outstandingTotal || 0);
    case 'balance_asc':
      return (a.outstandingTotal || 0) - (b.outstandingTotal || 0);
    case 'paid_desc':
      return (b.totalPaid || 0) - (a.totalPaid || 0);
    case 'paid_asc':
      return (a.totalPaid || 0) - (b.totalPaid || 0);
    case 'closedDate_desc':
      return new Date(b.lastPaymentDate || b.closedDate || 0).getTime() - new Date(a.lastPaymentDate || a.closedDate || 0).getTime();
    case 'closedDate_asc':
      return new Date(a.lastPaymentDate || a.closedDate || 0).getTime() - new Date(b.lastPaymentDate || b.closedDate || 0).getTime();
    case 'overdue_desc':
      return (b.overdueAmount || 0) - (a.overdueAmount || 0);
    case 'overdue_asc':
      return (a.overdueAmount || 0) - (b.overdueAmount || 0);
    case 'status_asc':
      return String(a.status || '').localeCompare(String(b.status || ''));
    case 'status_desc':
      return String(b.status || '').localeCompare(String(a.status || ''));
    default:
      return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
  }
};

const runLoanQuery = (
  q: any,
  sortObj: Record<string, 1 | -1>,
  skipVal: number,
  limitVal: number,
  compact: boolean
): Promise<any[]> => {
  const cursor: any = Loan.find(q);
  if (compact) cursor.select('-weekSplit');
  cursor
    .populate('customerId', 'name phone customerId area address location smartCardNumber aadharNumber voterIdNumber panNumber guardianRelation spouseName nomineeName nomineeRelationship')
    .populate('groupId', 'name collectionDay groupCode monthlyScheduleType monthlyDayOfMonth monthlyWeekOrdinal monthlyWeekday')
    .populate('branchId', 'name code')
    .populate('assignedStaffId', 'name username phone')
    .sort(sortObj);
  if (sortObj.loanNumber !== undefined) {
    cursor.collation({ locale: 'en_US', numericOrdering: true });
  }
  return cursor
    .skip(skipVal)
    .limit(limitVal)
    .lean();
};

const fetchBucketedLoans = async (
  bucketQueries: any[],
  sortObj: Record<string, 1 | -1>,
  skipVal: number,
  limitVal: number,
  compact: boolean
) => {
  const counts = await Promise.all(bucketQueries.map(bq => Loan.countDocuments(bq)));
  const results: any[] = [];
  let offset = skipVal;
  let remaining = limitVal;
  for (let i = 0; i < bucketQueries.length && remaining > 0; i++) {
    const cnt = counts[i];
    if (offset >= cnt) {
      offset -= cnt;
      continue;
    }
    const docs = await runLoanQuery(bucketQueries[i], sortObj, offset, remaining, compact);
    results.push(...docs);
    remaining -= docs.length;
    offset = 0;
  }
  return { total: counts.reduce((s, c) => s + c, 0), loans: results };
};

// List loans with filters
router.get('/', requirePagePermission('loans', 'VIEW'), async (req: Request, res: Response) => {
  try {
    const {
      branchId, status, groupId, customerId, cycle, assignedStaffId, staffId: queryStaffId,
      collectionDay, search, page = 1, limit = 200,
      excludeClosed, savingsPending, date, sortBy, closedFirst, includeCounts, compact
    } = req.query;
    const effectiveStaffId = (assignedStaffId && assignedStaffId !== 'ALL' ? String(assignedStaffId) : '') ||
      (queryStaffId && queryStaffId !== 'ALL' ? String(queryStaffId) : '');
    const targetBranchId = resolveScopedBranchId(req, branchId, 'loans');

    const p = Math.max(1, parseInt(String(page)) || 1);
    const l = limit === 'all' || limit === 'ALL' || limit === '0'
      ? 10000
      : Math.max(1, parseInt(String(limit)) || 200);
    const skip = (p - 1) * l;
    const isConsolidated = !targetBranchId;
    const isCompact = compact === 'true' || compact === '1';
    const wantCounts = includeCounts === 'true' || includeCounts === '1';
    const wantClosedFirst = closedFirst === 'true' || closedFirst === '1';
    const sortKey = sortBy ? String(sortBy) : undefined;
    const sortObj = getLoanMongoSortObj(sortKey);
    const todayMidnight = new Date(`${new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().split('T')[0]}T00:00:00.000Z`);

    const perBranch = await mapAcrossUserBranches(req, branchId, 'loans', async (branch) => {
      const baseQuery: any = {};
      if (branch._id) baseQuery.branchId = branch._id;

      const pushAnd = (clause: any) => {
        if (baseQuery.$and) {
          baseQuery.$and.push(clause);
        } else if (baseQuery.$or) {
          baseQuery.$and = [{ $or: baseQuery.$or }, clause];
          delete baseQuery.$or;
        } else if (clause.$or && Object.keys(clause).length === 1) {
          baseQuery.$or = clause.$or;
        } else {
          baseQuery.$and = [clause];
        }
      };

      if (req.user?.role === 'COLLECTION_STAFF') {
        const staffId = req.user?.id || req.user?._id;
        const csGroupFilter: any = { staffId };
        if (branch._id) csGroupFilter.branchId = branch._id;
        const csGroupIds = await Group.find(csGroupFilter).distinct('_id');
        baseQuery.$or = [
          { assignedStaffId: staffId },
          { 'verification.verifiedBy': staffId },
          ...(csGroupIds.length > 0 ? [{ groupId: { $in: csGroupIds } }] : [])
        ];
      }

      if (groupId) baseQuery.groupId = groupId;
      if (customerId) baseQuery.customerId = customerId;
      if (cycle) baseQuery.cycle = parseInt(String(cycle));
      if (effectiveStaffId) {
        const staffGroupFilter: any = { staffId: effectiveStaffId };
        if (branch._id) staffGroupFilter.branchId = branch._id;
        const staffGroupIds = await Group.find(staffGroupFilter).distinct('_id');
        pushAnd({
          $or: [
            { assignedStaffId: effectiveStaffId },
            ...(staffGroupIds.length > 0 ? [{ groupId: { $in: staffGroupIds } }] : [])
          ]
        });
      }

      if (collectionDay && collectionDay !== 'ALL') {
        const groupDayFilter: any = { collectionDay };
        if (branch._id) groupDayFilter.branchId = branch._id;
        const matchingDayGroupIds = await Group.find(groupDayFilter).distinct('_id');
        const dayOrClauses: any[] = [
          { collectionDay: collectionDay },
          { groupId: { $in: matchingDayGroupIds } }
        ];
        if (collectionDay === 'MONTHLY') {
          dayOrClauses.push({ repaymentFrequency: 'MONTHLY' });
        }
        pushAnd({ $or: dayOrClauses });
      }

      if (date && /^\d{4}-\d{2}-\d{2}$/.test(String(date))) {
        const dayStart = new Date(`${String(date)}T00:00:00.000+05:30`);
        const dayEnd = new Date(`${String(date)}T23:59:59.999+05:30`);
        pushAnd({
          $or: [
            { disbursedDate: { $gte: dayStart, $lte: dayEnd } },
            { disbursedDate: null, loanDate: { $gte: dayStart, $lte: dayEnd } },
            { disbursedDate: { $exists: false }, loanDate: { $gte: dayStart, $lte: dayEnd } },
            { disbursedDate: null, loanDate: null, createdAt: { $gte: dayStart, $lte: dayEnd } },
            { disbursedDate: { $exists: false }, loanDate: { $exists: false }, createdAt: { $gte: dayStart, $lte: dayEnd } }
          ]
        });
      }

      if (search && String(search).trim()) {
        const sTerm = String(search).trim();
        const sRegex = new RegExp(sTerm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
        const loanSearchRegex = buildLoanNumberSearchRegex(sTerm);
        const custIdSearchRegex = buildCustomerIdSearchRegex(sTerm);
        const parsedGrpNum = parseGroupCodeSearchNumber(sTerm);
        const grpNumeric = parsedGrpNum !== null ? parsedGrpNum : -1;
        const custFilter: any = {
          $or: [
            { name: sRegex },
            { phone: sRegex },
            { customerId: custIdSearchRegex },
            { nomineeName: sRegex },
            { nomineePhone: sRegex },
            { spouseName: sRegex },
            { area: sRegex }
          ]
        };
        const grpFilter: any = {
          $or: [
            { name: sRegex },
            { area: sRegex },
            ...(grpNumeric >= 0 ? [{ groupCode: grpNumeric }] : [])
          ]
        };
        if (branch._id) {
          custFilter.branchId = branch._id;
          grpFilter.branchId = branch._id;
        }
        const [matchingCustomerIds, matchingGroupIds] = await Promise.all([
          Customer.find(custFilter).distinct('_id'),
          Group.find(grpFilter).distinct('_id')
        ]);

        pushAnd({
          $or: [
            { loanNumber: loanSearchRegex },
            { customerName: sRegex },
            { customerPhone: sRegex },
            { groupName: sRegex },
            { groupNo: sRegex },
            { area: sRegex },
            { assignedStaffName: sRegex },
            { nomineeName: sRegex },
            { nomineePhone: sRegex },
            { spouseName: sRegex },
            { customerId: { $in: matchingCustomerIds } },
            { groupId: { $in: matchingGroupIds } }
          ]
        });
      }

      const query: any = {
        ...baseQuery,
        ...(baseQuery.$and ? { $and: [...baseQuery.$and] } : {})
      };

      const isSavingsPending = savingsPending === 'true' || savingsPending === '1';
      const isExcludeClosed = excludeClosed === 'true' || excludeClosed === '1';
      if (isSavingsPending) {
        query.status = { $in: ['CLOSED', 'SETTLED'] };
        query.savingsReturned = false;
        query.savingsAmount = { $gt: 0 };
      } else if (status && status !== 'ALL') {
        if (status === 'OVERDUE') {
          query.status = { $in: [...OVERDUE_STATUSES] };
        } else {
          query.status = status;
        }
      } else if (isExcludeClosed) {
        query.status = { $nin: ['CLOSED', 'SETTLED'] };
      }

      // Auto-mark ACTIVE loans with past-due installments as OVERDUE (throttled background sync in prod)
      const syncPromise = scheduleOverdueSyncForBranch(branch._id, todayMidnight);
      if (syncPromise) {
        await syncPromise;
      }

      const branchSkip = isConsolidated ? 0 : skip;
      const branchLimit = isConsolidated ? skip + l : l;
      const useClosedFirstBuckets = wantClosedFirst && (!status || status === 'ALL') && !isExcludeClosed && !isSavingsPending;

      const listPromise = useClosedFirstBuckets
        ? fetchBucketedLoans(
            [
              { ...query, status: { $in: ['CLOSED', 'SETTLED'] } },
              { ...query, status: { $nin: ['CLOSED', 'SETTLED'] } }
            ],
            sortObj,
            branchSkip,
            branchLimit,
            isCompact
          )
        : Promise.all([
            Loan.countDocuments(query),
            runLoanQuery(query, sortObj, branchSkip, branchLimit, isCompact)
          ]).then(([cnt, docs]) => ({ total: cnt, loans: docs }));

      const countsCacheKey = `${String(branch._id || branch.code || 'PL')}:${String(effectiveStaffId || '')}:${String(collectionDay || '')}:${String(date || '')}:${String(search || '').trim()}:${String(groupId || '')}:${String(customerId || '')}:${String(cycle || '')}`;
      const forceRefreshLoans = req.headers['x-force-refresh'] === '1';
      const useLoanCountsCache = process.env.NODE_ENV !== 'test';
      const cachedCounts = useLoanCountsCache && wantCounts && !forceRefreshLoans ? loanHeaderCountsCache.get(countsCacheKey) : undefined;
      const countsPromise: Promise<[number, number]> = !wantCounts
        ? Promise.resolve([0, 0])
        : (cachedCounts && cachedCounts.expiresAt > Date.now()
            ? Promise.resolve(cachedCounts.counts)
            : Promise.all([
                Loan.countDocuments({ ...baseQuery, status: { $in: ['CLOSED', 'SETTLED'] } }),
                Loan.countDocuments({
                  ...(branch._id ? { branchId: branch._id } : {}),
                  status: { $in: ['CLOSED', 'SETTLED'] },
                  savingsReturned: false,
                  savingsAmount: { $gt: 0 }
                })
              ]).then((resCounts) => {
                if (useLoanCountsCache) {
                  if (loanHeaderCountsCache.size >= 100) loanHeaderCountsCache.clear();
                  loanHeaderCountsCache.set(countsCacheKey, {
                    counts: resCounts,
                    expiresAt: Date.now() + LOAN_HEADER_COUNTS_CACHE_TTL_MS
                  });
                }
                return resCounts;
              }));

      const [{ total, loans }, [closedCount, savingsPendingCount]] = await Promise.all([listPromise, countsPromise]);

      if (status === 'OVERDUE' || status === 'LIVE_OD' || status === 'CLOSED_OD' || sortKey === 'overdue_asc' || sortKey === 'overdue_desc') {
        const loanIds = loans.filter(ln => isOverdueLoanStatus(ln.status)).map(ln => ln._id);
        const overdueInsts = loanIds.length > 0
          ? await Installment.find({
              loanId: { $in: loanIds },
              status: 'OVERDUE',
              balanceAmount: { $gt: 0 }
            }).select('loanId balanceAmount').lean()
          : [];

        const overdueMap: Record<string, { amount: number; weeks: number }> = {};
        for (const inst of overdueInsts) {
          const key = inst.loanId.toString();
          if (!overdueMap[key]) overdueMap[key] = { amount: 0, weeks: 0 };
          overdueMap[key].amount += inst.balanceAmount || 0;
          overdueMap[key].weeks += 1;
        }

        loans.forEach((ln: any) => {
          const key = ln._id.toString();
          ln.overdueAmount = overdueMap[key]?.amount ?? 0;
          ln.overdueWeeks = overdueMap[key]?.weeks ?? 0;
        });

        if (sortKey === 'overdue_asc' || sortKey === 'overdue_desc') {
          loans.sort((a: any, b: any) => compareMergedLoans(a, b, sortKey, useClosedFirstBuckets));
        }
      }

      const closedLoanIds = loans
        .filter((ln: any) => ln.status === 'CLOSED' || ln.status === 'SETTLED')
        .map((ln: any) => ln._id);
      if (closedLoanIds.length > 0) {
        const lastPayAgg = await Payment.aggregate([
          { $match: { loanId: { $in: closedLoanIds }, isReversed: { $ne: true } } },
          { $group: { _id: '$loanId', lastPaymentDate: { $max: '$paymentDate' } } }
        ]);
        const lastPayMap = new Map<string, any>(lastPayAgg.map((r: any) => [String(r._id), r.lastPaymentDate]));
        const missingClosedIds = closedLoanIds.filter((id: any) => !lastPayMap.get(String(id)));
        const instPaidAgg = missingClosedIds.length > 0
          ? await Installment.aggregate([
              { $match: { loanId: { $in: missingClosedIds }, paidDate: { $ne: null } } },
              { $group: { _id: '$loanId', lastPaidDate: { $max: '$paidDate' } } }
            ])
          : [];
        const instPaidMap = new Map<string, any>(instPaidAgg.map((r: any) => [String(r._id), r.lastPaidDate]));
        for (const ln of loans as any[]) {
          if (ln.status === 'CLOSED' || ln.status === 'SETTLED') {
            const k = String(ln._id);
            ln.lastPaymentDate = lastPayMap.get(k) || instPaidMap.get(k) || ln.closedDate || null;
          }
        }
        if (sortKey === 'closedDate_asc' || sortKey === 'closedDate_desc') {
          loans.sort((a: any, b: any) => compareMergedLoans(a, b, sortKey, useClosedFirstBuckets));
        }
      }

      return {
        total,
        closedCount,
        savingsPendingCount,
        loans: loans.map((ln: any) => attachBranchRef(ln, branch))
      };
    });

    const total = perBranch.reduce((s, r) => s + r.total, 0);
    const closedCount = perBranch.reduce((s, r) => s + r.closedCount, 0);
    const savingsPendingCount = perBranch.reduce((s, r) => s + r.savingsPendingCount, 0);
    let loans = perBranch.flatMap(r => r.loans);
    if (perBranch.length > 1) {
      loans.sort((a: any, b: any) => compareMergedLoans(a, b, sortKey, wantClosedFirst));
      loans = loans.slice(skip, skip + l);
    }

    res.json({
      success: true,
      loans,
      ...(wantCounts ? { counts: { closedCount, savingsPendingCount } } : {}),
      pagination: {
        page: p,
        limit: l,
        total,
        pages: Math.ceil(total / l)
      }
    });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

const requireLoansOrEnquiriesView = (req: Request, res: Response, next: () => void) => {
  if (!req.user) {
    res.status(401).json({ success: false, message: 'Unauthenticated' });
    return;
  }
  if (req.user.role === 'MAIN_ADMIN') {
    next();
    return;
  }
  const reqTarget = getRequestTargetBranchId(req);
  const targetBranchId = reqTarget || extractBranchIdString(req.user.branchId) || 'ALL';
  const loansPerm = getUserPagePermission(req.user, 'loans', targetBranchId);
  const enquiriesPerm = getUserPagePermission(req.user, 'enquiries', targetBranchId);
  if (hasMinPermission(loansPerm, 'VIEW') || hasMinPermission(enquiriesPerm, 'VIEW')) {
    next();
    return;
  }
  res.status(403).json({
    success: false,
    message: "Forbidden: Requires at least VIEW permission on 'loans' or 'enquiries'"
  });
};

// GET /api/loans/presets - Fetch standardized microfinance loan templates from MongoDB LoanTier collection
router.get('/presets', requireLoansOrEnquiriesView, async (req: Request, res: Response) => {
  try {
    const tiers = await LoanTier.find({ isActive: true }).sort({ sortOrder: 1, principal: 1 }).lean();
    res.json({
      success: true,
      presets: tiers,
      tiers
    });
  } catch (err: any) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Single loan details + schedule + payments
router.get('/:id', requirePagePermission('loans', 'VIEW'), async (req: Request, res: Response) => {
  try {
    const located = await findTenantForId<any>(() =>
      Loan.findById(req.params.id)
        .populate('customerId')
        .populate('groupId')
        .populate('assignedStaffId', 'name username phone')
        .populate('verification.verifiedBy', 'name username phone')
        .populate('approvedBy', 'name username')
        .lean()
    );

    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'Loan not found' });
      return;
    }

    const loan: any = located.doc;
    if (!assertBranchActionPermission(req, res, 'loans', 'VIEW', loan.branchId)) return;

    const gId = (loan.groupId as any)?._id || loan.groupId;
    const [branchDoc, { installments, rawPayments, groupMemberCount }] = await Promise.all([
      loan.branchId
        ? withPrimary(() => Branch.findById(loan.branchId).lean())
        : Promise.resolve(null),
      withTenant(located.tenant, async () => {
        const [insts, pays, activeCount] = await Promise.all([
          Installment.find({ loanId: loan._id }).sort({ installmentNumber: 1 }).lean(),
          Payment.find({ loanId: loan._id, isReversed: false })
            .populate('collectorId', 'name')
            .sort({ paymentDate: -1 })
            .lean(),
          gId
            ? Loan.countDocuments({
                groupId: gId,
                status: { $in: ['ACTIVE', 'LIVE_OD', 'CLOSED_OD', 'OVERDUE'] }
              })
            : Promise.resolve(0)
        ]);
        const memberCount =
          gId && activeCount === 0
            ? await Loan.countDocuments({ groupId: gId })
            : activeCount;

        return { installments: insts, rawPayments: pays, groupMemberCount: memberCount };
      })
    ]);

    const sumInstPaid = installments.reduce((acc, inst) => acc + (inst.paidAmount || 0), 0);
    const totalPaid = (loan.status === 'SETTLED' || loan.status === 'CLOSED')
      ? (loan.totalPaid ?? sumInstPaid ?? loan.totalPayable ?? 0)
      : sumInstPaid;
    const outstandingTotal = (loan.status === 'SETTLED' || loan.status === 'CLOSED')
      ? 0
      : Math.max(0, (loan.totalPayable || 0) - totalPaid);

    const payments = mergeLedgerReceipts(loan, installments, rawPayments);
    const loanObj = loan.toObject ? loan.toObject() : loan;

    res.json({
      success: true,
      loan: {
        ...loanObj,
        branchId: branchDoc || loanObj.branchId,
        groupMemberCount,
        totalPaid,
        outstandingTotal
      },
      installments,
      payments
    });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

// Calculate loan terms preview (dry run)
router.post('/calculate', requireLoansOrEnquiriesView, async (req: Request, res: Response) => {
  try {
    const {
      principal,
      productType,
      docCharges,
      savingsAmount,
      tenureWeeks,
      startDate,
      collectionDay,
      frequency,
      interestRate,
      monthlyScheduleType,
      monthlyDayOfMonth,
      monthlyWeekOrdinal,
      monthlyWeekday
    } = req.body;
    if (!principal) {
      res.status(400).json({ success: false, message: 'Principal amount is required' });
      return;
    }

    const result = await calculateLoanSchedule({
      principal: parseFloat(principal),
      productType,
      docCharges: docCharges !== undefined && docCharges !== '' ? parseFloat(docCharges) : undefined,
      savingsAmount: savingsAmount !== undefined && savingsAmount !== '' ? parseFloat(savingsAmount) : undefined,
      tenureWeeks: tenureWeeks ? parseInt(tenureWeeks) : undefined,
      startDate: startDate ? new Date(startDate) : new Date(),
      collectionDay,
      frequency,
      interestRate: interestRate !== undefined && interestRate !== '' ? parseFloat(interestRate) : undefined,
      monthlyScheduleType,
      monthlyDayOfMonth: monthlyDayOfMonth ? parseInt(monthlyDayOfMonth) : undefined,
      monthlyWeekOrdinal: monthlyWeekOrdinal ? parseInt(monthlyWeekOrdinal) : undefined,
      monthlyWeekday
    });

    res.json({ success: true, calculation: result });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

// Apply for a loan (Requires DELETE permission - creating comes under DELETE)
router.post('/apply', requirePagePermission('loans', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const { customerId, groupId, principal, productType, tenureWeeks, notes, assignedStaffId, cycle } = req.body;
    const principalNum = Number(principal);
    if (!customerId || !groupId || !Number.isFinite(principalNum) || principalNum <= 0) {
      res.status(400).json({ success: false, message: 'Customer, group, and positive principal are required' });
      return;
    }

    const locatedGroup = await findTenantForId<any>(() => Group.findById(groupId));
    if (!locatedGroup || !locatedGroup.doc) {
      res.status(404).json({ success: false, message: 'Group not found' });
      return;
    }
    const group: any = locatedGroup.doc;
    const branchId = group.branchId;
    if (!assertBranchActionPermission(req, res, 'loans', 'EDIT', branchId)) return;

    const loan = await withTenant(locatedGroup.tenant, async () => {
      const customer = await Customer.findById(customerId);
      if (!customer) return null;

      const priorGroupLoansCount = await Loan.countDocuments({ groupId: group._id });
      if (priorGroupLoansCount === 0 || (!group.headCustomerId && (!group.headName || !group.headName.trim()))) {
        await Group.findByIdAndUpdate(group._id, {
          headCustomerId: customer._id,
          headName: customer.name,
          headPhone: customer.phone || ''
        });
      }

      const repaymentFrequency = group.collectionDay === 'MONTHLY' ? 'MONTHLY' : 'WEEKLY';
      const calc = await calculateLoanSchedule({
        principal: parseFloat(principal),
        productType,
        tenureWeeks: tenureWeeks ? parseInt(tenureWeeks) : undefined,
        startDate: getIstTodayNoonUtc(),
        collectionDay: group.collectionDay,
        frequency: repaymentFrequency,
        monthlyScheduleType: group.monthlyScheduleType,
        monthlyDayOfMonth: group.monthlyDayOfMonth,
        monthlyWeekOrdinal: group.monthlyWeekOrdinal,
        monthlyWeekday: group.monthlyWeekday
      });

      const branch = await withPrimary(() => Branch.findById(group.branchId).lean());
      const bCode = (branch?.code || 'PP').trim().toUpperCase();
      const priorCustomerLoansCount = await Loan.countDocuments({ customerId: customer._id });
      const parsedCycle = cycle !== undefined ? Math.floor(Number(cycle)) : 0;
      const effectiveCycle = parsedCycle >= 1 ? parsedCycle : Math.max(group.cycle || 1, priorCustomerLoansCount + 1);
      const loanNumber = await buildUniqueLoanNumber('VIGO', bCode, group.groupCode, customer.customerId);

      let staffName = '';
      let initialStatus: any = 'SUBMITTED';
      let assignedDate: Date | null = null;

      if (assignedStaffId) {
        const staffUser = await withPrimary(() => User.findById(assignedStaffId).lean());
        if (staffUser) {
          staffName = staffUser.name;
          initialStatus = 'PENDING_VERIFICATION';
          assignedDate = new Date();
        }
      }

      return Loan.create({
        loanNumber,
        customerId: customer._id,
        groupId: group._id,
        branchId,
        cycle: effectiveCycle,
        productType: calc.productType,
        principal: calc.principal,
        interestRate: calc.interestRate,
        interestAmount: calc.interestAmount,
        docCharges: calc.docCharges,
        savingsAmount: calc.savingsAmount,
        totalPayable: calc.totalPayable,
        tenureWeeks: calc.tenureWeeks,
        repaymentFrequency,
        monthlyScheduleType: repaymentFrequency === 'MONTHLY' ? group.monthlyScheduleType : undefined,
        monthlyDayOfMonth: repaymentFrequency === 'MONTHLY' ? group.monthlyDayOfMonth : undefined,
        monthlyWeekOrdinal: repaymentFrequency === 'MONTHLY' ? group.monthlyWeekOrdinal : undefined,
        monthlyWeekday: repaymentFrequency === 'MONTHLY' ? group.monthlyWeekday : undefined,
        status: initialStatus,
        assignedStaffId: assignedStaffId || null,
        assignedStaffName: staffName,
        assignedAt: assignedDate,
        verification: {
          smartCardNumber: '',
          aadharNumber: '',
          voterIdNumber: '',
          panNumber: '',
          remarks: '',
          verifiedBy: null,
          verifiedByName: '',
          verifiedAt: null,
          status: 'PENDING'
        },
        outstandingPrincipal: calc.principal,
        outstandingInterest: calc.interestAmount,
        outstandingTotal: calc.totalPayable,
        totalPaid: 0,
        notes: notes || ''
      });
    });

    if (!loan) {
      res.status(404).json({ success: false, message: 'Customer not found' });
      return;
    }

    await invalidateDashboardCache(loan.branchId, undefined, { slices: ['portfolio'] });
    res.status(201).json({ success: true, loan });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

// Assign or Reassign / Transfer Staff (Requires EDIT permission)
router.put('/:id/assign-staff', requirePagePermission('loans', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const { staffId, transferType = 'PERMANENT', remarks = '' } = req.body;
    const located = await findTenantForId<any>(() => Loan.findById(req.params.id));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'Loan not found' });
      return;
    }
    const loan: any = located.doc;
    if (!assertBranchActionPermission(req, res, 'loans', 'EDIT', loan.branchId)) return;

    const isTemporary = transferType === 'TEMPORARY';
    let targetStaffId: any = req.user?.id || req.user?._id;
    let targetStaffName = req.user?.name || req.user?.username || 'Branch Manager';

    if (staffId && staffId !== 'MANAGER') {
      const staffUser = await withPrimary(() => User.findById(staffId).lean());
      if (!staffUser) {
        res.status(404).json({ success: false, message: 'Collection staff member not found' });
        return;
      }
      targetStaffId = staffUser._id;
      targetStaffName = staffUser.name;
    }

    const updatedLoan = await withTenant(located.tenant, async () => {
      const updated = await Loan.findByIdAndUpdate(
        loan._id,
        {
          $set: {
            transferType: isTemporary ? 'TEMPORARY' : 'PERMANENT',
            isTemporaryTransfer: isTemporary,
            transferRemarks: remarks,
            assignedStaffId: targetStaffId,
            assignedStaffName: targetStaffName,
            assignedAt: new Date()
          }
        },
        { new: true }
      );
      if (!isTemporary && loan.groupId) {
        await Group.findByIdAndUpdate(loan.groupId, {
          staffId: targetStaffId,
          staffName: targetStaffName
        });
      }
      return updated;
    });

    await invalidateDashboardCache(loan.branchId, undefined, { slices: ['portfolio', 'todayRoute'] });
    res.json({
      success: true,
      loan: updatedLoan,
      message: `Loan successfully transferred to ${targetStaffName} (${isTemporary ? 'One-Time Temporary' : 'Until Changed'})`
    });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

// Bulk Loan Transfer (Requires EDIT permission)
router.post('/transfer-bulk', requirePagePermission('loans', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const { loanIds, staffId, transferType = 'PERMANENT', remarks = '' } = req.body;

    if (!Array.isArray(loanIds) || loanIds.length === 0) {
      res.status(400).json({ success: false, message: 'At least one loan must be selected for transfer' });
      return;
    }

    let targetStaffId: any = null;
    let targetStaffName = 'Branch Manager';

    if (staffId && staffId !== 'MANAGER') {
      const staffUser = await withPrimary(() => User.findById(staffId).lean());
      if (!staffUser) {
        res.status(404).json({ success: false, message: 'Collection staff member not found' });
        return;
      }
      targetStaffId = staffUser._id;
      targetStaffName = staffUser.name;
    } else {
      targetStaffId = req.user?.id || req.user?._id;
      targetStaffName = req.user?.name || req.user?.username || 'Branch Manager';
    }

    const isTemporary = transferType === 'TEMPORARY';
    const targetBranch = getRequestTargetBranchId(req);
    const bulkBranch = (targetBranch && targetBranch !== 'ALL' ? targetBranch : '') || req.user?.branchId;
    if (bulkBranch && !assertBranchActionPermission(req, res, 'loans', 'EDIT', bulkBranch)) return;

    const bulkFilter: any = { _id: { $in: loanIds } };
    if (bulkBranch) {
      bulkFilter.branchId = bulkBranch;
    }

    let totalModified = 0;
    const executeBulk = async () => {
      const result = await Loan.updateMany(
        bulkFilter,
        {
          $set: {
            assignedStaffId: targetStaffId,
            assignedStaffName: targetStaffName,
            assignedAt: new Date(),
            transferType: isTemporary ? 'TEMPORARY' : 'PERMANENT',
            isTemporaryTransfer: isTemporary,
            transferRemarks: remarks
          }
        }
      );
      totalModified += result.modifiedCount || 0;

      if (!isTemporary && targetStaffId) {
        const loans = await Loan.find(bulkFilter).select('groupId').lean();
        const groupIds = [...new Set(loans.map((l: any) => l.groupId).filter(Boolean))];
        if (groupIds.length > 0) {
          await Group.updateMany(
            { _id: { $in: groupIds } },
            { $set: { staffId: targetStaffId, staffName: targetStaffName } }
          );
        }
      }
    };

    if (bulkBranch) {
      await withTenant(bulkBranch, executeBulk);
    } else {
      // Consolidated ALL mode: run across user's permitted branches only
      const { getCachedActiveBranches } = await import('../utils/branchScope');
      const { getUserPagePermission, hasMinPermission } = await import('../utils/permissions');
      const allBranches = await getCachedActiveBranches();
      const allowedBranches = allBranches.filter((b: any) => hasMinPermission(getUserPagePermission(req.user, 'loans', String(b._id)), 'EDIT'));
      for (const b of allowedBranches) {
        bulkFilter.branchId = b._id;
        await withTenant(String(b._id), executeBulk);
      }
    }

    await invalidateDashboardCache(bulkBranch || undefined, undefined, { slices: ['portfolio', 'todayRoute'] });
    res.json({
      success: true,
      modifiedCount: totalModified,
      message: `${totalModified} loan(s) successfully transferred to ${targetStaffName} (${isTemporary ? 'One-Time Temporary' : 'Until Changed'})`
    });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

// Update Loan Record (Requires EDIT permission)
router.put('/:id', requirePagePermission('loans', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const located = await findTenantForId<any>(() => Loan.findById(req.params.id));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'Loan not found' });
      return;
    }

    const loan: any = located.doc;
    if (!assertBranchActionPermission(req, res, 'loans', 'EDIT', loan.branchId)) return;

    const {
      loanNumber,
      productType,
      status,
      collectionDay,
      assignedStaffId,
      assignedStaffName,
      customerName,
      customerPhone,
      guardianRelation,
      spouseName,
      nomineeName,
      nomineePhone,
      notes,
      repaymentFrequency,
      loanCategory,
      cycle
    } = req.body;

    if (customerName !== undefined && !String(customerName || '').trim()) {
      res.status(400).json({ success: false, message: 'Customer name cannot be empty' });
      return;
    }
    if (cycle !== undefined && (!Number.isFinite(Number(cycle)) || Number(cycle) < 1)) {
      res.status(400).json({ success: false, message: 'Loan cycle must be at least 1' });
      return;
    }

    if (customerPhone !== undefined) {
      const custPhCheck = validatePhone10(customerPhone, {
        fieldLabel: 'Customer Phone No',
        existingValue: loan.customerPhone
      });
      if (!custPhCheck.ok) {
        res.status(400).json({ success: false, message: custPhCheck.message });
        return;
      }
    }
    if (nomineePhone !== undefined) {
      const nomPhCheck = validatePhone10(nomineePhone, {
        fieldLabel: 'Nominee Phone No',
        existingValue: loan.nomineePhone
      });
      if (!nomPhCheck.ok) {
        res.status(400).json({ success: false, message: nomPhCheck.message });
        return;
      }
    }

    const updatedLoan = await withTenant(located.tenant, async () => {
      const oldCustomerId = loan.customerId;
      let targetCustomer: any = null;

      let resolvedCanonicalLoanNumber: string | undefined;
      let detectedCustId: string | null = null;
      if (loanNumber !== undefined) {
        const lnRes = resolveAndValidateLoanNumberInput(loanNumber, loan.loanNumber, 'VIGO-PP-');
        if (!lnRes.ok) {
          const err: any = new Error(lnRes.errorMessage);
          err.statusCode = lnRes.errorStatus;
          throw err;
        }
        resolvedCanonicalLoanNumber = lnRes.canonicalLoanNumber;
        if (resolvedCanonicalLoanNumber !== loan.loanNumber) {
          const dupLoan = await Loan.exists({
            loanNumber: resolvedCanonicalLoanNumber,
            _id: { $ne: loan._id }
          });
          if (dupLoan) {
            const err: any = new Error(
              `Loan Account ${formatShortLoanNumber(resolvedCanonicalLoanNumber)} already exists in this branch.`
            );
            err.statusCode = 400;
            throw err;
          }
        }
        detectedCustId = lnRes.detectedCustId;
      }

      const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (req.body.customerId) {
        const cid = String(req.body.customerId).trim().toUpperCase();
        if (mongoose.Types.ObjectId.isValid(cid)) {
          targetCustomer = await Customer.findOne({ _id: cid, branchId: loan.branchId });
        }
        if (!targetCustomer) {
          targetCustomer = await Customer.findOne({
            branchId: loan.branchId,
            $or: [{ customerId: cid }, { customerId: { $regex: escapeRegex(cid) + '$', $options: 'i' } }]
          });
        }
      } else if (detectedCustId) {
        targetCustomer = await Customer.findOne({
          branchId: loan.branchId,
          $or: [
            { customerId: detectedCustId },
            { customerId: { $regex: escapeRegex(detectedCustId.replace(/^.*?(CUST-\d+)$/i, '$1')) + '$', $options: 'i' } }
          ]
        });
      }

      const isCustomerRemapped = targetCustomer && String(targetCustomer._id) !== String(oldCustomerId);
      const prevCustName = loan.customerName;
      const oldLoanNumber = loan.loanNumber;

      if (resolvedCanonicalLoanNumber) loan.loanNumber = resolvedCanonicalLoanNumber;
      if (isCustomerRemapped) {
        loan.customerId = targetCustomer._id;
        if (!customerName || customerName === prevCustName) {
          loan.customerName = targetCustomer.name;
        }
        if (!customerPhone || customerPhone === loan.customerPhone) {
          loan.customerPhone = targetCustomer.phone;
        }
      }
      if (status) loan.status = status;
      if (collectionDay) loan.collectionDay = collectionDay;

      // Sync staff assignment consistently
      if (assignedStaffId !== undefined) {
        if (!assignedStaffId || assignedStaffId === 'MANAGER') {
          loan.assignedStaffId = null;
          if (assignedStaffName !== undefined) loan.assignedStaffName = assignedStaffName;
        } else {
          loan.assignedStaffId = assignedStaffId;
          if (assignedStaffName !== undefined) {
            loan.assignedStaffName = assignedStaffName;
          } else {
            const st = await withPrimary(() => User.findById(assignedStaffId).select('name').lean());
            if (st) loan.assignedStaffName = st.name;
          }
        }
      } else if (assignedStaffName !== undefined) {
        loan.assignedStaffName = assignedStaffName;
        const trimmedName = String(assignedStaffName || '').trim();
        if (trimmedName) {
          const st = await withPrimary(() => User.findOne({ name: trimmedName }).select('_id name').lean());
          if (st) loan.assignedStaffId = st._id;
        } else {
          loan.assignedStaffId = null;
        }
      }

      if (!isCustomerRemapped) {
        if (customerName !== undefined) loan.customerName = customerName;
        if (customerPhone !== undefined) loan.customerPhone = String(customerPhone ?? '').trim();
      }
      if (guardianRelation !== undefined) loan.guardianRelation = normalizeGuardianRelation(guardianRelation);
      if (spouseName !== undefined) loan.spouseName = spouseName;
      if (nomineeName !== undefined) loan.nomineeName = nomineeName;
      if (nomineePhone !== undefined) loan.nomineePhone = String(nomineePhone ?? '').trim();
      if (notes !== undefined) loan.notes = notes;
      if (repaymentFrequency !== undefined) loan.repaymentFrequency = repaymentFrequency;
      if (loanCategory !== undefined) loan.loanCategory = loanCategory;
      if (cycle !== undefined && Number(cycle) >= 1) loan.cycle = Math.floor(Number(cycle));
      if (req.body.monthlyScheduleType !== undefined) loan.monthlyScheduleType = req.body.monthlyScheduleType;
      if (req.body.monthlyDayOfMonth !== undefined) loan.monthlyDayOfMonth = req.body.monthlyDayOfMonth;
      if (req.body.monthlyWeekOrdinal !== undefined) loan.monthlyWeekOrdinal = req.body.monthlyWeekOrdinal;
      if (req.body.monthlyWeekday !== undefined) loan.monthlyWeekday = req.body.monthlyWeekday;

      await applyLoanTierAndBalanceGuard(loan, { productType }, Installment);

      // Keep closedDate and outstanding balances consistent when transitioning to terminal statuses
      if (status === 'CLOSED' || status === 'SETTLED') {
        loan.closedDate = loan.closedDate || new Date();
        loan.outstandingPrincipal = 0;
        loan.outstandingInterest = 0;
        loan.outstandingTotal = 0;
      } else if (status === 'BAD_DEBT') {
        loan.closedDate = loan.closedDate || new Date();
      } else if (status === 'ACTIVE' && loan.outstandingTotal > 0) {
        loan.closedDate = null;
      }

      await loan.save();

      if (resolvedCanonicalLoanNumber && resolvedCanonicalLoanNumber !== oldLoanNumber) {
        const { CollectionDeletionRequest } = await import('../models/CollectionDeletionRequest');
        await CollectionDeletionRequest.updateMany(
          { loanId: loan._id },
          { $set: { loanNumber: resolvedCanonicalLoanNumber } }
        ).catch(() => {});
      }

      if (isCustomerRemapped && targetCustomer) {
        await Promise.all([
          Installment.updateMany({ loanId: loan._id }, { $set: { customerId: targetCustomer._id } }),
          Payment.updateMany({ loanId: loan._id }, { $set: { customerId: targetCustomer._id } }),
          FollowUp.updateMany({ loanId: loan._id }, { $set: { customerId: targetCustomer._id } })
        ]);

        if (loan.status === 'ACTIVE' || isOverdueLoanStatus(loan.status)) {
          targetCustomer.activeGroupId = loan.groupId;
          targetCustomer.status = 'ACTIVE';
        }
        if (loan.area && !targetCustomer.area) {
          targetCustomer.area = loan.area;
        }
        await targetCustomer.save();

        if (loan.groupId) {
          const grp = await Group.findById(loan.groupId);
          if (grp && (String(grp.headCustomerId) === String(oldCustomerId) || grp.headName === prevCustName)) {
            grp.headCustomerId = targetCustomer._id;
            grp.headName = targetCustomer.name;
            if (targetCustomer.phone) grp.headPhone = targetCustomer.phone;
            await grp.save();
          }
        }

        if (oldCustomerId) {
          const otherActiveLoans = await Loan.find({
            customerId: oldCustomerId,
            status: { $in: [...ACTIVE_PORTFOLIO_STATUSES] },
            _id: { $ne: loan._id }
          }).lean();
          await Customer.findByIdAndUpdate(oldCustomerId, {
            activeGroupId: otherActiveLoans.length > 0 ? otherActiveLoans[0].groupId : null
          });
        }
      } else if (loan.customerId) {
        const custUpdates: any = {};
        if (customerName !== undefined && customerName !== '') custUpdates.name = customerName;
        if (customerPhone !== undefined && customerPhone !== '') custUpdates.phone = customerPhone;
        if (guardianRelation !== undefined) custUpdates.guardianRelation = normalizeGuardianRelation(guardianRelation);
        if (spouseName !== undefined) custUpdates.spouseName = spouseName;
        if (nomineeName !== undefined) custUpdates.nomineeName = nomineeName;
        if (nomineePhone !== undefined) custUpdates.nomineePhone = nomineePhone;
        if (Object.keys(custUpdates).length > 0) {
          await Customer.findByIdAndUpdate(loan.customerId, custUpdates);
        }
      }

      if (loan.groupId) {
        const activeMembers = await Loan.distinct('customerId', {
          groupId: loan.groupId,
          status: { $in: [...ACTIVE_PORTFOLIO_STATUSES] }
        });
        await Group.findByIdAndUpdate(loan.groupId, { totalMembers: activeMembers.length });
      }

      return loan;
    });

    await invalidateLedgerCache(loan.branchId, loan.disbursedDate || loan.createdAt, ['portfolio', 'todayRoute', 'cashbook', 'overdue', 'interest']);
    res.json({ success: true, loan: updatedLoan, message: 'Loan account updated successfully' });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

// Delete Loan Record (Requires DELETE permission)
router.delete('/:id', requirePagePermission('loans', 'DELETE'), async (req: Request, res: Response) => {
  try {
    const located = await findTenantForId<any>(() => Loan.findById(req.params.id));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'Loan not found' });
      return;
    }
    const loan: any = located.doc;
    if (!assertBranchActionPermission(req, res, 'loans', 'DELETE', loan.branchId)) return;

    await withTenant(located.tenant, async () => {
      const { CashTransaction } = await import('../models/CashTransaction');
      const { Expense } = await import('../models/Expense');
      const linkedPayments = await Payment.find({ loanId: loan._id }).select('_id receiptNumber paymentDate amount paymentMethod currentAccountId referenceNo').lean();
      const paymentIds = linkedPayments.map((p: any) => p._id);
      const receiptNumbers = linkedPayments.map((p: any) => p.receiptNumber).filter(Boolean);
      const linkedDiscountExpenses = receiptNumbers.length > 0
        ? await Expense.find({
            branchId: loan.branchId,
            billRef: { $in: receiptNumbers },
            category: { $in: ['INTEREST_DISCOUNT', 'INTEREST DISCOUNT'] }
          }).lean()
        : [];
      const discountExpenseIds = linkedDiscountExpenses.map((e: any) => e._id);
      const relatedEntityIds = [loan._id, ...paymentIds, ...discountExpenseIds];

      const linkedCashTxs = await CashTransaction.find({ relatedEntityId: { $in: relatedEntityIds } }).lean();
      let cashDelta = 0;
      let bankDelta = 0;
      let savRefundBankAmt = 0;
      let discExpBankAmt = 0;
      let minAffectedDate: Date | null = loan.disbursedDate || loan.createdAt || null;

      for (const tx of linkedCashTxs) {
        const amt = Number(tx.amount || 0);
        const rev = tx.type === 'CREDIT' ? -amt : amt;
        if (tx.accountType === 'BANK') bankDelta += rev;
        else cashDelta += rev;
        if (
          tx.relatedEntityType === 'SETTLEMENT' &&
          tx.type === 'DEBIT' &&
          tx.accountType === 'BANK' &&
          /^SAVINGS RETURN REFUND/i.test(String(tx.category || ''))
        ) {
          savRefundBankAmt += amt;
        }
        if (
          tx.relatedEntityType === 'EXPENSE' &&
          tx.type === 'DEBIT' &&
          tx.accountType === 'BANK' &&
          discountExpenseIds.some((id: any) => String(id) === String(tx.relatedEntityId))
        ) {
          discExpBankAmt += amt;
        }
        if (tx.transactionDate && (!minAffectedDate || new Date(tx.transactionDate) < new Date(minAffectedDate))) {
          minAffectedDate = tx.transactionDate;
        }
      }

      if (cashDelta !== 0 || bankDelta !== 0) {
        await withPrimary(() =>
          Branch.findByIdAndUpdate(loan.branchId, { $inc: { cashBalance: cashDelta, bankBalance: bankDelta } })
        );
      }
      for (const lp of linkedPayments as any[]) {
        if (lp.paymentMethod === 'BANK_TRANSFER' && Number(lp.amount) > 0) {
          await adjustBranchCurrentAccountBalance(loan.branchId, {
            currentAccountId: lp.currentAccountId,
            referenceNo: lp.referenceNo,
            delta: -Number(lp.amount),
            fallbackSingleCa: true
          });
        }
      }
      if (discExpBankAmt > 0) {
        const settlePay = (linkedPayments as any[]).find((lp: any) => lp.paymentMethod === 'BANK_TRANSFER' && lp.currentAccountId);
        if (settlePay) {
          await adjustBranchCurrentAccountBalance(loan.branchId, {
            currentAccountId: settlePay.currentAccountId,
            referenceNo: settlePay.referenceNo,
            delta: discExpBankAmt,
            fallbackSingleCa: true
          });
        }
      }
      if (savRefundBankAmt > 0 && String(loan.savingsReturnMethod || '').toUpperCase() === 'BANK_TRANSFER') {
        const fallbackCaId =
          loan.savingsReturnCurrentAccountId ||
          (linkedPayments as any[]).find((lp: any) => lp.paymentMethod === 'BANK_TRANSFER' && lp.currentAccountId)?.currentAccountId;
        await adjustBranchCurrentAccountBalance(loan.branchId, {
          currentAccountId: fallbackCaId,
          delta: savRefundBankAmt,
          fallbackSingleCa: true
        });
      }

      await Promise.all([
        Installment.deleteMany({ loanId: loan._id }),
        Payment.deleteMany({ loanId: loan._id }),
        FollowUp.deleteMany({ loanId: loan._id }),
        ...(discountExpenseIds.length > 0 ? [Expense.deleteMany({ _id: { $in: discountExpenseIds } })] : []),
        CashTransaction.deleteMany({ relatedEntityId: { $in: relatedEntityIds } })
      ]);

      await Loan.findByIdAndDelete(loan._id);

      if (loan.groupId) {
        const activeGroupLoans = await Loan.find({
          groupId: loan.groupId,
          status: { $in: [...ACTIVE_PORTFOLIO_STATUSES, 'BAD_DEBT'] }
        })
          .select('status')
          .lean();
        await Group.findByIdAndUpdate(loan.groupId, {
          totalMembers: activeGroupLoans.length,
          status: activeGroupLoans.length > 0 ? 'LIVE' : 'CLOSED'
        });
      }

      if (loan.customerId) {
        const otherActive = await Loan.findOne({
          customerId: loan.customerId,
          status: { $in: [...ACTIVE_PORTFOLIO_STATUSES] }
        }).select('groupId').lean();
        await Customer.findByIdAndUpdate(loan.customerId, {
          activeGroupId: otherActive ? otherActive.groupId : null,
          status: otherActive ? 'ACTIVE' : 'INACTIVE'
        });
      }

      await invalidateLedgerCache(loan.branchId, minAffectedDate, ['portfolio', 'todayRoute', 'cashbook', 'overdue', 'interest']);
    });

    await archiveDeletedRecord({
      tenant: located.tenant,
      branchId: loan.branchId,
      sourcePage: 'Loans',
      entityType: 'LOAN',
      originalId: loan._id,
      recordLabel: `${formatShortLoanNumber(loan.loanNumber)} — ${loan.customerName || ''}`.trim(),
      req,
      amount: Number(loan.principal || 0),
      summaryLines: [
        `Loan #: ${formatShortLoanNumber(loan.loanNumber)}`,
        `Principal: ${formatAuditFieldValue(loan.principal, 'currency')} • Paid: ${formatAuditFieldValue(loan.totalPaid, 'currency')}`,
        `Customer: ${loan.customerName || ''}${loan.customerPhone ? ` (${loan.customerPhone})` : ''}`
      ],
      snapshot: loan
    });

    res.json({ success: true, message: `Loan account ${formatShortLoanNumber(loan.loanNumber)} deleted successfully` });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

// Submit Field Verification (Requires EDIT permission)
router.post('/:id/verify', requirePagePermission('loans', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const { smartCardNumber, aadharNumber, voterIdNumber, panNumber, remarks } = req.body;
    if (!smartCardNumber || !aadharNumber || !voterIdNumber || !panNumber) {
      res.status(400).json({ 
        success: false, 
        message: 'All 4 verification numbers are mandatory: Smart Card No, Aadhaar No, Voter ID No, and PAN No.' 
      });
      return;
    }
    const scCheck = validateSmartCard12(smartCardNumber, { required: true });
    if (!scCheck.ok) {
      res.status(400).json({ success: false, message: scCheck.message });
      return;
    }
    const aadharCheck = validateAadhaar12(aadharNumber, { required: true });
    if (!aadharCheck.ok) {
      res.status(400).json({ success: false, message: aadharCheck.message });
      return;
    }
    const voterCheck = validateVoterId(voterIdNumber, { required: true });
    if (!voterCheck.ok) {
      res.status(400).json({ success: false, message: voterCheck.message });
      return;
    }
    const panCheck = validatePan10(panNumber, { required: true });
    if (!panCheck.ok) {
      res.status(400).json({ success: false, message: panCheck.message });
      return;
    }

    const located = await findTenantForId<any>(() => Loan.findById(req.params.id));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'Loan not found' });
      return;
    }
    const loan: any = located.doc;
    if (!assertBranchActionPermission(req, res, 'loans', 'EDIT', loan.branchId)) return;

    const verifiable = ['SUBMITTED', 'PENDING_VERIFICATION', 'DRAFT', 'VERIFIED'];
    if (!verifiable.includes(loan.status)) {
      res.status(400).json({ success: false, message: `Cannot verify loan in ${loan.status} status` });
      return;
    }

    // Collection staff can only verify loans assigned to them
    const currentUserId = req.user?.id || req.user?._id;
    if (req.user?.role === 'COLLECTION_STAFF') {
      if (loan.assignedStaffId && String(loan.assignedStaffId) !== String(currentUserId)) {
        res.status(403).json({ 
          success: false, 
          message: 'Forbidden: You are not the assigned verification staff for this loan application' 
        });
        return;
      }
    }

    const updatedLoan = await withTenant(located.tenant, async () => {
      loan.verification = {
        smartCardNumber: scCheck.value,
        aadharNumber: aadharCheck.value,
        voterIdNumber: String(voterIdNumber).trim().toUpperCase(),
        panNumber: panCheck.value,
        remarks: remarks || '',
        verifiedBy: currentUserId as any,
        verifiedByName: req.user?.name || '',
        verifiedAt: new Date(),
        status: 'SUBMITTED'
      };

      loan.status = 'VERIFIED';
      await loan.save();

      await Customer.findByIdAndUpdate(loan.customerId, {
        smartCardNumber: scCheck.value,
        aadharNumber: aadharCheck.value,
        voterIdNumber: String(voterIdNumber).trim().toUpperCase(),
        panNumber: panCheck.value
      });
      return loan;
    });

    await invalidateDashboardCache(loan.branchId, undefined, { slices: ['portfolio'] });
    res.json({ 
      success: true, 
      loan: updatedLoan, 
      message: 'Field verification submitted successfully. Ready for Manager approval.' 
    });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

// Approve Loan (Requires EDIT permission)
router.post('/:id/approve', requirePagePermission('loans', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const { remarks } = req.body;
    const located = await findTenantForId<any>(() => Loan.findById(req.params.id));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'Loan not found' });
      return;
    }
    const loan: any = located.doc;
    if (!assertBranchActionPermission(req, res, 'loans', 'EDIT', loan.branchId)) return;

    if (loan.status !== 'VERIFIED') {
      const msg =
        loan.status === 'SUBMITTED' || loan.status === 'PENDING_VERIFICATION' || loan.status === 'DRAFT'
          ? 'Please complete Field KYC Verification before approving this loan application'
          : `Cannot approve loan in ${loan.status} status`;
      res.status(400).json({ success: false, message: msg });
      return;
    }

    const updatedLoan = await withTenant(located.tenant, async () => {
      loan.status = 'APPROVED';
      loan.approvedBy = req.user?.id as any;
      loan.approvedAt = new Date();
      loan.approvalRemarks = remarks || `Approved by ${req.user?.name} (${req.user?.role.replace('_', ' ')})`;
      if (loan.verification) {
        loan.verification.status = 'APPROVED';
      }
      await loan.save();
      return loan;
    });
    await invalidateDashboardCache(loan.branchId, undefined, { slices: ['portfolio'] });

    res.json({ success: true, loan: updatedLoan, message: 'Loan successfully approved' });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

// Reject Loan (Requires EDIT permission)
router.post('/:id/reject', requirePagePermission('loans', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const { remarks } = req.body;
    const located = await findTenantForId<any>(() => Loan.findById(req.params.id));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'Loan not found' });
      return;
    }
    const loan: any = located.doc;
    if (!assertBranchActionPermission(req, res, 'loans', 'EDIT', loan.branchId)) return;

    const rejectable = ['DRAFT', 'SUBMITTED', 'PENDING_VERIFICATION', 'VERIFIED', 'APPROVED'];
    if (!rejectable.includes(loan.status)) {
      res.status(400).json({ success: false, message: `Cannot reject loan in ${loan.status} status` });
      return;
    }

    const updatedLoan = await withTenant(located.tenant, async () => {
      loan.status = 'REJECTED';
      loan.approvedBy = req.user?.id as any;
      loan.approvedAt = new Date();
      loan.approvalRemarks = remarks || `Rejected by ${req.user?.name} (${req.user?.role.replace('_', ' ')})`;
      await loan.save();
      return loan;
    });
    await invalidateDashboardCache(loan.branchId, undefined, { slices: ['portfolio'] });

    res.json({ success: true, loan: updatedLoan, message: 'Loan rejected' });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});


// Disburse Loan (Requires EDIT permission)
router.post('/:id/disburse', requirePagePermission('loans', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const { disbursementDate = getIstTodayNoonUtc() } = req.body;
    const located = await findTenantForId<any>(() => Loan.findById(req.params.id).populate('groupId'));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'Loan not found' });
      return;
    }
    const loan: any = located.doc;
    if (!assertBranchActionPermission(req, res, 'loans', 'EDIT', loan.branchId)) return;

    if (loan.status !== 'APPROVED') {
      res.status(400).json({ success: false, message: 'Only APPROVED loans can be disbursed' });
      return;
    }

    const branchForDisb = await withPrimary(() => Branch.findById(loan.branchId).select('cashBalance name code').lean());
    const availableVaultCash = Number((branchForDisb as any)?.cashBalance || 0);
    const netCashRequired = Math.max(0, Number(loan.principal || 0) - Number(loan.docCharges || 0));
    if (netCashRequired > availableVaultCash) {
      res.status(400).json({
        success: false,
        message: `Insufficient branch vault cash balance. Available: ₹${availableVaultCash.toLocaleString('en-IN')}, Net Disbursement Required: ₹${netCashRequired.toLocaleString('en-IN')}.`
      });
      return;
    }

    const updatedLoan = await withTenant(located.tenant, async () => {
      const group = loan.groupId as any;
      const calc = await calculateLoanSchedule({
        principal: loan.principal,
        productType: loan.productType,
        interestRate: loan.interestRate,
        docCharges: loan.docCharges,
        savingsAmount: loan.savingsAmount,
        tenureWeeks: loan.tenureWeeks,
        frequency: loan.repaymentFrequency,
        monthlyScheduleType: loan.monthlyScheduleType,
        monthlyDayOfMonth: loan.monthlyDayOfMonth,
        monthlyWeekOrdinal: loan.monthlyWeekOrdinal,
        monthlyWeekday: loan.monthlyWeekday,
        startDate: new Date(disbursementDate),
        firstInstallmentDate: loan.firstInstallmentDate || null,
        collectionDay: loan.collectionDay || group?.collectionDay || 'MONDAY'
      });

      loan.status = 'ACTIVE';
      loan.disbursedDate = new Date(disbursementDate);
      await loan.save();

      await Installment.deleteMany({ loanId: loan._id });
      for (const item of calc.schedule) {
        await Installment.create({
          loanId: loan._id,
          customerId: loan.customerId,
          groupId: loan.groupId?._id || loan.groupId,
          branchId: loan.branchId,
          installmentNumber: item.installmentNumber,
          dueDate: item.dueDate,
          expectedAmount: item.expectedAmount,
          allocatedPrincipal: item.allocatedPrincipal,
          allocatedInterest: item.allocatedInterest,
          allocatedSavings: item.allocatedSavings,
          paidAmount: 0,
          balanceAmount: item.expectedAmount,
          status: 'PENDING'
        });
      }

      const grpName = (group?.name || 'GROUP').toUpperCase();
      await recordCashbookEntry({
        branchId: loan.branchId,
        transactionDate: new Date(disbursementDate),
        type: 'DEBIT',
        category: `${grpName} LOAN PAID`,
        amount: loan.principal,
        vNo: loan.loanNumber,
        relatedEntityType: 'LOAN_DISBURSEMENT',
        relatedEntityId: loan._id,
        description: `Loan disbursement of ₹${loan.principal} to customer (${formatShortLoanNumber(loan.loanNumber)})`,
        createdById: req.user?.id
      });

      if (loan.docCharges > 0) {
        await recordCashbookEntry({
          branchId: loan.branchId,
          transactionDate: new Date(disbursementDate),
          type: 'CREDIT',
          category: `${grpName} DOCUMENT CHARGE RECEIVED`,
          amount: loan.docCharges,
          vNo: loan.loanNumber,
          relatedEntityType: 'COLLECTION',
          relatedEntityId: loan._id,
          description: `Doc charge received for loan ${formatShortLoanNumber(loan.loanNumber)}`,
          createdById: req.user?.id
        });
      }

      if (loan.customerId) {
        await Customer.findByIdAndUpdate(loan.customerId, {
          activeGroupId: group?._id || loan.groupId,
          status: 'ACTIVE'
        });
      }
      if (group?._id || loan.groupId) {
        const gId = group?._id || loan.groupId;
        const activeMembers = await Loan.distinct('customerId', {
          groupId: gId,
          status: { $in: [...ACTIVE_PORTFOLIO_STATUSES] }
        });
        await Group.findByIdAndUpdate(gId, { totalMembers: activeMembers.length });
      }
      return loan;
    });

    await invalidateLedgerCache(loan.branchId, loan.disbursedDate || disbursementDate, ['portfolio', 'todayRoute', 'cashbook']);

    res.json({ success: true, loan: updatedLoan, message: 'Loan successfully disbursed with installment schedule created' });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

// Early settlement discount quote
router.get('/:id/settlement-quote', requirePagePermission('loans', 'VIEW'), async (req: Request, res: Response) => {
  try {
    let loan = await Loan.findById(req.params.id);
    if (!loan) {
      const found = await findTenantForId(() => Loan.findById(req.params.id));
      loan = found?.doc || null;
    }

    if (!loan) {
      res.status(404).json({ success: false, message: 'Loan not found' });
      return;
    }

    if (!assertBranchActionPermission(req, res, 'loans', 'VIEW', loan.branchId)) return;

    const settleDate = req.query.settlementDate ? new Date(String(req.query.settlementDate)) : new Date();
    const quote = calculateEarlySettlement(loan, isNaN(settleDate.getTime()) ? new Date() : settleDate);
    res.json({ success: true, quote });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

// Execute early settlement (Requires EDIT permission)
router.post('/:id/settle', requirePagePermission('loans', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const { paymentMethod = 'CASH', currentAccountId = '', referenceNo = '', remarks = '', discountAmount = 0, returnSavings = true, settlementAmount, settlementDate } = req.body;
    let loan = await Loan.findById(req.params.id).populate('groupId');
    if (!loan) {
      const found = await findTenantForId(() => Loan.findById(req.params.id).populate('groupId'));
      loan = found?.doc || null;
    }

    if (!loan) {
      res.status(404).json({ success: false, message: 'Loan not found' });
      return;
    }

    if (!assertBranchActionPermission(req, res, 'loans', 'EDIT', loan.branchId)) return;

    if (loan.status !== 'ACTIVE' && !isOverdueLoanStatus(loan.status)) {
      res.status(400).json({ success: false, message: 'Loan is not in active or overdue status' });
      return;
    }

    const paymentDate = settlementDate ? new Date(settlementDate) : getIstTodayNoonUtc();
    const quote = calculateEarlySettlement(loan, paymentDate);
    const totalRemaining = quote.outstandingTotal;
    if (discountAmount !== undefined && discountAmount !== null && String(discountAmount).trim() !== '') {
      const rawDiscount = parseFloat(String(discountAmount));
      if (!Number.isFinite(rawDiscount) || rawDiscount < 0) {
        res.status(400).json({ success: false, message: 'Discount amount cannot be negative.' });
        return;
      }
      if (rawDiscount > totalRemaining) {
        res.status(400).json({
          success: false,
          message: `Discount amount (₹${rawDiscount.toLocaleString('en-IN')}) cannot exceed remaining loan balance (₹${totalRemaining.toLocaleString('en-IN')}).`
        });
        return;
      }
    }
    const discount = Math.max(0, parseFloat(String(discountAmount)) || 0);
    const loanBranchId = String((loan.branchId as any)?._id || loan.branchId || '');
    const rawSavingsAmount = Number(loan.savingsAmount) || 0;
    const hasAllocSavings = await withTenant(loanBranchId, async () =>
      Boolean(await Installment.exists({ loanId: loan._id, allocatedSavings: { $gt: 0 } }))
    );
    const isSavingsCollected =
      rawSavingsAmount > 0 &&
      (Number(loan.totalPayable || 0) > (Number(loan.principal || 0) + Number(loan.interestAmount || 0)) || hasAllocSavings);
    const savingsAmount = isSavingsCollected ? rawSavingsAmount : 0;
    const shouldReturnSavings = isSavingsCollected && returnSavings !== false && returnSavings !== 'false';

    const calculatedPayoff = Math.max(0, totalRemaining - discount);

    const parsedSettleAmt = settlementAmount !== undefined && !isNaN(parseFloat(String(settlementAmount)))
      ? Math.max(0, parseFloat(String(settlementAmount)))
      : calculatedPayoff;
    const settleAmt = parsedSettleAmt;
    // Collect full contractual balance (never reduce interest on loan/installments); record discount separately as an Expense
    const fullCollectionAmt = Math.min(totalRemaining, settleAmt + discount);
    const accountType: 'CASH' | 'BANK' = (paymentMethod === 'UPI' || paymentMethod === 'BANK_TRANSFER') ? 'BANK' : 'CASH';

    const { payment, discountExpense } = await withTenant(loanBranchId, async () => {
      // Mark remaining installments as PAID in full (no interest deduction; discount is booked to Expenses)
      const unpaidInstallments = await Installment.find({
        loanId: loan!._id,
        status: { $ne: 'PAID' }
      }).sort({ installmentNumber: 1 });

      const plan = allocateEarlySettlementAcrossInstallments(unpaidInstallments, fullCollectionAmt);
      const planByInstId = new Map(plan.map((p) => [String(p.installmentId), p]));

      const allocations: any[] = [];
      const waivedInstallments: any[] = [];
      for (const inst of unpaidInstallments) {
        const row = planByInstId.get(String(inst._id));
        if (!row) continue;

        const prevPaidBefore = Number(inst.paidAmount || 0);
        const prevPaidDateBefore = inst.paidDate || null;
        const prevBalanceBefore = Number(inst.balanceAmount || 0);

        inst.paidAmount = row.newPaidAmount;
        inst.balanceAmount = 0;
        inst.status = 'PAID';
        inst.paidDate = row.cashForInst > 0 ? paymentDate : (prevPaidBefore > 0 ? prevPaidDateBefore : paymentDate);
        inst.remarks =
          discount > 0
            ? `Early Settled (Full Collected; ₹${discount} Discount Debited to Expenses)`
            : 'Early Settled / Account Closed';
        await inst.save();

        if (row.cashForInst > 0) {
          allocations.push({
            installmentId: inst._id,
            installmentNumber: inst.installmentNumber,
            amount: row.cashForInst,
            principalPortion: row.principalPortion,
            interestPortion: row.interestPortion,
            savingsPortion: row.savingsPortion
          });
        }
        const waivedAmt = Math.max(0, prevBalanceBefore - Number(row.cashForInst || 0));
        if (waivedAmt > 0) {
          waivedInstallments.push({
            installmentId: inst._id,
            installmentNumber: inst.installmentNumber,
            waivedAmount: waivedAmt,
            prevPaidDate: prevPaidDateBefore
          });
        }
      }

      const loanBranch = await withPrimary(() => Branch.findById(loan!.branchId).lean());
      const bCode = (loanBranch?.code || 'PP').trim().toUpperCase();

      // Create payment receipt for full collection amount (before discount) with unique collision-proof number
      let createdPayment: any;
      let attempts = 0;
      while (attempts < 5) {
        try {
          const receiptNumber = await getNextReceiptNumber(bCode);
          createdPayment = await Payment.create({
            receiptNumber,
            loanId: loan!._id,
            customerId: loan!.customerId,
            groupId: loan!.groupId,
            branchId: loan!.branchId,
            collectorId: req.user?.id,
            paymentDate,
            amount: fullCollectionAmt,
            paymentMethod,
            currentAccountId: currentAccountId || null,
            referenceNo,
            remarks: `Early Settlement (Full Collected: ₹${fullCollectionAmt}, Net Payoff: ₹${settleAmt}${discount > 0 ? `, Interest Discount Expense: ₹${discount}` : ''}, Savings: ₹${savingsAmount} (${shouldReturnSavings ? 'Refunded in cash' : 'Held for later return'})). ${remarks}`.trim(),
            allocations,
            waivedInstallments
          });
          break;
        } catch (err: any) {
          if (err.code === 11000) {
            attempts++;
            continue;
          }
          throw err;
        }
      }
      if (!createdPayment) {
        throw new Error('Failed to generate unique settlement receipt number');
      }

      // Update loan status to SETTLED with full collection totalPaid (discount stored purely as remark/reference)
      const prevPaidOnLoan = Number(loan!.totalPaid) || 0;
      loan!.status = 'SETTLED';
      loan!.totalPaid = prevPaidOnLoan + fullCollectionAmt;
      loan!.outstandingPrincipal = 0;
      loan!.outstandingInterest = 0;
      loan!.outstandingTotal = 0;
      loan!.earlySettlementDiscount = discount;
      loan!.closedDate = paymentDate;
      if (savingsAmount > 0) {
        if (shouldReturnSavings) {
          loan!.savingsReturned = true;
          loan!.savingsReturnedDate = paymentDate;
          loan!.savingsReturnMethod = paymentMethod;
          loan!.savingsReturnCurrentAccountId =
            paymentMethod === 'BANK_TRANSFER' && currentAccountId ? currentAccountId : null;
        } else {
          loan!.savingsReturned = false;
          loan!.savingsReturnedDate = null;
          loan!.savingsReturnMethod = '';
          loan!.savingsReturnCurrentAccountId = null;
        }
      }
      await loan!.save();

      await FollowUp.updateMany(
        { loanId: loan!._id, status: { $ne: 'RESOLVED' } },
        { $set: { status: 'RESOLVED', actualPending: 0, balancePending: 0 } }
      );

      if (loan!.groupId) {
        const activeCount = await Loan.countDocuments({ groupId: loan!.groupId, status: { $in: [...ACTIVE_PORTFOLIO_STATUSES] } });
        await Group.findByIdAndUpdate(loan!.groupId, { totalMembers: activeCount });
      }
      if (loan!.customerId) {
        const otherActive = await Loan.findOne({ customerId: loan!.customerId, status: { $in: [...ACTIVE_PORTFOLIO_STATUSES] } }).select('groupId').lean();
        await Customer.findByIdAndUpdate(loan!.customerId, {
          activeGroupId: otherActive ? otherActive.groupId : null,
          status: otherActive ? 'ACTIVE' : 'INACTIVE'
        });
      }

      const grpName = ((loan!.groupId as any)?.name || loan!.groupName || 'GROUP');
      const custDoc = loan!.customerId ? await Customer.findById(loan!.customerId).select('name').lean() : null;
      const custName = (custDoc as any)?.name || loan!.customerName || 'CUSTOMER';

      // Record cashbook inflow for full settlement collection amount
      if (fullCollectionAmt > 0) {
        await recordCashbookEntry({
          branchId: loan!.branchId,
          transactionDate: paymentDate,
          type: 'CREDIT',
          accountType,
          category: `EARLY LOAN SETTLEMENT - ${grpName}`,
          amount: fullCollectionAmt,
          vNo: createdPayment.receiptNumber,
          relatedEntityType: 'SETTLEMENT',
          relatedEntityId: createdPayment._id,
          description: `Settlement receipt ${createdPayment.receiptNumber}. Contractual Bal ₹${totalRemaining}${discount > 0 ? `, Discount ₹${discount} debited to Expenses` : ''}`,
          createdById: req.user?.id
        });
        if (paymentMethod === 'BANK_TRANSFER') {
          await adjustBranchCurrentAccountBalance(loan!.branchId, {
            currentAccountId,
            referenceNo,
            delta: fullCollectionAmt,
            fallbackSingleCa: true
          });
        }
      }

      // Auto-create an APPROVED Interest Discount Expense + Cashbook DEBIT when discount > 0
      let createdDiscountExpense: any = null;
      if (discount > 0) {
        const voucherNumber = await getNextVoucherNumber(bCode, 'DR', paymentDate);
        const expenseCategory = 'INTEREST_DISCOUNT';
        const expenseDescription = `${custName} - ${grpName} (${formatShortLoanNumber(loan!.loanNumber)}) EARLY LOAN CLOSURE INTEREST DISCOUNT`;
        createdDiscountExpense = await Expense.create({
          voucherNumber,
          voucherType: 'DR',
          branchId: loan!.branchId,
          expenseDate: paymentDate,
          category: expenseCategory,
          amount: discount,
          billRef: createdPayment.receiptNumber,
          description: expenseDescription,
          staffId: loan!.assignedStaffId || req.user?.id || null,
          staffName: loan!.assignedStaffName || (req.user as any)?.name || 'Branch Manager',
          paymentMethod: accountType,
          status: 'APPROVED',
          approvedById: req.user?.id || null
        });

        await recordCashbookEntry({
          branchId: loan!.branchId,
          transactionDate: paymentDate,
          type: 'DEBIT',
          accountType,
          category: expenseCategory,
          amount: discount,
          vNo: voucherNumber,
          relatedEntityType: 'EXPENSE',
          relatedEntityId: createdDiscountExpense._id,
          description: expenseDescription,
          createdById: req.user?.id
        });
        if (paymentMethod === 'BANK_TRANSFER') {
          await adjustBranchCurrentAccountBalance(loan!.branchId, {
            currentAccountId,
            referenceNo,
            delta: -discount,
            fallbackSingleCa: true
          });
        }
      }

      // If savings is returned separately in cash (not deducted from settlement payoff and not held for later), record cashbook outflow
      if (shouldReturnSavings && savingsAmount > 0) {
        await recordSavingsReturnRefundOnClosure({
          branchId: loan!.branchId,
          loanId: loan!._id,
          loanNumber: loan!.loanNumber,
          groupName: grpName,
          savingsAmount,
          transactionDate: paymentDate,
          accountType,
          paymentMethod,
          currentAccountId,
          referenceNo,
          createdById: req.user?.id
        });
      }

      await invalidateLedgerCache(loan!.branchId, paymentDate, ['portfolio', 'todayRoute', 'cashbook', 'overdue', 'interest']);
      return { payment: createdPayment, discountExpense: createdDiscountExpense };
    });

    res.json({
      success: true,
      message: 'Loan settled successfully',
      loan,
      payment,
      expense: discountExpense,
      quote: {
        ...quote,
        discountAmount: discount,
        settlementAmount: settleAmt,
        fullCollectionAmount: fullCollectionAmt,
        returnSavings: shouldReturnSavings
      }
    });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

// POST /api/loans/:id/return-savings - Return held customer savings for a closed/settled loan
router.post('/:id/return-savings', requirePagePermission('loans', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const { paymentMethod = 'CASH', currentAccountId = '', referenceNo = '', returnDate, remarks = '' } = req.body;
    const located = await findTenantForId<any>(() => Loan.findById(req.params.id).populate('groupId'));
    if (!located) {
      res.status(404).json({ success: false, message: 'Loan not found' });
      return;
    }
    const loan = located.doc;
    if (!assertBranchActionPermission(req, res, 'loans', 'EDIT', loan.branchId)) return;

    if (loan.status !== 'CLOSED' && loan.status !== 'SETTLED') {
      res.status(400).json({ success: false, message: 'Savings can only be returned on CLOSED or SETTLED loans.' });
      return;
    }
    if (loan.savingsReturned !== false) {
      res.status(400).json({ success: false, message: 'Savings for this loan have already been returned or offset.' });
      return;
    }
    const savingsAmt = Number(loan.savingsAmount) || 0;
    if (savingsAmt <= 0) {
      res.status(400).json({ success: false, message: 'No savings amount exists on this loan.' });
      return;
    }

    let txDate = getIstTodayNoonUtc();
    if (returnDate) {
      const parsed = new Date(String(returnDate).includes('T') ? returnDate : `${returnDate}T12:00:00.000Z`);
      if (!isNaN(parsed.getTime())) txDate = parsed;
    }
    const cleanMethod = String(paymentMethod || 'CASH').toUpperCase();
    const accountType: 'CASH' | 'BANK' = (cleanMethod === 'UPI' || cleanMethod === 'BANK_TRANSFER') ? 'BANK' : 'CASH';

    const refundedAmount = await withTenant(located.tenant, async () => {
      const paidInstsForSav = await Installment.find({ loanId: loan._id, status: { $ne: 'WAIVED' } })
        .select('paidAmount allocatedPrincipal allocatedInterest allocatedSavings')
        .lean();
      let collectedSavings = 0;
      let hasAllocSav = false;
      for (const si of paidInstsForSav as any[]) {
        const aS = Number(si.allocatedSavings) || 0;
        if (aS > 0) hasAllocSav = true;
        const nonSav = (Number(si.allocatedPrincipal) || 0) + (Number(si.allocatedInterest) || 0);
        collectedSavings += Math.min(aS, Math.max(0, (Number(si.paidAmount) || 0) - nonSav));
      }
      const isSavingsCollected =
        Number(loan.totalPayable || 0) > (Number(loan.principal || 0) + Number(loan.interestAmount || 0)) ||
        hasAllocSav;
      const refundAmt = hasAllocSav ? Math.min(savingsAmt, collectedSavings) : savingsAmt;
      if (!isSavingsCollected || refundAmt <= 0) {
        const err: any = new Error('No collected savings available to return on this loan.');
        err.statusCode = 400;
        throw err;
      }

      const grpName = ((loan.groupId as any)?.name || loan.groupName || 'GROUP');
      const recorded = await recordSavingsReturnRefundOnClosure({
        branchId: loan.branchId,
        loanId: loan._id,
        loanNumber: loan.loanNumber,
        groupName: grpName,
        savingsAmount: refundAmt,
        transactionDate: txDate,
        accountType,
        paymentMethod: cleanMethod,
        currentAccountId,
        referenceNo,
        remarks,
        createdById: req.user?.id
      });
      if (!recorded) {
        throw new Error('Savings return refund is already recorded in cashbook for this loan.');
      }

      loan.savingsReturned = true;
      loan.savingsReturnedDate = txDate;
      loan.savingsReturnMethod = cleanMethod;
      loan.savingsReturnCurrentAccountId = cleanMethod === 'BANK_TRANSFER' && currentAccountId ? currentAccountId : null;
      loan.savingsReturnRemarks = String(remarks || '').trim();
      loan.savingsReturnedBy = req.user?.id || null;
      await loan.save();

      await recordDbAuditLog({
        branchId: loan.branchId,
        logCategory: 'LEDGER',
        actionType: 'RETURN_SAVINGS',
        entityType: 'LOAN',
        recordId: loan._id,
        entityLabel: formatShortLoanNumber(loan.loanNumber),
        req,
        amount: refundAmt,
        loanId: loan._id,
        loanNumber: loan.loanNumber,
        paymentDate: txDate,
        paymentMethod: cleanMethod,
        customerId: loan.customerId,
        customerName: loan.customerName,
        customerPhone: loan.customerPhone,
        groupId: (loan.groupId as any)?._id || loan.groupId,
        groupName: grpName,
        groupCode: (loan.groupId as any)?.groupCode ?? loan.groupNo ?? null,
        changesSummary: `Returned ₹${refundAmt.toLocaleString('en-IN')} savings for loan ${formatShortLoanNumber(loan.loanNumber)} via ${cleanMethod}${remarks ? ` (${remarks})` : ''}`,
        reason: remarks
      });

      await invalidateLedgerCache(loan.branchId, txDate, ['portfolio', 'cashbook']);
      return refundAmt;
    });

    res.json({
      success: true,
      message: `Savings of ₹${refundedAmount.toLocaleString('en-IN')} returned successfully.`,
      refundedAmount,
      loan
    });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

// POST /api/loans/create-manager-loan - Formal Loan Creation by Manager
router.post('/create-manager-loan', requirePagePermission('loans', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const {
      customerId,
      customCustomerId,
      customerName,
      customerPhone,
      guardianRelation,
      spouseName,
      area,
      nomineeName,
      nomineeRelationship,
      nomineePhone,
      smartCardNumber,
      aadharNumber,
      voterIdNumber,
      panNumber,
      loanNumber,
      cycle,
      loanCategory = 'REGULAR',
      frequency = 'WEEKLY',
      year = new Date().getFullYear(),
      month = '',
      collectionDay = 'MONDAY',
      loanDate = getIstTodayNoonUtc(),
      firstInstallmentDate,
      selectedPresetCode,
      productType: incomingProductType,
      groupId,
      groupNo,
      groupName,
      loanAmount,
      interest = 0,
      documentCharge = 0,
      savingsAmount = 0,
      noOfWeeks,
      weeksAmountSplit = [],
      status = 'ACTIVE',
      enquiryId,
      monthlyScheduleType = 'DATE_OF_MONTH',
      monthlyDayOfMonth = 5,
      monthlyWeekOrdinal = 2,
      monthlyWeekday = 'FRIDAY',
      location
    } = req.body;

    const parsedLocation = parseGeoLocation(location);
    if (parsedLocation === 'INVALID') {
      res.status(400).json({
        success: false,
        message: 'Invalid customer location coordinates. Use format "lat, lng" (e.g. 10.6589, 77.0087).'
      });
      return;
    }

    const custPhoneCheck = validatePhone10(customerPhone, { fieldLabel: 'Customer Phone No', required: true });
    const nomPhoneCheck = validatePhone10(nomineePhone, { fieldLabel: 'Nominee Phone No', required: true });
    const missingFields: string[] = [];
    if (!String(customerName || '').trim()) missingFields.push('Customer Name');
    if (!custPhoneCheck.ok) missingFields.push('Customer Phone No (exact 10 digits)');
    if (!String(area || '').trim()) missingFields.push('Area / Place');
    if (!String(nomineeName || '').trim()) missingFields.push('Nominee Name');
    if (!nomPhoneCheck.ok) missingFields.push('Nominee Phone No (exact 10 digits)');
    if (!String(aadharNumber || '').trim()) missingFields.push('Aadhaar Number');
    if (!String(groupNo ?? '').trim()) missingFields.push('Group No');
    if (!String(groupName || '').trim()) missingFields.push('Group Name');
    if (!String(loanDate || '').trim()) missingFields.push('Loan Date');
    if (!(Number(loanAmount) > 0)) missingFields.push('Loan Amount');
    if (!(Number(noOfWeeks) > 0)) missingFields.push('Tenure Weeks / Months');
    if (req.body.cycle !== undefined && !(Number(req.body.cycle) >= 1)) missingFields.push('Loan Cycle (≥ 1)');
    if (documentCharge !== undefined && documentCharge !== '' && (!Number.isFinite(Number(documentCharge)) || Number(documentCharge) < 0)) {
      res.status(400).json({ success: false, message: 'Document charges cannot be negative.' });
      return;
    }

    if (missingFields.length > 0) {
      res.status(400).json({
        success: false,
        message: `Mandatory fields missing: ${missingFields.join(', ')}.`
      });
      return;
    }

    const createAadharCheck = validateAadhaar12(aadharNumber, { required: true });
    if (!createAadharCheck.ok) {
      res.status(400).json({ success: false, message: createAadharCheck.message });
      return;
    }

    const reqTarget = getRequestTargetBranchId(req);
    const branchId = (reqTarget && reqTarget !== 'ALL' ? reqTarget : '') || req.user?.branchId;
    if (!branchId) {
      res.status(400).json({ success: false, message: 'Branch ID is required.' });
      return;
    }
    if (!assertBranchActionPermission(req, res, 'loans', 'EDIT', branchId)) return;

    const branchDoc = await withPrimary(() => Branch.findById(branchId).lean());
    const bCode = (branchDoc?.code || 'PP').trim().toUpperCase();

    let resolvedCustomCustId = '';
    if (customCustomerId && String(customCustomerId).trim()) {
      const cidRes = resolveAndValidateCustomerIdInput(customCustomerId, `VIGO-${bCode}-`);
      if (!cidRes.ok) {
        res.status(cidRes.errorStatus).json({ success: false, message: cidRes.errorMessage });
        return;
      }
      resolvedCustomCustId = cidRes.canonicalCustomerId;
    }

    const createResult = await withTenant(branchId, async () => {
      // 1. Resolve or Create Customer
      let customer: any = null;
      if (customerId) {
        customer = await Customer.findById(customerId);
      }

      if (!customer) {
        if (resolvedCustomCustId) {
          customer = await Customer.findOne({
            $or: [
              { customerId: resolvedCustomCustId },
              { customerId: String(customCustomerId).trim().toUpperCase() }
            ],
            branchId
          });
        }
        const normCustPhoneDigits = String(customerPhone || '').replace(/\D/g, '');
        if (!customer && normCustPhoneDigits.length >= 10) {
          const phoneTailRegex = new RegExp(normCustPhoneDigits.slice(-10).split('').join('\\D*') + '$');
          customer = await Customer.findOne({ phone: phoneTailRegex, branchId });
        } else if (!customer && customerPhone) {
          customer = await Customer.findOne({ phone: customerPhone, branchId });
        }
        const normAadhaar = String(aadharNumber || '').replace(/[\s-]/g, '').trim();
        if (!customer && normAadhaar.length >= 4) {
          const flexAadhaarRx = new RegExp('^' + normAadhaar.split('').map(c => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\s-]*') + '$', 'i');
          customer = await Customer.findOne({ aadharNumber: flexAadhaarRx, branchId });
        }
        const normSmart = String(smartCardNumber || '').replace(/[\s-]/g, '').trim().toUpperCase();
        if (!customer && normSmart.length >= 3) {
          const flexSmartRx = new RegExp('^' + normSmart.split('').map(c => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\s-]*') + '$', 'i');
          customer = await Customer.findOne({ smartCardNumber: flexSmartRx, branchId });
        }
      }

      if (smartCardNumber !== undefined && String(smartCardNumber).trim()) {
        const scCheck = validateSmartCard12(smartCardNumber, { existingValue: customer?.smartCardNumber });
        if (!scCheck.ok) {
          const err: any = new Error(scCheck.message);
          err.statusCode = 400;
          throw err;
        }
      }
      if (panNumber !== undefined && String(panNumber).trim()) {
        const panCheck = validatePan10(panNumber, { existingValue: customer?.panNumber });
        if (!panCheck.ok) {
          const err: any = new Error(panCheck.message);
          err.statusCode = 400;
          throw err;
        }
      }

      if (customer) {
        customer.name = customerName.trim();
        if (customerPhone) customer.phone = customerPhone.trim();
        if (guardianRelation !== undefined && String(guardianRelation).trim() !== '') {
          customer.guardianRelation = normalizeGuardianRelation(guardianRelation);
        }
        if (spouseName) customer.spouseName = spouseName.trim();
        if (area) customer.area = area.trim();
        if (nomineeName) customer.nomineeName = nomineeName.trim();
        if (nomineeRelationship) customer.nomineeRelationship = nomineeRelationship.trim();
        if (nomineePhone) customer.nomineePhone = nomineePhone.trim();
        if (smartCardNumber) customer.smartCardNumber = smartCardNumber.trim();
        if (aadharNumber) customer.aadharNumber = aadharNumber.trim();
        if (voterIdNumber) customer.voterIdNumber = voterIdNumber.trim();
        if (panNumber) customer.panNumber = panNumber.trim().toUpperCase();
        if (parsedLocation) {
          customer.location = { lat: parsedLocation.lat, lng: parsedLocation.lng, updatedAt: new Date() };
        }
        await customer.save();
      } else {
        const newCustId = resolvedCustomCustId || await getNextCustomerId(bCode);
        customer = await Customer.create({
          customerId: newCustId,
          name: customerName.trim(),
          phone: customerPhone ? customerPhone.trim() : '',
          guardianRelation: normalizeGuardianRelation(guardianRelation),
          spouseName: spouseName ? spouseName.trim() : '',
          nomineeName: nomineeName ? nomineeName.trim() : '',
          nomineeRelationship: nomineeRelationship ? nomineeRelationship.trim() : '',
          nomineePhone: nomineePhone ? nomineePhone.trim() : '',
          smartCardNumber: smartCardNumber ? smartCardNumber.trim() : '',
          aadharNumber: aadharNumber ? aadharNumber.trim() : '',
          voterIdNumber: voterIdNumber ? voterIdNumber.trim() : '',
          panNumber: panNumber ? panNumber.trim().toUpperCase() : '',
          area: area.trim(),
          ...(parsedLocation ? { location: { lat: parsedLocation.lat, lng: parsedLocation.lng, updatedAt: new Date() } } : {}),
          branchId,
          status: 'ACTIVE'
        });
      }

      // 2. Resolve or Create Group
      let group: any = null;
      if (groupId) {
        group = await Group.findById(groupId);
      }

      const gCode = groupNo ? parseInt(String(groupNo).replace(/[^0-9]/g, '')) || 1 : 1;
      const gName = groupName ? groupName.trim() : `GROUP - ${gCode}`;

      if (!group) {
        group = await Group.findOne({ groupCode: gCode, branchId, status: 'LIVE' })
          || await Group.findOne({ groupCode: gCode, branchId });
      }

      if (!group) {
        group = await Group.create({
          groupCode: gCode,
          name: gName,
          branchId,
          headCustomerId: customer._id,
          headName: customer.name,
          headPhone: customer.phone || '',
          collectionDay: collectionDay || (frequency === 'MONTHLY' ? 'MONTHLY' : 'MONDAY'),
          monthlyScheduleType: frequency === 'MONTHLY' ? monthlyScheduleType : undefined,
          monthlyDayOfMonth: frequency === 'MONTHLY' && monthlyScheduleType === 'DATE_OF_MONTH' ? Number(monthlyDayOfMonth) : undefined,
          monthlyWeekOrdinal: frequency === 'MONTHLY' && monthlyScheduleType === 'DAY_OF_WEEK_PATTERN' ? Number(monthlyWeekOrdinal) : undefined,
          monthlyWeekday: frequency === 'MONTHLY' && monthlyScheduleType === 'DAY_OF_WEEK_PATTERN' ? monthlyWeekday : undefined,
          area: area.trim(),
          totalMembers: 0,
          cycle: 1,
          status: 'LIVE'
        });
        if (gCode > 0 && gCode < 90000) {
          await Counter.updateOne(
            { _id: `groupCode_${String(branchId)}` },
            { $max: { seq: gCode } },
            { upsert: true }
          );
        }
      } else {
        const priorGroupLoansCount = await Loan.countDocuments({ groupId: group._id });
        if (priorGroupLoansCount === 0 || (!group.headCustomerId && (!group.headName || !group.headName.trim()))) {
          group.headCustomerId = customer._id;
          group.headName = customer.name;
          group.headPhone = customer.phone || '';
          await group.save();
        }
      }

      // 3. Generate Loan Number (omit cycle suffix; fall back to -2/-3 only if base number collides)
      const priorCustomerLoansCount = await Loan.countDocuments({ customerId: customer._id });
      const parsedCycle = cycle !== undefined ? Math.floor(Number(cycle)) : 0;
      const effectiveCycle = parsedCycle >= 1 ? parsedCycle : Math.max(group.cycle || 1, priorCustomerLoansCount + 1);
      const finalLoanNumber = loanNumber && String(loanNumber).trim()
        ? String(loanNumber).trim().toUpperCase()
        : await buildUniqueLoanNumber('VIGO', bCode, group.groupCode, customer.customerId);

      // 4. Calculate Total Payable and Weeks Split
      const principalNum = parseFloat(String(loanAmount ?? ''));
      const rawInterestNum = parseFloat(String(interest ?? '0'));
      const rawDocChargeNum = parseFloat(String(documentCharge ?? '0'));
      const rawSavingsNum = parseFloat(String(savingsAmount ?? '0'));
      const interestNum = Number.isFinite(rawInterestNum) ? rawInterestNum : 0;
      const docChargeNum = Number.isFinite(rawDocChargeNum) ? rawDocChargeNum : 0;
      const savingsNum = Number.isFinite(rawSavingsNum) ? rawSavingsNum : 0;
      const tenureNum = parseInt(String(noOfWeeks ?? ''), 10);
      if (!Number.isFinite(principalNum) || principalNum <= 0 || !Number.isFinite(tenureNum) || tenureNum <= 0 || interestNum < 0 || docChargeNum < 0 || savingsNum < 0) {
        const err: any = new Error('Loan amount & tenure must be greater than 0, and charges cannot be negative');
        err.statusCode = 400;
        throw err;
      }

      let splitSchedule: any[] = weeksAmountSplit;
      const presetCandidate = selectedPresetCode || incomingProductType;
      const matchedTierByCode =
        presetCandidate && presetCandidate !== 'CUSTOM'
          ? await LoanTier.findOne({ code: presetCandidate, isActive: true }).lean()
          : null;

      if (!splitSchedule || splitSchedule.length === 0) {
        const preset: any = matchedTierByCode || (presetCandidate !== 'CUSTOM'
          ? await LoanTier.findOne({
              principal: principalNum,
              tenureWeeks: tenureNum,
              frequency: frequency || 'WEEKLY',
              ...(interestNum > 0 ? { interestAmount: interestNum } : {}),
              isActive: true
            }).lean()
          : null);
        if (preset && preset.schedule && preset.schedule.length > 0) {
          splitSchedule = preset.schedule;
        } else {
          const baseP = Math.round(principalNum / tenureNum);
          const baseI = Math.round(interestNum / tenureNum);
          const baseS = Math.round(savingsNum / tenureNum);
          let sumP = 0;
          let sumI = 0;
          let sumS = 0;
          splitSchedule = Array.from({ length: tenureNum }, (_, i) => {
            const isLast = i === tenureNum - 1;
            const p = isLast ? Math.max(0, principalNum - sumP) : baseP;
            const intr = isLast ? Math.max(0, interestNum - sumI) : baseI;
            const sav = isLast ? Math.max(0, savingsNum - sumS) : baseS;
            sumP += p;
            sumI += intr;
            sumS += sav;
            return {
              week: i + 1,
              principal: p,
              interest: intr,
              savings: sav,
              total: p + intr + sav
            };
          });
        }
      }

      if (Array.isArray(splitSchedule) && splitSchedule.length > 0) {
        if (splitSchedule.length !== tenureNum) {
          const err: any = new Error(`Amortization schedule length (${splitSchedule.length}) must match tenure (${tenureNum}).`);
          err.statusCode = 400;
          throw err;
        }
        for (const r of splitSchedule) {
          const rp = Number(r?.principal || 0);
          const ri = Number(r?.interest || 0);
          const rs = Number(r?.savings || 0);
          const rt = Number(r?.total || 0);
          if (!Number.isFinite(rp) || !Number.isFinite(ri) || !Number.isFinite(rs) || !Number.isFinite(rt) || rp < 0 || ri < 0 || rs < 0 || rt < 0) {
            const err: any = new Error('Installment schedule rows cannot have negative or invalid amounts.');
            err.statusCode = 400;
            throw err;
          }
        }
        const splitP = splitSchedule.reduce((s, r) => s + (Number(r.principal) || 0), 0);
        const splitI = splitSchedule.reduce((s, r) => s + (Number(r.interest) || 0), 0);
        const splitS = splitSchedule.reduce((s, r) => s + (Number(r.savings) || 0), 0);
        const splitTot = splitP + splitI + splitS;
        const expectedTot = principalNum + interestNum + savingsNum;
        if (Math.abs(splitTot - expectedTot) > 1) {
          const err: any = new Error(`Amortization schedule total (₹${splitTot}) must match Principal + Interest + Savings (₹${expectedTot}).`);
          err.statusCode = 400;
          throw err;
        }
      }

      const totalPayableNum = splitSchedule.reduce((sum, item) => sum + (parseFloat(item.total) || 0), 0) || (principalNum + interestNum + savingsNum);
      const mgrId = req.user?.id || req.user?._id;
      const mgrName = req.user?.name || req.user?.username || 'Branch Manager';

      if (!group.staffId) {
        group.staffId = mgrId as any;
        group.staffName = mgrName;
        await group.save();
      }

      // 5. Resolve Product Tier & Create Formal Loan Document
      let resolvedProductType = 'CUSTOM';
      if (matchedTierByCode) {
        resolvedProductType = matchedTierByCode.code;
      } else if (presetCandidate && presetCandidate !== 'CUSTOM') {
        resolvedProductType = presetCandidate;
      } else if (presetCandidate !== 'CUSTOM') {
        const matchedTier = await LoanTier.findOne({
          principal: principalNum,
          tenureWeeks: tenureNum,
          frequency: frequency || 'WEEKLY',
          ...(interestNum > 0 ? { interestAmount: interestNum } : {}),
          isActive: true
        }).lean();
        resolvedProductType = matchedTier ? matchedTier.code : 'CUSTOM';
      }

      const parsedFirstInstallmentDate =
        firstInstallmentDate && /^\d{4}-\d{2}-\d{2}$/.test(String(firstInstallmentDate).trim())
          ? new Date(`${String(firstInstallmentDate).trim()}T12:00:00.000Z`)
          : (firstInstallmentDate ? new Date(firstInstallmentDate) : null);
      if (parsedFirstInstallmentDate && !isNaN(parsedFirstInstallmentDate.getTime())) {
        const loanDateKey = new Date(loanDate).toISOString().split('T')[0];
        const firstDueKey = parsedFirstInstallmentDate.toISOString().split('T')[0];
        if (firstDueKey < loanDateKey) {
          const err: any = new Error('First installment date cannot be earlier than Loan Date.');
          err.statusCode = 400;
          throw err;
        }
      }

      const allowedCreateStatuses = ['ACTIVE', 'APPROVED', 'DRAFT', 'SUBMITTED'];
      const effectiveStatus = allowedCreateStatuses.includes(status) ? status : 'ACTIVE';

      if (effectiveStatus === 'ACTIVE') {
        const availableVaultCash = Number((branchDoc as any)?.cashBalance || 0);
        const netCashRequired = Math.max(0, principalNum - docChargeNum);
        if (netCashRequired > availableVaultCash) {
          const err: any = new Error(
            `Insufficient branch vault cash balance. Available: ₹${availableVaultCash.toLocaleString('en-IN')}, Net Disbursement Required: ₹${netCashRequired.toLocaleString('en-IN')}.`
          );
          err.statusCode = 400;
          throw err;
        }
      }

      const newLoan = await Loan.create({
        loanNumber: finalLoanNumber,
        customerId: customer._id,
        groupId: group._id,
        branchId,
        cycle: effectiveCycle,
        productType: resolvedProductType,
        principal: principalNum,
        interestRate: principalNum > 0 ? Math.round((interestNum / principalNum) * 100 * 10) / 10 : 0,
        interestAmount: interestNum,
        docCharges: docChargeNum,
        savingsAmount: savingsNum,
        totalPayable: totalPayableNum,
        tenureWeeks: tenureNum,
        repaymentFrequency: frequency || 'WEEKLY',
        disbursedDate: effectiveStatus === 'ACTIVE' ? new Date(loanDate) : undefined,
        status: effectiveStatus,
        assignedStaffId: mgrId,
        assignedStaffName: mgrName,
        assignedAt: new Date(),
        loanCategory,
        year: parseInt(String(year)) || new Date(loanDate).getFullYear(),
        month: month || new Date(loanDate).toLocaleString('default', { month: 'long' }),
        collectionDay: collectionDay || group.collectionDay,
        loanDate: new Date(loanDate),
        firstInstallmentDate: parsedFirstInstallmentDate && !isNaN(parsedFirstInstallmentDate.getTime())
          ? ((frequency === 'MONTHLY' || collectionDay === 'MONTHLY') ? shiftSundayToSaturday(parsedFirstInstallmentDate) : parsedFirstInstallmentDate)
          : null,
        groupNo: String(group.groupCode),
        area: area.trim(),
        groupName: group.name,
        customerName: customer.name,
        guardianRelation: normalizeGuardianRelation(guardianRelation) || customer.guardianRelation || '',
        spouseName: customer.spouseName || '',
        nomineeName: customer.nomineeName || '',
        nomineeRelationship: customer.nomineeRelationship || '',
        customerPhone: customer.phone || '',
        nomineePhone: customer.nomineePhone || '',
        verification: {
          smartCardNumber: String(smartCardNumber || customer.smartCardNumber || '').trim(),
          aadharNumber: String(aadharNumber || customer.aadharNumber || '').trim(),
          voterIdNumber: String(voterIdNumber || customer.voterIdNumber || '').trim(),
          panNumber: String(panNumber || customer.panNumber || '').trim().toUpperCase(),
          remarks: '',
          verifiedBy: (effectiveStatus === 'ACTIVE' || effectiveStatus === 'APPROVED') ? (mgrId as any) : null,
          verifiedByName: (effectiveStatus === 'ACTIVE' || effectiveStatus === 'APPROVED') ? mgrName : '',
          verifiedAt: (effectiveStatus === 'ACTIVE' || effectiveStatus === 'APPROVED') ? new Date() : null,
          status: (effectiveStatus === 'ACTIVE' || effectiveStatus === 'APPROVED') ? 'APPROVED' : 'PENDING'
        },
        weekSplit: splitSchedule,
        monthlyScheduleType: frequency === 'MONTHLY' ? monthlyScheduleType : undefined,
        monthlyDayOfMonth: frequency === 'MONTHLY' && monthlyScheduleType === 'DATE_OF_MONTH' ? Number(monthlyDayOfMonth) : undefined,
        monthlyWeekOrdinal: frequency === 'MONTHLY' && monthlyScheduleType === 'DAY_OF_WEEK_PATTERN' ? Number(monthlyWeekOrdinal) : undefined,
        monthlyWeekday: frequency === 'MONTHLY' && monthlyScheduleType === 'DAY_OF_WEEK_PATTERN' ? monthlyWeekday : undefined,
        outstandingPrincipal: principalNum,
        outstandingInterest: interestNum,
        outstandingTotal: totalPayableNum,
        totalPaid: 0,
        approvedBy: effectiveStatus === 'ACTIVE' || effectiveStatus === 'APPROVED' ? mgrId : null,
        approvedAt: effectiveStatus === 'ACTIVE' || effectiveStatus === 'APPROVED' ? new Date() : null
      });

      // 6. Create Installments & Cashbook Entries only when loan is disbursed (ACTIVE)
      if (effectiveStatus === 'ACTIVE') {
        const effectiveCollectionDay = collectionDay || group.collectionDay || 'MONDAY';

        for (let i = 0; i < splitSchedule.length; i++) {
          const split = splitSchedule[i];
          const wkNum = split.week || (i + 1);
          const dueDate = calculateInstallmentDueDate(
            new Date(loanDate),
            i,
            frequency || 'WEEKLY',
            effectiveCollectionDay,
            monthlyScheduleType,
            monthlyDayOfMonth ? parseInt(String(monthlyDayOfMonth)) : undefined,
            monthlyWeekOrdinal ? parseInt(String(monthlyWeekOrdinal)) : undefined,
            monthlyWeekday,
            parsedFirstInstallmentDate
          );

          await Installment.create({
            loanId: newLoan._id,
            customerId: customer._id,
            groupId: group._id,
            branchId,
            installmentNumber: wkNum,
            dueDate,
            expectedAmount: split.total,
            allocatedPrincipal: split.principal || 0,
            allocatedInterest: split.interest || 0,
            allocatedSavings: split.savings || 0,
            paidAmount: 0,
            balanceAmount: split.total,
            status: 'PENDING'
          });
        }

        await recordCashbookEntry({
          branchId,
          transactionDate: new Date(loanDate),
          type: 'DEBIT',
          category: `${group.name.toUpperCase()} LOAN PAID`,
          amount: principalNum,
          vNo: finalLoanNumber,
          relatedEntityType: 'LOAN_DISBURSEMENT',
          relatedEntityId: newLoan._id,
          description: `Disbursement of ₹${principalNum} to ${customer.name} (${finalLoanNumber})`,
          createdById: req.user?.id || req.user?._id
        });

        if (docChargeNum > 0) {
          await recordCashbookEntry({
            branchId,
            transactionDate: new Date(loanDate),
            type: 'CREDIT',
            category: `${group.name.toUpperCase()} DOCUMENT CHARGE RECEIVED`,
            amount: docChargeNum,
            vNo: finalLoanNumber,
            relatedEntityType: 'COLLECTION',
            relatedEntityId: newLoan._id,
            description: `Document charge of ₹${docChargeNum} for ${finalLoanNumber}`,
            createdById: req.user?.id || req.user?._id
          });
        }

        customer.activeGroupId = group._id;
        customer.status = 'ACTIVE';
        await customer.save();
      }

      const uniqueCustomersInGroup = await Loan.find({ groupId: group._id, status: { $in: [...ACTIVE_PORTFOLIO_STATUSES] } }).distinct('customerId');
      group.totalMembers = uniqueCustomersInGroup.length;
      await group.save();

      if (enquiryId) {
        await Enquiry.findByIdAndUpdate(enquiryId, {
          status: 'APPROVED',
          convertedToLoanId: newLoan._id,
          managerRemarks: `Converted to formal loan ${finalLoanNumber}`
        });
      }

      return { newLoan, finalLoanNumber, scheduleCount: splitSchedule.length };
    });

    if (createResult.newLoan.status === 'ACTIVE') {
      await invalidateLedgerCache(branchId, createResult.newLoan.disbursedDate || loanDate, ['portfolio', 'todayRoute', 'cashbook']);
    } else {
      await invalidateDashboardCache(branchId, undefined, { slices: ['portfolio'] });
    }

    res.status(201).json({
      success: true,
      loan: createResult.newLoan,
      message: `Formal Loan ${createResult.finalLoanNumber} created successfully${createResult.newLoan.status === 'ACTIVE' ? ` with ${createResult.scheduleCount} installment schedules.` : '.'}`
    });
  } catch (error: any) {
    res.status(error?.statusCode || 500).json({ success: false, message: error.message });
  }
});

export default router;
