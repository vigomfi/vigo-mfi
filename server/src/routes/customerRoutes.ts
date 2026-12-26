import { Router, Request, Response } from 'express';
import mongoose from 'mongoose';
import { Customer } from '../models/Customer';
import { Branch } from '../models/Branch';
import { Group } from '../models/Group';
import { Loan } from '../models/Loan';
import { Installment } from '../models/Installment';
import { Payment } from '../models/Payment';
import { FollowUp } from '../models/FollowUp';
import { getNextCustomerId, updateCustomerIdAndSyncLoans } from '../services/customerService';
import { authenticate } from '../middleware/auth';
import {
  assertBranchActionPermission,
  enforceBranchScope,
  extractBranchIdString,
  getRequestTargetBranchId,
  requirePagePermission
} from '../middleware/roles';
import { getUserPagePermission, hasMinPermission } from '../utils/permissions';
import { tenantContext, withPrimary, withTenant } from '../config/tenantContext';
import { attachBranchRef, findTenantForId, mapAcrossUserBranches, resolveScopedBranchId } from '../utils/branchScope';
import {
  validatePhone10,
  normalizeGuardianRelation,
  validateAadhaar12,
  validateSmartCard12,
  validatePan10,
  validateVoterId
} from '../utils/phoneValidation';
import { parseGeoLocation } from '../utils/locationParser';
import { invalidateDashboardCache, onDashboardCacheInvalidate } from './dashboardRoutes';
import { mergeLedgerReceipts } from '../utils/ledgerReceipts';
import { syncTenantOverdueLoanStatuses } from '../utils/loanStatus';
import { executeCustomerMerge } from '../services/customerMergeService';
import ExcelJS from 'exceljs';
import {
  buildCustomerIdSearchRegex,
  formatShortCustomerId,
  formatShortGroupCode,
  formatShortLoanNumber,
  parseGroupCodeSearchNumber
} from '../utils/loanNumberSearch';
import { formatIstDateTime, formatIstDmy, getIstTodayDateKey } from '../utils/dateUtils';
import { archiveDeletedRecord } from '../utils/auditLogger';

const customerOverdueSyncMap = new Map<string, number>();
const CUSTOMER_OD_SYNC_COOLDOWN_MS = 5 * 60 * 1000;
const CUSTOMER_BUCKETS_CACHE_TTL_MS = 5 * 60 * 1000;
const customerLoanBucketsCache = new Map<string, {
  expiresAt: number;
  activeLoansCount: number;
  closedLoansCount: number;
  liveOdCustIds: any[];
  closedOdCustIds: any[];
  badDebtCustIds: any[];
  activeOnlyCustIds: any[];
  allClosedLoanCustIds: any[];
}>();

onDashboardCacheInvalidate(() => {
  customerLoanBucketsCache.clear();
});

async function getBranchCustomerLoanBuckets(branchKey: string, loanScopeQuery: any, forceRefresh: boolean) {
  const useCache = process.env.NODE_ENV !== 'test';
  if (useCache && !forceRefresh) {
    const hit = customerLoanBucketsCache.get(branchKey);
    if (hit && hit.expiresAt > Date.now()) {
      return hit;
    }
  }
  const matchFilter: any = {
    status: { $in: ['ACTIVE', 'OVERDUE', 'LIVE_OD', 'CLOSED_OD', 'BAD_DEBT', 'CLOSED', 'SETTLED'] }
  };
  if (loanScopeQuery?.branchId) {
    matchFilter.branchId = mongoose.Types.ObjectId.isValid(String(loanScopeQuery.branchId))
      ? new mongoose.Types.ObjectId(String(loanScopeQuery.branchId))
      : loanScopeQuery.branchId;
  }

  const rows = await Loan.aggregate([
    { $match: matchFilter },
    {
      $group: {
        _id: '$status',
        count: { $sum: 1 },
        customerIds: { $addToSet: '$customerId' }
      }
    }
  ]);

  let activeLoansCount = 0;
  let closedLoansCount = 0;
  const liveOdCustIds: any[] = [];
  const closedOdCustIds: any[] = [];
  const badDebtCustIds: any[] = [];
  const activeOnlyCustIds: any[] = [];
  const allClosedLoanCustIds: any[] = [];

  for (const r of rows as any[]) {
    const st = String(r._id || '');
    const cnt = Number(r.count || 0);
    const ids = Array.isArray(r.customerIds) ? r.customerIds.filter(Boolean) : [];
    if (['ACTIVE', 'OVERDUE', 'LIVE_OD', 'CLOSED_OD', 'BAD_DEBT'].includes(st)) {
      activeLoansCount += cnt;
    } else if (st === 'CLOSED' || st === 'SETTLED') {
      closedLoansCount += cnt;
    }
    if (st === 'LIVE_OD' || st === 'OVERDUE') liveOdCustIds.push(...ids);
    else if (st === 'CLOSED_OD') closedOdCustIds.push(...ids);
    else if (st === 'BAD_DEBT') badDebtCustIds.push(...ids);
    else if (st === 'ACTIVE') activeOnlyCustIds.push(...ids);
    else if (st === 'CLOSED' || st === 'SETTLED') allClosedLoanCustIds.push(...ids);
  }

  const entry = {
    expiresAt: Date.now() + CUSTOMER_BUCKETS_CACHE_TTL_MS,
    activeLoansCount,
    closedLoansCount,
    liveOdCustIds,
    closedOdCustIds,
    badDebtCustIds,
    activeOnlyCustIds,
    allClosedLoanCustIds
  };
  if (useCache) {
    if (customerLoanBucketsCache.size >= 50) customerLoanBucketsCache.clear();
    customerLoanBucketsCache.set(branchKey, entry);
  }
  return entry;
}

const router = Router();

const normalizeKycValue = (val: any): string =>
  String(val || '').replace(/[\s-]/g, '').trim().toUpperCase();

const buildFlexibleKycRegex = (normalized: string): RegExp =>
  new RegExp(
    '^' + normalized.split('').map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\s-]*') + '$',
    'i'
  );

function buildCustomerDuplicateSpec(input: {
  aadharNumber?: any;
  smartCardNumber?: any;
  phone?: any;
  excludeId?: any;
}) {
  const conditions: any[] = [];
  const normAadhar = normalizeKycValue(input.aadharNumber);
  const normSmart = normalizeKycValue(input.smartCardNumber);
  const cleanPhone = String(input.phone || '').trim();
  const phoneDigits = cleanPhone.replace(/\D/g, '');
  const phoneKey = phoneDigits.length >= 10 ? phoneDigits.slice(-10) : '';

  if (normAadhar.length >= 4) {
    conditions.push({ aadharNumber: buildFlexibleKycRegex(normAadhar) });
  }
  if (normSmart.length >= 3) {
    conditions.push({ smartCardNumber: buildFlexibleKycRegex(normSmart) });
  }
  if (phoneKey) {
    conditions.push({ phone: new RegExp(phoneKey.split('').join('\\D*') + '$') });
  } else if (cleanPhone.length >= 8) {
    conditions.push({ phone: cleanPhone });
  }

  const query: any = conditions.length > 0 ? { $or: conditions } : null;
  if (query && input.excludeId && mongoose.Types.ObjectId.isValid(String(input.excludeId))) {
    query._id = { $ne: input.excludeId };
  }

  const detectMatch = (existing: any) => {
    if (normAadhar.length >= 4 && normalizeKycValue(existing?.aadharNumber) === normAadhar) {
      return { fieldName: 'Aadhaar Number', fieldLabel: 'Aadhaar Card', matchedValue: existing.aadharNumber };
    }
    if (normSmart.length >= 3 && normalizeKycValue(existing?.smartCardNumber) === normSmart) {
      return { fieldName: 'Smart Card', fieldLabel: 'Smart Card (Ration Card)', matchedValue: existing.smartCardNumber };
    }
    const existDigits = String(existing?.phone || '').replace(/\D/g, '');
    if (
      (phoneKey && existDigits.length >= 10 && existDigits.slice(-10) === phoneKey) ||
      (cleanPhone.length >= 8 && String(existing?.phone || '').trim() === cleanPhone)
    ) {
      return { fieldName: 'Phone Number', fieldLabel: 'Phone Number', matchedValue: existing.phone };
    }
    return { fieldName: 'KYC details', fieldLabel: 'KYC Number', matchedValue: '' };
  };

  return { query, normAadhar, normSmart, cleanPhone, detectMatch };
}

router.use(authenticate);
router.use(enforceBranchScope);

const isLoanActiveStatus = (status?: string) => status === 'ACTIVE' || status === 'OVERDUE' || status === 'LIVE_OD' || status === 'CLOSED_OD';

const LOAN_DISPLAY_PRIORITY: Record<string, number> = {
  LIVE_OD: 8,
  CLOSED_OD: 7,
  BAD_DEBT: 6,
  ACTIVE: 5,
  APPROVED: 4,
  VERIFIED: 4,
  PENDING_VERIFICATION: 3,
  SUBMITTED: 3,
  DISBURSED: 2,
  CLOSED: 1,
  SETTLED: 0
};

function getLoanPriorityScore(loan: any, preferredStatus?: string): number {
  if (!loan) return -1;
  if (preferredStatus && loan.status === preferredStatus) return 100;
  return LOAN_DISPLAY_PRIORITY[loan.status] ?? 1;
}

async function fetchBucketedCustomers(
  bucketQueries: any[],
  sortObj: any,
  skip: number,
  limit: number
): Promise<any[]> {
  const useNumericCollation = sortObj?.customerId !== undefined;
  if (skip === 0) {
    const results: any[] = [];
    let remaining = limit;
    for (let i = 0; i < bucketQueries.length && remaining > 0; i++) {
      const q = Customer.find(bucketQueries[i])
        .populate('branchId', 'name code')
        .populate('activeGroupId', 'name collectionDay groupCode staffId staffName monthlyScheduleType monthlyDayOfMonth monthlyWeekOrdinal monthlyWeekday')
        .sort(sortObj);
      if (useNumericCollation) q.collation({ locale: 'en_US', numericOrdering: true });
      const docs = await q.limit(remaining).lean();
      results.push(...docs);
      remaining -= docs.length;
    }
    return results;
  }

  const counts = await Promise.all(bucketQueries.map((q) => Customer.countDocuments(q)));
  const results: any[] = [];
  let offset = skip;
  let remaining = limit;

  for (let i = 0; i < bucketQueries.length && remaining > 0; i++) {
    const bucketCount = counts[i];
    if (offset >= bucketCount) {
      offset -= bucketCount;
      continue;
    }
    const q = Customer.find(bucketQueries[i])
      .populate('branchId', 'name code')
      .populate('activeGroupId', 'name collectionDay groupCode staffId staffName monthlyScheduleType monthlyDayOfMonth monthlyWeekOrdinal monthlyWeekday')
      .sort(sortObj);
    if (useNumericCollation) q.collation({ locale: 'en_US', numericOrdering: true });
    const docs = await q.skip(offset).limit(remaining).lean();
    results.push(...docs);
    remaining -= docs.length;
    offset = 0;
  }

  return results;
}

function formatExportCustomerLoanStatus(status?: string | null): string {
  const s = String(status || '').toUpperCase().trim();
  if (!s) return 'NO ACTIVE LOAN';
  if (s === 'ACTIVE') return 'ACTIVE LOAN';
  if (s === 'BAD_DEBT') return 'BAD DEBTS';
  if (s === 'LIVE_OD') return 'PENDING';
  if (s === 'CLOSED_OD') return 'OVERDUE';
  if (s === 'PENDING_VERIFICATION') return 'PENDING VERIFICATION';
  return s;
}

function formatMonthlySched(grp: any): string {
  if (!grp || String(grp.collectionDay || '').toUpperCase() !== 'MONTHLY') return '';
  if (grp.monthlyScheduleType === 'DATE_OF_MONTH' && grp.monthlyDayOfMonth) {
    const d = Number(grp.monthlyDayOfMonth);
    const mod100 = d % 100;
    const suf = (mod100 >= 11 && mod100 <= 13) ? 'th' : (d % 10 === 1 ? 'st' : d % 10 === 2 ? 'nd' : d % 10 === 3 ? 'rd' : 'th');
    return `${d}${suf} of Month`;
  }
  if (grp.monthlyScheduleType === 'DAY_OF_WEEK_PATTERN' && grp.monthlyWeekOrdinal && grp.monthlyWeekday) {
    const ordNames: Record<number, string> = { 1: '1st', 2: '2nd', 3: '3rd', 4: '4th', 5: 'Last' };
    return `${ordNames[Number(grp.monthlyWeekOrdinal)] || `${grp.monthlyWeekOrdinal}th`} ${grp.monthlyWeekday}`;
  }
  return '';
}

async function fetchScopedCustomersList(req: Request, forceAllLimit = false) {
  const { search, area, branchId, page = 1, limit = 50, sortBy = 'default', status, staffId, assignedStaffId, compact } = req.query;
  const isCompact = !forceAllLimit && (compact === 'true' || compact === '1');
  const targetBranchId = resolveScopedBranchId(req, branchId, 'customers');
  const baseQuery: any = {};
  const statusFilter = status && status !== 'ALL' ? String(status) : '';
  const staffFilter = (staffId && staffId !== 'ALL' ? String(staffId) : '') ||
    (assignedStaffId && assignedStaffId !== 'ALL' ? String(assignedStaffId) : '');

  const hasAreaFilter = Boolean(area && area !== 'ALL' && String(area).trim() !== '');
  if (hasAreaFilter) {
    baseQuery.area = area;
  }

  const hasSearchFilter = Boolean(search && String(search).trim() !== '');
  if (hasSearchFilter) {
    const trimmedSearch = String(search).trim();
    const escapedSearch = trimmedSearch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const searchRegex = new RegExp(escapedSearch, 'i');
    const custIdSearchRegex = buildCustomerIdSearchRegex(trimmedSearch);
    const orClauses: any[] = [
      { name: searchRegex },
      { phone: searchRegex },
      { customerId: custIdSearchRegex },
      { area: searchRegex },
      { spouseName: searchRegex },
      { nomineeName: searchRegex },
      { nomineePhone: searchRegex },
      { aadharNumber: searchRegex },
      { smartCardNumber: searchRegex },
      { voterIdNumber: searchRegex },
      { panNumber: searchRegex }
    ];
    const digitsOnly = trimmedSearch.replace(/\D/g, '');
    if (digitsOnly.length >= 4) {
      const spacedAadhar = new RegExp(digitsOnly.split('').join('[-\\s]*'), 'i');
      orClauses.push({ aadharNumber: spacedAadhar });
    }
    baseQuery.$or = orClauses;
  }

  const hasAnyFilter = hasAreaFilter || hasSearchFilter || Boolean(statusFilter) || Boolean(staffFilter);

  const p = forceAllLimit ? 1 : Math.max(1, parseInt(String(page)) || 1);
  let l = forceAllLimit
    ? 50000
    : (limit === 'all' || limit === 'ALL' || limit === '0' ? 5000 : (parseInt(String(limit)) || 50));
  if (l <= 0) l = 50;

  const sortStr = String(sortBy || 'default');
  let sortObj: any = { customerId: 1 };
  if (sortStr === 'id_desc') sortObj = { customerId: -1 };
  else if (sortStr === 'name_asc') sortObj = { name: 1 };
  else if (sortStr === 'name_desc') sortObj = { name: -1 };
  else if (sortStr === 'newest') sortObj = { createdAt: -1 };
  else if (sortStr === 'oldest') sortObj = { createdAt: 1 };

  const skip = (p - 1) * l;
  const useDefaultActiveFirst = !hasAnyFilter && sortStr === 'default';
  const useExplicitStatusSort = sortStr === 'status_asc' || sortStr === 'status_desc';
  const isConsolidated = !targetBranchId;

  const perBranchResults = await mapAcrossUserBranches(req, branchId, 'customers', async (branch) => {
    if (isCompact) {
      const compactQuery: any = { ...baseQuery };
      if (branch._id) compactQuery.branchId = branch._id;
      const compactCursor = Customer.find(compactQuery)
        .select('_id name customerId phone area address location activeGroupId branchId status spouseName guardianRelation nomineeName nomineePhone nomineeRelationship aadharNumber smartCardNumber voterIdNumber panNumber')
        .populate('activeGroupId', 'name collectionDay groupCode staffId staffName')
        .sort(sortObj);
      if (sortObj.customerId !== undefined) compactCursor.collation({ locale: 'en_US', numericOrdering: true });
      const [cTotal, cDocs] = await Promise.all([
        Customer.countDocuments(compactQuery),
        compactCursor
          .skip(isConsolidated ? 0 : skip)
          .limit(isConsolidated ? skip + l : l)
          .lean()
      ]);
      return {
        total: cTotal,
        activeCount: 0,
        closedCount: 0,
        activeBorrowersCount: 0,
        closedBorrowersCount: 0,
        activeLoansCount: 0,
        closedLoansCount: 0,
        customers: cDocs.map((c: any) => attachBranchRef(c, branch))
      };
    }

    const syncKey = String(branch._id || branch.code || 'PP');
    const now = Date.now();
    if (now - (customerOverdueSyncMap.get(syncKey) || 0) >= CUSTOMER_OD_SYNC_COOLDOWN_MS) {
      customerOverdueSyncMap.set(syncKey, now);
      if (process.env.NODE_ENV === 'test') {
        await syncTenantOverdueLoanStatuses(branch._id).catch(() => {});
      } else {
        void syncTenantOverdueLoanStatuses(branch._id).catch(() => {});
      }
    }

    const query: any = { ...baseQuery };
    const loanScopeQuery: any = {};
    if (branch._id) {
      query.branchId = branch._id;
      loanScopeQuery.branchId = branch._id;
    }

    if (hasSearchFilter && Array.isArray(query.$or)) {
      const sTrim = String(search).trim();
      const escaped = sTrim.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const gRx = new RegExp(escaped, 'i');
      const gCode = parseGroupCodeSearchNumber(sTrim);
      const matchedGrpIds = await Group.find({
        ...loanScopeQuery,
        $or: [{ name: gRx }, ...(gCode !== null ? [{ groupCode: gCode }] : [])]
      }).distinct('_id');
      if (matchedGrpIds.length > 0) {
        query.$or = [...query.$or, { activeGroupId: { $in: matchedGrpIds } }];
      }
    }

    if (staffFilter) {
      const staffGroupIds = await Group.find({ ...loanScopeQuery, staffId: staffFilter }).distinct('_id');
      const [loanCustIds, grpCustIds] = await Promise.all([
        Loan.distinct('customerId', {
          ...loanScopeQuery,
          $or: [
            { assignedStaffId: staffFilter },
            ...(staffGroupIds.length > 0 ? [{ groupId: { $in: staffGroupIds } }] : [])
          ]
        }),
        staffGroupIds.length > 0
          ? Customer.distinct('_id', { ...loanScopeQuery, activeGroupId: { $in: staffGroupIds } })
          : Promise.resolve([])
      ]);
      const allowedSet = new Set([...loanCustIds, ...grpCustIds].map((id: any) => String(id)));
      const allowedIds = Array.from(allowedSet).map((id) => new mongoose.Types.ObjectId(id));
      query._id = { $in: allowedIds };
    }

    if (statusFilter) {
      if (statusFilter === 'NO_LOAN') {
        const allLoanCustIds = await Loan.distinct('customerId', loanScopeQuery);
        const excluded = new Set(allLoanCustIds.map((id: any) => String(id)));
        if (query._id?.$in) {
          query._id = { $in: query._id.$in.filter((id: any) => !excluded.has(String(id))) };
        } else {
          query._id = { $nin: allLoanCustIds };
        }
      } else if (statusFilter === 'CLOSED' || statusFilter === 'SETTLED') {
        const [statusCustIds, liveCustIds] = await Promise.all([
          Loan.distinct('customerId', { ...loanScopeQuery, status: statusFilter }),
          Loan.distinct('customerId', { ...loanScopeQuery, status: { $in: ['ACTIVE', 'OVERDUE', 'LIVE_OD', 'CLOSED_OD', 'BAD_DEBT'] } })
        ]);
        const liveSet = new Set(liveCustIds.map((id: any) => String(id)));
        let matched = statusCustIds.filter((id: any) => !liveSet.has(String(id)));
        if (query._id?.$in) {
          const existingSet = new Set(query._id.$in.map((id: any) => String(id)));
          matched = matched.filter((id: any) => existingSet.has(String(id)));
        }
        query._id = { $in: matched };
      } else {
        let matched = await Loan.distinct('customerId', { ...loanScopeQuery, status: statusFilter });
        if (query._id?.$in) {
          const existingSet = new Set(query._id.$in.map((id: any) => String(id)));
          matched = matched.filter((id: any) => existingSet.has(String(id)));
        }
        query._id = { $in: matched };
      }
    }

    const needStatusBuckets = useDefaultActiveFirst || useExplicitStatusSort;
    const forceRefresh = req.headers['x-force-refresh'] === '1';
    const [
      total,
      activeCount,
      closedCount,
      loanBuckets
    ] = await Promise.all([
      Customer.countDocuments(query),
      Customer.countDocuments({ ...query, status: 'ACTIVE' }),
      Customer.countDocuments({ ...query, status: { $in: ['CLOSED', 'SETTLED', 'INACTIVE'] } }),
      getBranchCustomerLoanBuckets(syncKey, loanScopeQuery, forceRefresh)
    ]);
    const {
      activeLoansCount,
      closedLoansCount,
      liveOdCustIds,
      closedOdCustIds,
      badDebtCustIds,
      activeOnlyCustIds,
      allClosedLoanCustIds
    } = loanBuckets;

    const branchSkip = isConsolidated ? 0 : skip;
    const branchLimit = isConsolidated ? skip + l : l;

    let customers: any[];
    const liveOdSet = new Set(liveOdCustIds.map((id: any) => String(id)));
    const closedOdSet = new Set(closedOdCustIds.map((id: any) => String(id)));
    const badDebtSet = new Set(badDebtCustIds.map((id: any) => String(id)));
    const activeOnlySet = new Set(activeOnlyCustIds.map((id: any) => String(id)));
    const allLiveCustIds = Array.from(new Set([...liveOdSet, ...closedOdSet, ...badDebtSet, ...activeOnlySet])).map(
      (id) => new mongoose.Types.ObjectId(id)
    );
    const closedOnlyCustIds = allClosedLoanCustIds.filter(
      (id: any) => !liveOdSet.has(String(id)) && !closedOdSet.has(String(id)) && !badDebtSet.has(String(id)) && !activeOnlySet.has(String(id))
    );
    let closedIdSet = new Set<string>(closedOnlyCustIds.map((id: any) => String(id)));

    const combineBucketQuery = (bucketIdFilter: any) => {
      if (!query._id) {
        return { ...query, _id: bucketIdFilter };
      }
      const { _id: existingIdFilter, ...rest } = query;
      return {
        ...rest,
        $and: [...(rest.$and || []), { _id: existingIdFilter }, { _id: bucketIdFilter }]
      };
    };

    const [activeBorrowersCount, closedBorrowersCount] = await Promise.all([
      Customer.countDocuments(combineBucketQuery({ $in: allLiveCustIds })),
      Customer.countDocuments(combineBucketQuery({ $in: closedOnlyCustIds }))
    ]);

    if (needStatusBuckets) {
      if (sortStr === 'status_desc') {
        customers = await fetchBucketedCustomers(
          [
            combineBucketQuery({ $in: closedOnlyCustIds }),
            combineBucketQuery({ $in: allLiveCustIds }),
            combineBucketQuery({ $nin: [...allLiveCustIds, ...closedOnlyCustIds] })
          ],
          { customerId: 1 },
          branchSkip,
          branchLimit
        );
      } else {
        // Priority: LIVE_OD -> CLOSED_OD -> BAD_DEBT -> ACTIVE -> CLOSED/No Loan
        const b1 = liveOdCustIds;
        const b2 = closedOdCustIds.filter((id: any) => !liveOdSet.has(String(id)));
        const b3 = badDebtCustIds.filter((id: any) => !liveOdSet.has(String(id)) && !closedOdSet.has(String(id)));
        const b4 = activeOnlyCustIds.filter(
          (id: any) => !liveOdSet.has(String(id)) && !closedOdSet.has(String(id)) && !badDebtSet.has(String(id))
        );
        customers = await fetchBucketedCustomers(
          [
            combineBucketQuery({ $in: b1 }),
            combineBucketQuery({ $in: b2 }),
            combineBucketQuery({ $in: b3 }),
            combineBucketQuery({ $in: b4 }),
            combineBucketQuery({ $nin: allLiveCustIds })
          ],
          { customerId: 1 },
          branchSkip,
          branchLimit
        );
      }
    } else {
      const custCursor = Customer.find(query)
        .populate('branchId', 'name code')
        .populate('activeGroupId', 'name collectionDay groupCode staffId staffName monthlyScheduleType monthlyDayOfMonth monthlyWeekOrdinal monthlyWeekday')
        .sort(sortObj);
      if (sortObj.customerId !== undefined) custCursor.collation({ locale: 'en_US', numericOrdering: true });
      customers = await custCursor
        .skip(branchSkip)
        .limit(branchLimit)
        .lean();
    }

    const customerIds = customers.map(c => c._id);
    const loans = customerIds.length > 0
      ? await Loan.find({ customerId: { $in: customerIds } })
          .select('customerId loanNumber loanAccountNumber cycle cycleNumber status principal totalPayable totalReceivable amountPaid totalPaid outstandingTotal productType productTier groupId assignedStaffId assignedStaffName disbursedDate createdAt nomineeName nomineePhone')
          .populate('assignedStaffId', 'name')
          .populate('groupId', 'name collectionDay groupCode staffId staffName monthlyScheduleType monthlyDayOfMonth monthlyWeekOrdinal monthlyWeekday')
          .lean()
      : [];

    const loanMap = new Map<string, any>();
    for (const loan of loans) {
      const key = String(loan.customerId);
      const existing = loanMap.get(key);
      const newScore = getLoanPriorityScore(loan, statusFilter);
      const curScore = existing ? getLoanPriorityScore(existing, statusFilter) : -1;
      if (
        !existing ||
        newScore > curScore ||
        (newScore === curScore &&
          new Date(loan.disbursedDate || loan.createdAt || 0).getTime() >
            new Date(existing.disbursedDate || existing.createdAt || 0).getTime())
      ) {
        loanMap.set(key, loan);
      }
    }

    const enhanced = customers.map(c => {
      const doc: any = attachBranchRef(c, branch);
      const latestLoan = loanMap.get(String(c._id)) || null;
      doc.loan = latestLoan;
      if (!doc.activeGroupId && latestLoan?.groupId) {
        doc.activeGroupId = latestLoan.groupId;
      }
      doc.staffName =
        latestLoan?.assignedStaffId?.name ||
        latestLoan?.assignedStaffName ||
        (doc.activeGroupId as any)?.staffName ||
        '';
      const cid = String(c._id);
      if (sortStr === 'status_desc') {
        doc._bucketRank = closedIdSet.has(cid) ? 0 : (liveOdSet.has(cid) || closedOdSet.has(cid) || badDebtSet.has(cid) || activeOnlySet.has(cid) ? 1 : 2);
      } else if (useDefaultActiveFirst || sortStr === 'status_asc') {
        doc._bucketRank = liveOdSet.has(cid)
          ? 0
          : closedOdSet.has(cid)
          ? 1
          : badDebtSet.has(cid)
          ? 2
          : activeOnlySet.has(cid)
          ? 3
          : 4;
      }
      return doc;
    });

    return {
      total,
      activeCount,
      closedCount,
      activeBorrowersCount,
      closedBorrowersCount,
      activeLoansCount,
      closedLoansCount,
      customers: enhanced
    };
  });

  const total = perBranchResults.reduce((s, r) => s + r.total, 0);
  const activeCount = perBranchResults.reduce((s, r) => s + r.activeCount, 0);
  const closedCount = perBranchResults.reduce((s, r) => s + r.closedCount, 0);
  const activeBorrowersCount = perBranchResults.reduce((s, r) => s + r.activeBorrowersCount, 0);
  const closedBorrowersCount = perBranchResults.reduce((s, r) => s + r.closedBorrowersCount, 0);
  const activeLoansCount = perBranchResults.reduce((s, r) => s + r.activeLoansCount, 0);
  const closedLoansCount = perBranchResults.reduce((s, r) => s + r.closedLoansCount, 0);

  let mergedCustomers = perBranchResults.flatMap(r => r.customers);
  if (perBranchResults.length > 1) {
    mergedCustomers.sort((a: any, b: any) => {
      if (useDefaultActiveFirst || useExplicitStatusSort) {
        const rankDiff = (a._bucketRank ?? 9) - (b._bucketRank ?? 9);
        if (rankDiff !== 0) return rankDiff;
        return String(a.customerId || '').localeCompare(String(b.customerId || ''), undefined, { numeric: true });
      }
      if (sortStr === 'id_desc') return String(b.customerId || '').localeCompare(String(a.customerId || ''), undefined, { numeric: true });
      if (sortStr === 'name_asc') return String(a.name || '').localeCompare(String(b.name || ''), undefined, { numeric: true });
      if (sortStr === 'name_desc') return String(b.name || '').localeCompare(String(a.name || ''), undefined, { numeric: true });
      if (sortStr === 'newest') return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
      if (sortStr === 'oldest') return new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime();
      return String(a.customerId || '').localeCompare(String(b.customerId || ''), undefined, { numeric: true });
    });
    if (!forceAllLimit) {
      mergedCustomers = mergedCustomers.slice(skip, skip + l);
    }
  }

  const enhancedCustomers = mergedCustomers.map(({ _bucketRank, ...rest }) => rest);

  return {
    customers: enhancedCustomers,
    counts: {
      total,
      active: activeCount,
      closed: closedCount,
      activeBorrowersCount,
      closedBorrowersCount,
      activeLoansCount,
      closedLoansCount
    },
    pagination: {
      page: p,
      limit: l,
      total,
      pages: Math.ceil(total / l)
    }
  };
}

router.get('/', requirePagePermission('customers', 'VIEW'), async (req: Request, res: Response) => {
  try {
    const result = await fetchScopedCustomersList(req, false);
    res.json({
      success: true,
      ...result
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// GET /api/customers/export - Export Customer Directory to Excel (Requires EDIT permission on 'customers')
router.get('/export', requirePagePermission('customers', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const result = await fetchScopedCustomersList(req, true);
    let rows = result.customers;

    const sortCol = String(req.query.sortCol || '');
    const sortDir = String(req.query.sortDir || 'asc') === 'desc' ? 'desc' : 'asc';
    if (sortCol && ['phone', 'nomineePhone', 'area', 'group'].includes(sortCol)) {
      const getNumId = (id?: string) => parseInt((id || '').replace(/\D/g, ''), 10) || 0;
      rows = [...rows].sort((a: any, b: any) => {
        let valA = '';
        let valB = '';
        if (sortCol === 'phone') {
          valA = a.phone || '';
          valB = b.phone || '';
        } else if (sortCol === 'nomineePhone') {
          valA = a.nomineePhone || '';
          valB = b.nomineePhone || '';
        } else if (sortCol === 'area') {
          valA = a.area || '';
          valB = b.area || '';
        } else if (sortCol === 'group') {
          valA = a.activeGroupId?.name || '';
          valB = b.activeGroupId?.name || '';
        }
        const cmp = valA.localeCompare(valB);
        if (cmp !== 0) return sortDir === 'asc' ? cmp : -cmp;
        return getNumId(a.customerId) - getNumId(b.customerId);
      });
    }

    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Customers', { views: [{ state: 'frozen', ySplit: 1 }] });
    sheet.columns = [
      { header: 'S.No', key: 'sno', width: 8 },
      { header: 'Customer ID', key: 'customerId', width: 20 },
      { header: 'Customer Name', key: 'name', width: 24 },
      { header: 'Phone', key: 'phone', width: 15 },
      { header: 'Guardian / Spouse / Father', key: 'guardian', width: 26 },
      { header: 'Nominee Name', key: 'nomineeName', width: 22 },
      { header: 'Nominee Relation', key: 'nomineeRelationship', width: 16 },
      { header: 'Nominee Phone', key: 'nomineePhone', width: 15 },
      { header: 'Area / Village', key: 'area', width: 20 },
      { header: 'Residential Address', key: 'address', width: 30 },
      { header: 'Smart Card #', key: 'smartCardNumber', width: 18 },
      { header: 'Aadhaar #', key: 'aadharNumber', width: 18 },
      { header: 'Voter ID #', key: 'voterIdNumber', width: 16 },
      { header: 'PAN #', key: 'panNumber', width: 14 },
      { header: 'Branch', key: 'branch', width: 18 },
      { header: 'Assigned Group', key: 'group', width: 26 },
      { header: 'Group Code / Type', key: 'groupCodeTag', width: 16 },
      { header: 'Route Day', key: 'routeDay', width: 14 },
      { header: 'Monthly Schedule', key: 'monthlySchedule', width: 18 },
      { header: 'Assigned Staff', key: 'staffName', width: 20 },
      { header: 'Latest Loan Account', key: 'loanNumber', width: 18 },
      { header: 'Cycle', key: 'cycle', width: 9 },
      { header: 'Loan Status', key: 'loanStatus', width: 18 },
      { header: 'Disbursed Date (IST)', key: 'disbursedDate', width: 16 },
      { header: 'Principal (₹)', key: 'principal', width: 14 },
      { header: 'Total Payable (₹)', key: 'totalPayable', width: 16 },
      { header: 'Total Paid (₹)', key: 'totalPaid', width: 15 },
      { header: 'Loan Balance (₹)', key: 'balance', width: 16 },
      { header: 'Eligibility / Notes', key: 'notes', width: 28 },
      { header: 'Created Date (IST)', key: 'createdDate', width: 16 },
      { header: 'Account Status', key: 'accountStatus', width: 14 }
    ];

    const headerRow = sheet.getRow(1);
    headerRow.height = 24;
    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } };
    headerRow.alignment = { vertical: 'middle', horizontal: 'center' };

    let totalPrinSum = 0;
    let totalPayableSum = 0;
    let totalPaidSum = 0;
    let totalBalanceSum = 0;

    rows.forEach((c: any, idx: number) => {
      const loan = c.loan;
      const guardian = [c.guardianRelation, c.spouseName].filter(Boolean).join(' ').trim();
      const totalPayable = Number(loan?.totalPayable ?? loan?.totalReceivable ?? 0);
      const totalPaid = Number(loan?.totalPaid ?? loan?.amountPaid ?? 0);
      const computedBal = Math.max(0, totalPayable - totalPaid);
      const balance = loan
        ? Number(loan.outstandingTotal ?? (['CLOSED', 'SETTLED'].includes(String(loan.status || '')) ? 0 : computedBal))
        : 0;
      const prin = loan ? Number(loan.principal || 0) : 0;
      const grp = c.activeGroupId;
      const grpCode = grp?.groupCode;
      const isBl = grpCode !== undefined && grpCode !== null && Number(grpCode) >= 90000;
      const shortGrpCode = formatShortGroupCode(grpCode);
      const groupCodeTag = shortGrpCode ? `${isBl ? 'BL • ' : ''}${shortGrpCode}` : '';
      const cycleNum = loan?.cycleNumber ?? loan?.cycle ?? '';
      const loanSt = String(loan?.status || '').toUpperCase();
      const noteParts: string[] = [];
      if (['CLOSED', 'SETTLED'].includes(loanSt)) {
        noteParts.push(c.noReloan ? `No Reloan${c.noReloanReason ? `: ${c.noReloanReason}` : ''}` : 'Eligible for Reloan');
      } else if (c.noReloan) {
        noteParts.push(`No Reloan${c.noReloanReason ? `: ${c.noReloanReason}` : ''}`);
      }
      if (c.notes) noteParts.push(String(c.notes));

      totalPrinSum += prin;
      totalPayableSum += totalPayable;
      totalPaidSum += totalPaid;
      totalBalanceSum += balance;

      const added = sheet.addRow({
        sno: idx + 1,
        customerId: formatShortCustomerId(c.customerId) || '',
        name: c.name || '',
        phone: c.phone || 'No phone',
        guardian: guardian || '',
        nomineeName: c.nomineeName || loan?.nomineeName || '',
        nomineeRelationship: c.nomineeRelationship || '',
        nomineePhone: c.nomineePhone || loan?.nomineePhone || '',
        area: c.area || '',
        address: c.address || '',
        smartCardNumber: c.smartCardNumber || '',
        aadharNumber: c.aadharNumber || '',
        voterIdNumber: c.voterIdNumber || '',
        panNumber: c.panNumber || '',
        branch: c.branchId?.name || c.branchId?.code || '',
        group: grp?.name || '',
        groupCodeTag,
        routeDay: grp?.collectionDay || '',
        monthlySchedule: formatMonthlySched(grp),
        staffName: c.staffName || '',
        loanNumber: formatShortLoanNumber(loan?.loanNumber || loan?.loanAccountNumber || ''),
        cycle: cycleNum ? `C${cycleNum}` : '',
        loanStatus: formatExportCustomerLoanStatus(loan?.status),
        disbursedDate: loan?.disbursedDate ? formatIstDmy(loan.disbursedDate) : '',
        principal: prin,
        totalPayable,
        totalPaid,
        balance,
        notes: noteParts.join(' | '),
        createdDate: c.createdAt ? formatIstDmy(c.createdAt) : '',
        accountStatus: c.status || 'ACTIVE'
      });
      ['principal', 'totalPayable', 'totalPaid', 'balance'].forEach((k) => {
        added.getCell(k).numFmt = '₹#,##0';
      });
    });

    const totalRow = sheet.addRow({
      sno: 'TOTAL',
      customerId: `${rows.length} Customers`,
      principal: totalPrinSum,
      totalPayable: totalPayableSum,
      totalPaid: totalPaidSum,
      balance: totalBalanceSum
    });
    totalRow.font = { bold: true };
    totalRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFDF8ED' } };
    ['principal', 'totalPayable', 'totalPaid', 'balance'].forEach((k) => {
      totalRow.getCell(k).numFmt = '₹#,##0';
    });

    const kpiSheet = workbook.addWorksheet('KPI Summary');
    kpiSheet.columns = [{ width: 32 }, { width: 28 }];
    kpiSheet.addRow(['Customer Directory Summary', `Exported: ${formatIstDateTime(new Date())}`]).font = { bold: true, size: 12 };
    const counts = (result as any).counts || {};
    kpiSheet.addRow(['Total Customers (Matching Filter)', rows.length]);
    kpiSheet.addRow(['Total Master Registry', counts.total ?? rows.length]);
    kpiSheet.addRow(['Active Customers', counts.activeBorrowersCount ?? counts.activeLoansCount ?? 0]);
    kpiSheet.addRow(['Active Loan Cycles', counts.activeLoansCount ?? 0]);
    kpiSheet.addRow(['Settled / Closed Customers', counts.closedBorrowersCount ?? counts.closed ?? 0]);
    kpiSheet.addRow(['Closed Loan Cycles', counts.closedLoansCount ?? 0]);
    kpiSheet.addRow(['Listed Principal Total (₹)', totalPrinSum]).getCell(2).numFmt = '₹#,##0';
    kpiSheet.addRow(['Listed Payable Total (₹)', totalPayableSum]).getCell(2).numFmt = '₹#,##0';
    kpiSheet.addRow(['Listed Paid Total (₹)', totalPaidSum]).getCell(2).numFmt = '₹#,##0';
    kpiSheet.addRow(['Listed Balance Total (₹)', totalBalanceSum]).getCell(2).numFmt = '₹#,##0';

    const todayStr = getIstTodayDateKey();
    const filename = `Customers_Directory_${todayStr}.xlsx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    await workbook.xlsx.write(res);
    res.end();
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// GET /api/customers/check-duplicate - Real-time duplicate entry detector for KYC and contact numbers
const requireDuplicateCheckView = (req: Request, res: Response, next: () => void) => {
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
  const hasAccess = ['customers', 'enquiries', 'loans'].some((key) =>
    hasMinPermission(getUserPagePermission(req.user, key, targetBranchId), 'VIEW')
  );
  if (hasAccess) {
    next();
    return;
  }
  res.status(403).json({
    success: false,
    message: "Forbidden: Requires at least VIEW permission on 'customers', 'enquiries', or 'loans'"
  });
};

router.get('/check-duplicate', requireDuplicateCheckView, async (req: Request, res: Response) => {
  try {
    const {
      aadharNumber,
      smartCardNumber,
      phone,
      excludeId
    } = req.query;

    const { query, detectMatch } = buildCustomerDuplicateSpec({
      aadharNumber,
      smartCardNumber,
      phone,
      excludeId
    });

    if (!query) {
      res.json({ success: true, exists: false });
      return;
    }

    const dupLocated = await findTenantForId(() => Customer.findOne(query).lean());
    const existingCustomer: any = dupLocated?.doc || null;

    if (!existingCustomer) {
      res.json({ success: true, exists: false });
      return;
    }

    const dupBranch = existingCustomer.branchId
      ? await withPrimary(() => Branch.findById(existingCustomer.branchId).select('name code').lean()).catch(() => null)
      : null;

    const { fieldLabel: matchedField, matchedValue } = detectMatch(existingCustomer);

    res.json({
      success: true,
      exists: true,
      matchedField,
      matchedValue,
      customer: {
        _id: existingCustomer._id,
        customerId: existingCustomer.customerId,
        name: existingCustomer.name,
        phone: existingCustomer.phone,
        area: existingCustomer.area,
        branchName: dupBranch?.name || existingCustomer.area || '',
        aadharNumber: existingCustomer.aadharNumber,
        voterIdNumber: existingCustomer.voterIdNumber,
        smartCardNumber: existingCustomer.smartCardNumber,
        panNumber: existingCustomer.panNumber,
        spouseName: existingCustomer.spouseName,
        nomineeName: existingCustomer.nomineeName,
        nomineePhone: existingCustomer.nomineePhone,
        nomineeRelationship: existingCustomer.nomineeRelationship
      }
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.get('/:id', requirePagePermission('customers', 'VIEW'), async (req: Request, res: Response) => {
  try {
    const located = await findTenantForId<any>(() =>
      Customer.findById(req.params.id).populate('activeGroupId').lean()
    );

    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'Customer not found' });
      return;
    }

    const customer: any = located.doc;
    const rawBranchId = (customer.branchId as any)?._id || customer.branchId;

    // Branch authorization check
    if (!assertBranchActionPermission(req, res, 'customers', 'VIEW', rawBranchId)) return;

    const custBranchCode = located.tenant;
    const [branchObj, { loans, activeLoan, installments, payments, followUps }] = await Promise.all([
      rawBranchId
        ? withPrimary(() => Branch.findById(rawBranchId).select('_id name code').lean()).catch(() => null)
        : Promise.resolve(null),
      withTenant(custBranchCode, async () => {
        const [lList, fUps] = await Promise.all([
          Loan.find({ customerId: customer!._id })
            .populate('groupId', 'name collectionDay monthlyScheduleType monthlyDayOfMonth monthlyWeekOrdinal monthlyWeekday')
            .sort({ createdAt: -1 })
            .lean(),
          FollowUp.find({ customerId: customer!._id }).sort({ createdAt: -1 }).lean()
        ]);

        const aLoan = lList.find(l => isLoanActiveStatus(l.status)) || lList[0];
        let insts: any[] = [];
        let pymts: any[] = [];

        if (aLoan) {
          const [fetchedInsts, rawPymts] = await Promise.all([
            Installment.find({ loanId: aLoan._id }).sort({ installmentNumber: 1 }).lean(),
            Payment.find({ loanId: aLoan._id, isReversed: false })
              .populate('collectorId', 'name')
              .sort({ paymentDate: -1 })
              .lean()
          ]);
          insts = fetchedInsts;
          pymts = mergeLedgerReceipts(aLoan, insts, rawPymts);
        }

        return { loans: lList, activeLoan: aLoan, installments: insts, payments: pymts, followUps: fUps };
      })
    ]);

    const customerResponse: any = customer.toObject ? customer.toObject() : { ...customer };
    if (branchObj) customerResponse.branchId = branchObj;

    res.json({
      success: true,
      customer: customerResponse,
      loans,
      activeLoan,
      installments,
      payments,
      followUps
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.post('/', requirePagePermission('customers', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const {
      name,
      phone,
      nomineePhone,
      address,
      area,
      activeGroupId,
      notes,
      smartCardNumber,
      aadharNumber,
      voterIdNumber,
      panNumber,
      guardianRelation,
      spouseName,
      nomineeName,
      nomineeRelationship,
      location
    } = req.body;

    const parsedLocation = parseGeoLocation(location);
    if (parsedLocation === 'INVALID') {
      res.status(400).json({ success: false, message: 'Invalid location coordinates. Enter valid latitude, longitude (e.g. 10.6589, 77.0087).' });
      return;
    }

    const trimmedName = String(name || '').trim();
    if (!trimmedName) {
      res.status(400).json({ success: false, message: 'Customer name is required' });
      return;
    }
    const phoneCheck = validatePhone10(phone, { fieldLabel: 'Phone number' });
    if (!phoneCheck.ok) {
      res.status(400).json({ success: false, message: phoneCheck.message });
      return;
    }
    const nomineePhoneCheck = validatePhone10(nomineePhone, { fieldLabel: 'Nominee phone number' });
    if (!nomineePhoneCheck.ok) {
      res.status(400).json({ success: false, message: nomineePhoneCheck.message });
      return;
    }
    const aadharCheck = validateAadhaar12(aadharNumber);
    if (!aadharCheck.ok) {
      res.status(400).json({ success: false, message: aadharCheck.message });
      return;
    }
    const smartCardCheck = validateSmartCard12(smartCardNumber);
    if (!smartCardCheck.ok) {
      res.status(400).json({ success: false, message: smartCardCheck.message });
      return;
    }
    const panCheck = validatePan10(panNumber);
    if (!panCheck.ok) {
      res.status(400).json({ success: false, message: panCheck.message });
      return;
    }
    const voterCheck = validateVoterId(voterIdNumber);
    if (!voterCheck.ok) {
      res.status(400).json({ success: false, message: voterCheck.message });
      return;
    }
    const cleanPhoneRaw = phoneCheck.value;

    // Duplicate check on KYC (Aadhaar / Smart Card) & Phone
    const { query: dupQuery, normAadhar, detectMatch } = buildCustomerDuplicateSpec({
      aadharNumber,
      smartCardNumber,
      phone: cleanPhoneRaw
    });

    if (dupQuery) {
      const existing = await Customer.findOne(dupQuery).populate('branchId', 'name').lean();
      if (existing) {
        const { fieldName } = detectMatch(existing);
        res.status(400).json({
          success: false,
          message: `Customer already exists with this ${fieldName}: ${existing.name} (${existing.customerId}) in ${(existing.branchId as any)?.name || existing.area || 'system'}`
        });
        return;
      }
    }

    const reqTarget = getRequestTargetBranchId(req);
    const branchId = (reqTarget && reqTarget !== 'ALL' ? reqTarget : '') || req.user?.branchId;
    if (!branchId) {
      res.status(400).json({ success: false, message: 'Branch ID is required' });
      return;
    }
    if (!assertBranchActionPermission(req, res, 'customers', 'EDIT', branchId)) return;

    const branch = await withPrimary(() => Branch.findById(branchId));
    const customerId = await getNextCustomerId(branch?.code || 'PP');

    const customer = await Customer.create({
      customerId,
      name: trimmedName,
      phone: cleanPhoneRaw,
      nomineePhone: nomineePhoneCheck.value,
      address: address ? String(address).trim() : '',
      area: area ? String(area).trim() : '',
      ...(parsedLocation ? { location: { lat: parsedLocation.lat, lng: parsedLocation.lng, updatedAt: new Date() } } : {}),
      branchId,
      activeGroupId: activeGroupId || null,
      notes: notes || '',
      smartCardNumber: smartCardCheck.value,
      aadharNumber: aadharCheck.value || normAadhar,
      voterIdNumber: voterIdNumber ? String(voterIdNumber).trim().toUpperCase() : '',
      panNumber: panCheck.value,
      guardianRelation: normalizeGuardianRelation(guardianRelation),
      spouseName: spouseName ? String(spouseName).trim() : '',
      nomineeName: nomineeName ? String(nomineeName).trim() : '',
      nomineeRelationship: nomineeRelationship ? String(nomineeRelationship).trim() : '',
      status: 'ACTIVE'
    });

    invalidateDashboardCache(customer.branchId, undefined, { slices: ['portfolio'] });
    res.status(201).json({ success: true, customer });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.put('/:id', requirePagePermission('customers', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const located = await findTenantForId<any>(() => Customer.findById(req.params.id));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'Customer not found' });
      return;
    }
    const customer: any = located.doc;

    if (!assertBranchActionPermission(req, res, 'customers', 'EDIT', customer.branchId)) return;

    const updated = await withTenant(located.tenant, async () => {
      const {
        name,
        phone,
        guardianRelation,
        spouseName,
        nomineeName,
        nomineeRelationship,
        nomineePhone,
        address,
        area,
        smartCardNumber,
        aadharNumber,
        voterIdNumber,
        panNumber,
        activeGroupId,
        status,
        notes,
        location
      } = req.body;

      const parsedLocation = parseGeoLocation(location);
      if (parsedLocation === 'INVALID') {
        return { errorStatus: 400, errorMessage: 'Invalid location coordinates. Enter valid latitude, longitude (e.g. 10.6589, 77.0087).' };
      }

      if (name !== undefined && !String(name || '').trim()) {
        return { errorStatus: 400, errorMessage: 'Customer name cannot be empty' };
      }
      let nextPhone = customer.phone;
      if (phone !== undefined) {
        const phoneCheck = validatePhone10(phone, { fieldLabel: 'Phone number', existingValue: customer.phone });
        if (!phoneCheck.ok) return { errorStatus: 400, errorMessage: phoneCheck.message };
        nextPhone = phoneCheck.value;
      }
      let nextNomineePhone = customer.nomineePhone;
      if (nomineePhone !== undefined) {
        const nomCheck = validatePhone10(nomineePhone, {
          fieldLabel: 'Nominee phone number',
          existingValue: customer.nomineePhone
        });
        if (!nomCheck.ok) return { errorStatus: 400, errorMessage: nomCheck.message };
        nextNomineePhone = nomCheck.value;
      }
      let nextAadhaar = customer.aadharNumber;
      if (aadharNumber !== undefined) {
        const aadharCheck = validateAadhaar12(aadharNumber, { existingValue: customer.aadharNumber });
        if (!aadharCheck.ok) return { errorStatus: 400, errorMessage: aadharCheck.message };
        nextAadhaar = aadharCheck.value;
      }
      let nextSmartCard = customer.smartCardNumber;
      if (smartCardNumber !== undefined) {
        const scCheck = validateSmartCard12(smartCardNumber, { existingValue: customer.smartCardNumber });
        if (!scCheck.ok) return { errorStatus: 400, errorMessage: scCheck.message };
        nextSmartCard = scCheck.value;
      }
      let nextPan = customer.panNumber;
      if (panNumber !== undefined) {
        const panCheck = validatePan10(panNumber, { existingValue: customer.panNumber });
        if (!panCheck.ok) return { errorStatus: 400, errorMessage: panCheck.message };
        nextPan = panCheck.value;
      }
      if (voterIdNumber !== undefined) {
        const voterCheck = validateVoterId(voterIdNumber, { existingValue: customer.voterIdNumber });
        if (!voterCheck.ok) return { errorStatus: 400, errorMessage: voterCheck.message };
      }

      // Duplicate check on KYC (Aadhaar / Smart Card) & Phone excluding current customer
      const { query: dupQuery, normAadhar, detectMatch } = buildCustomerDuplicateSpec({
        aadharNumber,
        smartCardNumber,
        phone,
        excludeId: req.params.id
      });

      if (dupQuery) {
        const existing = await Customer.findOne(dupQuery).lean();
        if (existing) {
          const { fieldName } = detectMatch(existing);
          return {
            errorStatus: 400,
            errorMessage: `Cannot update: ${fieldName} already belongs to another customer: ${existing.name} (${existing.customerId})`
          };
        }
      }

      const oldGroupId = customer.activeGroupId ? String(customer.activeGroupId) : null;
      let customerIdChanged = false;
      if (req.body?.customerId !== undefined) {
        const cidRes = await updateCustomerIdAndSyncLoans(customer, req.body.customerId);
        if (cidRes.errorStatus) {
          return { errorStatus: cidRes.errorStatus, errorMessage: cidRes.errorMessage };
        }
        customerIdChanged = cidRes.changed;
      }
      if (name !== undefined) customer.name = String(name).trim();
      if (phone !== undefined) customer.phone = nextPhone;
      if (guardianRelation !== undefined) customer.guardianRelation = normalizeGuardianRelation(guardianRelation);
      if (spouseName !== undefined) customer.spouseName = String(spouseName).trim();
      if (nomineeName !== undefined) customer.nomineeName = String(nomineeName).trim();
      if (nomineeRelationship !== undefined) customer.nomineeRelationship = String(nomineeRelationship).trim();
      if (nomineePhone !== undefined) customer.nomineePhone = nextNomineePhone;
      if (address !== undefined) customer.address = String(address).trim();
      if (area !== undefined) customer.area = String(area).trim();
      if (parsedLocation !== undefined) {
        customer.location = parsedLocation
          ? { lat: parsedLocation.lat, lng: parsedLocation.lng, updatedAt: new Date() }
          : null;
      }
      if (smartCardNumber !== undefined) customer.smartCardNumber = nextSmartCard;
      if (aadharNumber !== undefined) customer.aadharNumber = nextAadhaar || normAadhar;
      if (voterIdNumber !== undefined) customer.voterIdNumber = String(voterIdNumber).trim().toUpperCase();
      if (panNumber !== undefined) customer.panNumber = nextPan;
      if (activeGroupId !== undefined) customer.activeGroupId = activeGroupId || null;
      if (status) customer.status = status;
      if (notes !== undefined) customer.notes = notes;

      await customer.save();

      // Sync denormalized customer fields onto existing Loan documents
      const loanSync: any = {};
      if (name) loanSync.customerName = customer.name;
      if (phone !== undefined) loanSync.customerPhone = customer.phone;
      if (guardianRelation !== undefined) loanSync.guardianRelation = customer.guardianRelation;
      if (spouseName !== undefined) loanSync.spouseName = customer.spouseName;
      if (nomineeName !== undefined) loanSync.nomineeName = customer.nomineeName;
      if (nomineePhone !== undefined) loanSync.nomineePhone = customer.nomineePhone;
      if (area !== undefined) loanSync.area = customer.area;
      if (Object.keys(loanSync).length > 0) {
        await Loan.updateMany({ customerId: customer._id }, { $set: loanSync });
      }

      // Sync Group head fields if this customer is a group head
      const headSync: any = {};
      if (name) headSync.headName = customer.name;
      if (phone !== undefined) headSync.headPhone = customer.phone;
      if (Object.keys(headSync).length > 0) {
        await Group.updateMany({ headCustomerId: customer._id }, { $set: headSync });
      }

      // Refresh Group.totalMembers if activeGroupId changed
      const newGroupId = customer.activeGroupId ? String(customer.activeGroupId) : null;
      if (activeGroupId !== undefined && newGroupId !== oldGroupId) {
        for (const gid of [oldGroupId, newGroupId].filter(Boolean) as string[]) {
          const cnt = await Customer.countDocuments({ activeGroupId: gid });
          await Group.findByIdAndUpdate(gid, { totalMembers: cnt });
        }
      }

      invalidateDashboardCache(customer.branchId, undefined, {
        slices: customerIdChanged ? ['portfolio', 'todayRoute'] : ['portfolio']
      });
      return { customer };
    });

    if ((updated as any).errorStatus) {
      res.status((updated as any).errorStatus).json({ success: false, message: (updated as any).errorMessage });
      return;
    }

    res.json({ success: true, customer: (updated as any).customer, message: 'Customer profile updated successfully' });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Delete customer (Requires DELETE permission on 'customers')
router.delete('/:id', requirePagePermission('customers', 'DELETE'), async (req: Request, res: Response) => {
  try {
    const located = await findTenantForId<any>(() => Customer.findById(req.params.id));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'Customer not found' });
      return;
    }
    const customer: any = located.doc;
    if (!assertBranchActionPermission(req, res, 'customers', 'DELETE', customer.branchId)) return;

    const delRes = await withTenant(located.tenant, async () => {
      const hasLoans = await Loan.exists({ customerId: customer._id });
      if (hasLoans) {
        return { blocked: true };
      }

      await FollowUp.deleteMany({ customerId: customer._id });
      await Group.updateMany(
        { headCustomerId: customer._id },
        { $set: { headCustomerId: null, headName: '', headPhone: '' } }
      );
      const prevGroupId = customer.activeGroupId;
      await Customer.findByIdAndDelete(customer._id);
      if (prevGroupId) {
        const cnt = await Customer.countDocuments({ activeGroupId: prevGroupId });
        await Group.findByIdAndUpdate(prevGroupId, { totalMembers: cnt });
      }
      invalidateDashboardCache(customer.branchId, undefined, { slices: ['portfolio'] });
      return { blocked: false };
    });

    if (delRes.blocked) {
      res.status(400).json({
        success: false,
        message: `Cannot delete ${customer.name} (${customer.customerId}) because they have existing loan records.`
      });
      return;
    }

    await archiveDeletedRecord({
      tenant: located.tenant,
      branchId: customer.branchId,
      sourcePage: 'Customers',
      entityType: 'CUSTOMER',
      originalId: customer._id,
      recordLabel: `${customer.name}${customer.customerId ? ` (${customer.customerId})` : ''}`,
      req,
      summaryLines: [
        customer.phone ? `Phone: ${customer.phone}` : '',
        customer.area ? `Area: ${customer.area}` : '',
        customer.aadharNumber ? `Aadhaar: ${customer.aadharNumber}` : ''
      ],
      snapshot: customer
    });

    res.json({ success: true, message: `Customer ${customer.name} deleted successfully` });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Merge duplicate customer profile into a primary profile (Requires EDIT permission on 'customers')
router.post('/merge', requirePagePermission('customers', 'EDIT'), async (req: Request, res: Response) => {
  await executeCustomerMerge(req, res, 'customers');
});

export default router;
