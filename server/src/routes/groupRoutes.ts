import { Router, Request, Response } from 'express';
import { Branch } from '../models/Branch';
import { Group } from '../models/Group';
import { Customer } from '../models/Customer';
import { Loan } from '../models/Loan';
import { Installment } from '../models/Installment';
import { FollowUp } from '../models/FollowUp';
import { Counter } from '../models/Counter';
import { User } from '../models/User';
import { authenticate } from '../middleware/auth';
import {
  assertBranchActionPermission,
  enforceBranchScope,
  getRequestTargetBranchId,
  requirePagePermission
} from '../middleware/roles';
import { withTenant, withPrimary } from '../config/tenantContext';
import { attachBranchRef, findTenantForId, mapAcrossUserBranches } from '../utils/branchScope';
import { validatePhone10 } from '../utils/phoneValidation';
import { getIstTodayDateKey, isLastInstallmentCrossed, isOverdueLoanStatus } from '../utils/loanStatus';
import { invalidateDashboardCache, onDashboardCacheInvalidate } from './dashboardRoutes';
import { resolveScopedBranchId } from '../utils/branchScope';
import { archiveDeletedRecord } from '../utils/auditLogger';
import { parseGroupCodeSearchNumber, resolveAndValidateGroupCodeInput } from '../utils/loanNumberSearch';

const router = Router();
const GROUPS_LIST_CACHE_TTL_MS = 5 * 60 * 1000;
const groupsListCache = new Map<string, { payload: any; expiresAt: number }>();

onDashboardCacheInvalidate(() => {
  groupsListCache.clear();
});

router.use(authenticate);
router.use(enforceBranchScope);

router.get('/', requirePagePermission('groups', 'VIEW'), async (req: Request, res: Response) => {
  try {
    const { collectionDay, status, branchId, search, staffId: queryStaffId } = req.query;
    const baseQuery: any = {};
    const rawStatus = status ? String(status).trim().toUpperCase() : '';
    const statusFilter = rawStatus && rawStatus !== 'ALL' ? rawStatus : '';
    const staffFilter = queryStaffId && queryStaffId !== 'ALL' ? String(queryStaffId) : '';

    const resolvedBranchScope = resolveScopedBranchId(req, branchId, 'groups') || 'ALL';
    const userScope = req.user?.role === 'MAIN_ADMIN'
      ? 'ADMIN'
      : `${req.user?.role || 'USER'}:${String(req.user?.id || req.user?._id || '')}`;
    const cacheKey = `${resolvedBranchScope}:${userScope}:${String(collectionDay || 'ALL')}:${statusFilter || 'ALL'}:${staffFilter || 'ALL'}:${String(search || '').trim()}`;
    const useGroupsCache = process.env.NODE_ENV !== 'test';
    const forceRefresh = req.headers['x-force-refresh'] === '1';
    if (useGroupsCache && !forceRefresh) {
      const hit = groupsListCache.get(cacheKey);
      if (hit && hit.expiresAt > Date.now()) {
        res.json(hit.payload);
        return;
      }
    }

    if (collectionDay) baseQuery.collectionDay = collectionDay;
    if (search) {
      const searchStr = String(search).trim();
      const escapedSearch = searchStr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const rx = new RegExp(escapedSearch, 'i');
      const numericCode = parseGroupCodeSearchNumber(searchStr);
      baseQuery.$or = [
        { name: rx },
        { headName: rx },
        { headPhone: rx },
        { area: rx },
        { staffName: rx },
        { collectionDay: rx },
        ...(numericCode !== null ? [{ groupCode: numericCode }] : [])
      ];
    }

    const staffUsersAll = await withPrimary(() =>
      User.find({ role: 'COLLECTION_STAFF' }).select('_id name branchId').lean()
    ).catch(() => []);
    const staffById = new Map<string, any>(
      (staffUsersAll as any[]).map((u: any) => [String(u._id), u])
    );
    const staffByBranchAndName = new Map<string, any>();
    const staffByNameGlobal = new Map<string, any>();
    for (const u of staffUsersAll as any[]) {
      const nameKey = String(u.name || '').trim().toLowerCase();
      if (!nameKey) continue;
      if (u.branchId) staffByBranchAndName.set(`${String(u.branchId)}::${nameKey}`, u);
      if (!staffByNameGlobal.has(nameKey)) staffByNameGlobal.set(nameKey, u);
    }

    const perBranchGroups = await mapAcrossUserBranches(req, branchId, 'groups', async (branch) => {
      const query: any = { ...baseQuery };
      if (branch._id) query.branchId = branch._id;

      if (req.user?.role === 'COLLECTION_STAFF') {
        query.status = { $ne: 'CLOSED' };

        const staffId = req.user?.id || req.user?._id;
        const staffUsername = req.user?.username || '';
        const staffName = req.user?.name || '';
        const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const nameParts = staffName.split(' ').filter(Boolean);
        const nameRegexes = [
          ...(staffUsername ? [new RegExp(`^${esc(staffUsername)}$`, 'i')] : []),
          ...(staffName ? [new RegExp(`^${esc(staffName)}$`, 'i')] : []),
          ...nameParts.map(p => new RegExp(`^${esc(p)}$`, 'i'))
        ];

        const assignedLoanGroupIds = await Loan.find({
          $or: [
            { assignedStaffId: staffId },
            { assignedStaffName: { $in: nameRegexes } }
          ],
          status: { $in: ['ACTIVE', 'OVERDUE', 'LIVE_OD', 'CLOSED_OD'] }
        }).distinct('groupId');

        const staffScopeOr = [
          { staffId: staffId },
          { staffName: { $in: nameRegexes } },
          { _id: { $in: assignedLoanGroupIds } }
        ];
        if (query.$or) {
          query.$and = [...(query.$and || []), { $or: query.$or }, { $or: staffScopeOr }];
          delete query.$or;
        } else {
          query.$or = staffScopeOr;
        }
      } else if (staffFilter) {
        const staffLoanGroupIds = await Loan.find({
          ...(branch._id ? { branchId: branch._id } : {}),
          assignedStaffId: staffFilter
        }).distinct('groupId');
        const filterOr = [
          { staffId: staffFilter },
          ...(staffLoanGroupIds.length > 0 ? [{ _id: { $in: staffLoanGroupIds } }] : [])
        ];
        if (query.$or) {
          query.$and = [...(query.$and || []), { $or: query.$or }, { $or: filterOr }];
          delete query.$or;
        } else {
          query.$or = filterOr;
        }
      }

      const allGroups = await Group.find(query)
        .populate('branchId', 'name code')
        .populate('headCustomerId', 'name phone')
        .sort({ groupCode: 1 })
        .lean();

      const allGroupIds = allGroups.map(g => g._id);
      const OPEN_GROUP_LOAN_STATUSES = new Set(['ACTIVE', 'OVERDUE', 'LIVE_OD', 'CLOSED_OD', 'BAD_DEBT']);
      const todayIstKey = getIstTodayDateKey();

      const allGroupLoans = allGroupIds.length > 0
        ? await Loan.find({ groupId: { $in: allGroupIds } })
            .select('_id groupId status outstandingTotal')
            .lean()
        : [];

      const openLoanIds = allGroupLoans
        .filter((l: any) => OPEN_GROUP_LOAN_STATUSES.has(l.status) && Number(l.outstandingTotal || 0) > 0)
        .map((l: any) => l._id);

      const instLastDueStats = openLoanIds.length > 0
        ? await Installment.aggregate([
            { $match: { loanId: { $in: openLoanIds } } },
            {
              $group: {
                _id: '$loanId',
                lastDueDate: { $max: '$dueDate' }
              }
            }
          ])
        : [];

      const lastDueByLoanId = new Map<string, Date | null>(
        instLastDueStats.map((s: any) => [String(s._id), s.lastDueDate || null])
      );

      const loanStatsByGroupId = new Map<string, { total: number; live: number; overdue: number; closed: number }>();
      for (const l of allGroupLoans as any[]) {
        const gid = String(l.groupId);
        let stats = loanStatsByGroupId.get(gid);
        if (!stats) {
          stats = { total: 0, live: 0, overdue: 0, closed: 0 };
          loanStatsByGroupId.set(gid, stats);
        }
        stats.total += 1;

        const isOpenUnpaid = OPEN_GROUP_LOAN_STATUSES.has(l.status) && Number(l.outstandingTotal || 0) > 0;
        if (!isOpenUnpaid) {
          stats.closed += 1;
          continue;
        }

        const lastDueDate = lastDueByLoanId.get(String(l._id));
        const isPostMaturity = lastDueDate
          ? isLastInstallmentCrossed(lastDueDate, todayIstKey)
          : l.status === 'CLOSED_OD';

        if (isPostMaturity) {
          stats.overdue += 1;
        } else {
          stats.live += 1;
        }
      }

      const groupsToUpdateClosed: any[] = [];
      const groupsToUpdateLive: any[] = [];

      const mapped = allGroups.map(g => {
        const gObj: any = attachBranchRef(g, branch);
        const rawStaffId = gObj.staffId?._id ? String(gObj.staffId._id) : (gObj.staffId ? String(gObj.staffId) : '');
        const branchKey = String((branch as any)?._id || g.branchId?._id || g.branchId || '');
        const nameKey = String(gObj.staffName || '').trim().toLowerCase();
        const matchedStaff =
          (rawStaffId ? staffById.get(rawStaffId) : undefined) ||
          (nameKey ? (staffByBranchAndName.get(`${branchKey}::${nameKey}`) || staffByNameGlobal.get(nameKey)) : undefined);
        if (matchedStaff) {
          gObj.staffId = { _id: matchedStaff._id, name: matchedStaff.name };
          if (!gObj.staffName) gObj.staffName = matchedStaff.name;
        }
        const gIdStr = String(g._id);
        const stats = loanStatsByGroupId.get(gIdStr) || { total: 0, live: 0, overdue: 0, closed: 0 };

        let effectiveStatus: 'LIVE' | 'OVERDUE' | 'CLOSED' = g.status === 'CLOSED' ? 'CLOSED' : 'LIVE';
        if (stats.total > 0) {
          if (stats.overdue > 0) {
            effectiveStatus = 'OVERDUE';
          } else if (stats.live > 0) {
            effectiveStatus = 'LIVE';
          } else {
            effectiveStatus = 'CLOSED';
          }
        }

        const dbStatus: 'LIVE' | 'CLOSED' = effectiveStatus === 'CLOSED' ? 'CLOSED' : 'LIVE';
        gObj.status = effectiveStatus;
        gObj.dbStatus = dbStatus;
        gObj.liveLoanCount = stats.live;
        gObj.overdueLoanCount = stats.overdue;
        gObj.closedLoanCount = stats.closed;
        gObj.totalLoanCount = stats.total;

        if (g.status !== dbStatus) {
          if (dbStatus === 'CLOSED') groupsToUpdateClosed.push(g._id);
          else groupsToUpdateLive.push(g._id);
        }
        return gObj;
      });

      if (groupsToUpdateClosed.length > 0) {
        Group.updateMany({ _id: { $in: groupsToUpdateClosed } }, { status: 'CLOSED' }).catch(() => { });
      }
      if (groupsToUpdateLive.length > 0) {
        Group.updateMany({ _id: { $in: groupsToUpdateLive } }, { status: 'LIVE' }).catch(() => { });
      }

      return mapped;
    });

    const allMatchedGroups = perBranchGroups
      .flat()
      .sort((a: any, b: any) => (Number(a.groupCode || 0) - Number(b.groupCode || 0)) || String(a.name || '').localeCompare(String(b.name || '')));

    const statusCounts = allMatchedGroups.reduce(
      (acc: { live: number; overdue: number; closed: number; all: number }, g: any) => {
        if (g.status === 'CLOSED') acc.closed += 1;
        else if (g.status === 'OVERDUE') acc.overdue += 1;
        else acc.live += 1;
        acc.all += 1;
        return acc;
      },
      { live: 0, overdue: 0, closed: 0, all: 0 }
    );

    const groups = statusFilter
      ? allMatchedGroups.filter((g: any) => g.status === statusFilter)
      : allMatchedGroups;

    const payload = { success: true, groups, statusCounts };
    if (useGroupsCache) {
      if (groupsListCache.size >= 100) groupsListCache.clear();
      groupsListCache.set(cacheKey, { payload, expiresAt: Date.now() + GROUPS_LIST_CACHE_TTL_MS });
    }
    res.json(payload);
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.get('/:id', requirePagePermission('groups', 'VIEW'), async (req: Request, res: Response) => {
  try {
    const found = await findTenantForId<any>(() =>
      Group.findById(req.params.id)
        .populate('headCustomerId')
    );

    if (!found || !found.doc) {
      res.status(404).json({ success: false, message: 'Group not found' });
      return;
    }

    const group: any = found.doc;
    const rawBranchId = (group.branchId as any)?._id || group.branchId;
    if (!assertBranchActionPermission(req, res, 'groups', 'VIEW', rawBranchId)) return;

    const rawGroupStaffId = group.staffId?._id ? String(group.staffId._id) : (group.staffId ? String(group.staffId) : '');
    const [branchObj, resolvedStaffObj, tenantData] = await Promise.all([
      rawBranchId ? withPrimary(() => Branch.findById(rawBranchId).select('_id name code').lean()).catch(() => null) : Promise.resolve(null),
      rawGroupStaffId
        ? withPrimary(() => User.findById(rawGroupStaffId).select('_id name').lean()).catch(() => null)
        : (group.staffName ? resolveStaffByNameInBranch(rawBranchId, group.staffName).catch(() => null) : Promise.resolve(null)),
      withTenant(found.tenant, async () => {
        const lList = await Loan.find({ groupId: group._id })
          .populate('customerId')
          .populate('assignedStaffId', 'name')
          .sort({ createdAt: -1 })
          .lean();

        const loanCustomerIds = lList
          .map(l => ((l.customerId as any)?._id || l.customerId))
          .filter(Boolean);

        const mList = await Customer.find({
          $or: [
            { _id: { $in: loanCustomerIds } },
            { activeGroupId: group._id }
          ]
        }).sort({ name: 1 });

        if (group.totalMembers !== mList.length) {
          group.totalMembers = mList.length;
          await group.save();
        }

        const loanIds = lList.map((l: any) => l._id);
        const instStats = loanIds.length > 0
          ? await Installment.aggregate([
              { $match: { loanId: { $in: loanIds } } },
              {
                $group: {
                  _id: '$loanId',
                  totalWeeks: { $sum: 1 },
                  balanceWeeks: {
                    $sum: {
                      $cond: [
                        {
                          $and: [
                            { $ne: ['$status', 'PAID'] },
                            { $ne: ['$status', 'WAIVED'] },
                            { $ne: ['$status', 'DISCOUNT'] },
                            { $gt: [{ $ifNull: ['$balanceAmount', 0] }, 0] }
                          ]
                        },
                        1,
                        0
                      ]
                    }
                  },
                  maxDueDate: { $max: '$dueDate' }
                }
              }
            ])
          : [];
        const instStatMap = new Map<string, any>(instStats.map((s: any) => [String(s._id), s]));
        const todayIstKey = getIstTodayDateKey();
        const enrichedLoans = lList.map((l: any) => {
          const stat = instStatMap.get(String(l._id));
          const isClosed = l.status === 'CLOSED' || l.status === 'SETTLED' || l.status === 'REJECTED' || (Number(l.outstandingTotal || 0) <= 0);
          const isPostMaturityOverdue = !isClosed && (
            stat?.maxDueDate ? isLastInstallmentCrossed(stat.maxDueDate, todayIstKey) : l.status === 'CLOSED_OD'
          );
          const isOverdueLoan = !isClosed && (
            l.status === 'BAD_DEBT' ||
            isOverdueLoanStatus(l.status) ||
            isLastInstallmentCrossed(stat?.maxDueDate, todayIstKey)
          );
          return {
            ...l,
            totalWeeks: stat?.totalWeeks ?? Number(l.tenureWeeks || 0),
            balanceWeeks: isClosed ? 0 : (stat?.balanceWeeks ?? 0),
            isOverdueLoan,
            isPostMaturityOverdue
          };
        });

        return { loans: enrichedLoans, members: mList };
      })
    ]);

    const { loans, members } = tenantData;

    let totalPrincipal = 0;
    let totalCollected = 0;
    let totalOutstanding = 0;

    loans.forEach(l => {
      totalPrincipal += l.principal;
      totalCollected += l.totalPaid;
      totalOutstanding += l.outstandingTotal;
    });

    // Dynamic Group Status: Closed if all loans are closed/settled; Live if at least 1 loan is active/overdue/bad_debt with balance
    const hasLiveLoans = loans.some(l =>
      (l.status === 'ACTIVE' || l.status === 'OVERDUE' || l.status === 'LIVE_OD' || l.status === 'CLOSED_OD' || l.status === 'BAD_DEBT') && (l.outstandingTotal > 0)
    );
    const effectiveStatus = (loans.length > 0 && !hasLiveLoans) ? 'CLOSED' : 'LIVE';
    const overdueLoanCount = loans.filter((l: any) =>
      (l.status === 'ACTIVE' || l.status === 'OVERDUE' || l.status === 'LIVE_OD' || l.status === 'CLOSED_OD' || l.status === 'BAD_DEBT') &&
      Number(l.outstandingTotal || 0) > 0 &&
      Boolean(l.isPostMaturityOverdue)
    ).length;
    const liveLoanCount = loans.filter((l: any) =>
      (l.status === 'ACTIVE' || l.status === 'OVERDUE' || l.status === 'LIVE_OD' || l.status === 'CLOSED_OD' || l.status === 'BAD_DEBT') &&
      Number(l.outstandingTotal || 0) > 0 &&
      !l.isPostMaturityOverdue
    ).length;

    if (group.status !== effectiveStatus) {
      group.status = effectiveStatus;
      await withTenant(found.tenant, () => group.save());
    }

    const groupResponse: any = group.toObject ? group.toObject() : { ...group };
    if (branchObj) groupResponse.branchId = branchObj;
    if (resolvedStaffObj) {
      groupResponse.staffId = { _id: (resolvedStaffObj as any)._id, name: (resolvedStaffObj as any).name };
      if (!groupResponse.staffName) groupResponse.staffName = (resolvedStaffObj as any).name;
    }
    groupResponse.computedStatus = effectiveStatus === 'CLOSED' ? 'CLOSED' : (overdueLoanCount > 0 ? 'OVERDUE' : 'LIVE');
    groupResponse.overdueLoanCount = overdueLoanCount;
    groupResponse.liveLoanCount = liveLoanCount;

    res.json({
      success: true,
      group: groupResponse,
      members,
      loans,
      summary: {
        totalMembers: members.length,
        totalLoans: loans.length,
        totalPrincipal,
        totalCollected,
        totalOutstanding
      }
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

async function resolveStaffByNameInBranch(branchId: any, staffName: string) {
  const trimmed = String(staffName || '').trim();
  if (!trimmed) return null;
  const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return withPrimary(() =>
    User.findOne({ branchId, name: { $regex: `^${escaped}$`, $options: 'i' } })
      .select('_id name')
      .lean()
  );
}

router.post('/', requirePagePermission('groups', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const { name, collectionDay, area, staffId, staffName, headCustomerId, headName, headPhone, cycle } = req.body;
    if (!String(name || '').trim() || !collectionDay) {
      res.status(400).json({ success: false, message: 'Group name and collection day are required' });
      return;
    }
    if (req.body.groupCode !== undefined) {
      const codeCheck = resolveAndValidateGroupCodeInput(req.body.groupCode);
      if (!codeCheck.ok) {
        res.status(codeCheck.errorStatus).json({ success: false, message: codeCheck.errorMessage });
        return;
      }
    }
    const headPhoneCheck = validatePhone10(headPhone, { fieldLabel: 'Group Head Phone' });
    if (!headPhoneCheck.ok) {
      res.status(400).json({ success: false, message: headPhoneCheck.message });
      return;
    }

    const reqTarget = getRequestTargetBranchId(req);
    const branchId = (reqTarget && reqTarget !== 'ALL' ? reqTarget : '') || req.user?.branchId;
    if (!branchId) {
      res.status(400).json({ success: false, message: 'Branch ID is required' });
      return;
    }
    if (!assertBranchActionPermission(req, res, 'groups', 'EDIT', branchId)) return;

    let resolvedStaffId = staffId || null;
    let resolvedStaffName = staffName || '';
    if (resolvedStaffId) {
      const staffUser = await withPrimary(() => User.findById(resolvedStaffId).select('name').lean());
      if (staffUser && !resolvedStaffName) resolvedStaffName = staffUser.name || '';
    } else if (resolvedStaffName) {
      const staffUser = await resolveStaffByNameInBranch(branchId, resolvedStaffName);
      if (staffUser) {
        resolvedStaffId = staffUser._id;
        resolvedStaffName = staffUser.name;
      }
    }

    const counterId = `groupCode_${String(branchId)}`;
    const existingCounter = await Counter.findById(counterId);
    if (!existingCounter) {
      const highestGroup = await Group.findOne({ branchId, groupCode: { $lt: 90000 } }).sort({ groupCode: -1 }).lean();
      await Counter.updateOne(
        { _id: counterId },
        { $setOnInsert: { seq: highestGroup ? highestGroup.groupCode : 0 } },
        { upsert: true }
      );
    }
    const counter = await Counter.findByIdAndUpdate(
      counterId,
      { $inc: { seq: 1 } },
      { upsert: true, new: true }
    );
    const groupCode = counter.seq;

    const group = await Group.create({
      groupCode,
      name,
      branchId,
      headCustomerId: headCustomerId || null,
      headName: headName || '',
      headPhone: headPhoneCheck.value,
      collectionDay,
      area: area || '',
      staffId: resolvedStaffId,
      staffName: resolvedStaffName,
      cycle: cycle || 1,
      status: 'LIVE'
    });

    invalidateDashboardCache(group.branchId, undefined, { slices: ['portfolio', 'todayRoute'] });
    res.status(201).json({ success: true, group });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

router.put('/:id', requirePagePermission('groups', 'EDIT'), async (req: Request, res: Response) => {
  try {
    const located = await findTenantForId<any>(() => Group.findById(req.params.id));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'Group not found' });
      return;
    }
    const group: any = located.doc;

    if (!assertBranchActionPermission(req, res, 'groups', 'EDIT', group.branchId)) return;

    const result = await withTenant(located.tenant, async () => {
      const { name, groupCode, collectionDay, area, staffId, staffName, headName, headPhone, status, cycle } = req.body;
      if (name !== undefined && !String(name || '').trim()) {
        return { errorStatus: 400, errorMessage: 'Group name cannot be empty' };
      }
      let resolvedGroupCode: number | undefined;
      if (groupCode !== undefined) {
        const codeCheck = resolveAndValidateGroupCodeInput(groupCode);
        if (!codeCheck.ok) {
          return { errorStatus: codeCheck.errorStatus, errorMessage: codeCheck.errorMessage };
        }
        resolvedGroupCode = codeCheck.groupCode;
      }
      if (cycle !== undefined && (!Number.isFinite(Number(cycle)) || Number(cycle) < 1)) {
        return { errorStatus: 400, errorMessage: 'Lending cycle must be at least 1' };
      }
      if (resolvedGroupCode !== undefined && resolvedGroupCode !== group.groupCode) {
        const dupCode = await Group.findOne({ branchId: group.branchId, groupCode: resolvedGroupCode, _id: { $ne: group._id } }).lean();
        if (dupCode) {
          return { errorStatus: 400, errorMessage: `Group GRP-${resolvedGroupCode} already exists in this branch (${dupCode.name})` };
        }
        group.groupCode = resolvedGroupCode;
      }
      if (name !== undefined) group.name = String(name).trim();
      if (collectionDay) group.collectionDay = collectionDay;
      if (area !== undefined) group.area = area;
      if (staffId !== undefined) group.staffId = staffId || null;
      if (staffName !== undefined) {
        group.staffName = staffName;
        if (!group.staffId && String(staffName).trim()) {
          const matchedStaff = await resolveStaffByNameInBranch(group.branchId, staffName);
          if (matchedStaff) {
            group.staffId = matchedStaff._id;
            group.staffName = matchedStaff.name;
          }
        }
      }
      if (headName !== undefined) {
        if (headName !== group.headName && req.body.headCustomerId === undefined) {
          group.headCustomerId = null as any;
        }
        group.headName = headName;
      }
      if (req.body.headCustomerId !== undefined) group.headCustomerId = req.body.headCustomerId || null;
      if (headPhone !== undefined) {
        const headPhoneCheck = validatePhone10(headPhone, {
          fieldLabel: 'Group Head Phone',
          existingValue: group.headPhone
        });
        if (!headPhoneCheck.ok) {
          return { errorStatus: 400, errorMessage: headPhoneCheck.message };
        }
        group.headPhone = headPhoneCheck.value;
      }
      if (status) group.status = status === 'CLOSED' ? 'CLOSED' : 'LIVE';
      if (cycle !== undefined) group.cycle = Number(cycle);

      await group.save();

      // Propagate updated group fields onto open/active Loan documents (preserving closed history & temporary collector assignments)
      const activeLoanScope = { groupId: group._id, status: { $nin: ['CLOSED', 'SETTLED', 'REJECTED'] } };
      const nonStaffLoanUpdate: any = {};
      if (name) nonStaffLoanUpdate.groupName = group.name;
      if (groupCode !== undefined) nonStaffLoanUpdate.groupNo = String(group.groupCode);
      if (collectionDay) nonStaffLoanUpdate.collectionDay = group.collectionDay;
      if (area !== undefined) nonStaffLoanUpdate.area = group.area;
      if (Object.keys(nonStaffLoanUpdate).length > 0) {
        await Loan.updateMany(activeLoanScope, { $set: nonStaffLoanUpdate });
      }
      if (staffId !== undefined || staffName !== undefined) {
        const staffLoanUpdate: any = {};
        if (staffId !== undefined) staffLoanUpdate.assignedStaffId = group.staffId;
        if (staffName !== undefined) staffLoanUpdate.assignedStaffName = group.staffName;
        await Loan.updateMany(
          { ...activeLoanScope, isTemporaryTransfer: { $ne: true } },
          { $set: staffLoanUpdate }
        );
        if (group.staffName || group.name) {
          await FollowUp.updateMany(
            { groupId: group._id, status: { $ne: 'RESOLVED' } },
            {
              $set: {
                ...(group.name ? { groupName: group.name } : {}),
                ...(staffId !== undefined ? { staffId: group.staffId } : {}),
                ...(staffName !== undefined ? { staffName: group.staffName } : {})
              }
            }
          );
        }
      }

      invalidateDashboardCache(group.branchId, undefined, { slices: ['portfolio', 'todayRoute'] });
      return { group };
    });

    if ((result as any).errorStatus) {
      res.status((result as any).errorStatus).json({ success: false, message: (result as any).errorMessage });
      return;
    }

    res.json({ success: true, group: (result as any).group, message: 'Group details updated successfully' });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// Delete group (Requires DELETE permission on 'groups')
router.delete('/:id', requirePagePermission('groups', 'DELETE'), async (req: Request, res: Response) => {
  try {
    const located = await findTenantForId<any>(() => Group.findById(req.params.id));
    if (!located || !located.doc) {
      res.status(404).json({ success: false, message: 'Group not found' });
      return;
    }
    const group: any = located.doc;
    if (!assertBranchActionPermission(req, res, 'groups', 'DELETE', group.branchId)) return;

    const delRes = await withTenant(located.tenant, async () => {
      const hasLoans = await Loan.exists({ groupId: group._id });
      if (hasLoans) {
        return { blocked: true };
      }
      await Customer.updateMany({ activeGroupId: group._id }, { $set: { activeGroupId: null } });
      await Group.findByIdAndDelete(group._id);
      invalidateDashboardCache(group.branchId, undefined, { slices: ['portfolio', 'todayRoute'] });
      return { blocked: false };
    });

    if (delRes.blocked) {
      res.status(400).json({
        success: false,
        message: `Cannot delete group "${group.name}" (#${group.groupCode}) because it has linked loan records.`
      });
      return;
    }

    await archiveDeletedRecord({
      tenant: located.tenant,
      branchId: group.branchId,
      sourcePage: 'Groups',
      entityType: 'GROUP',
      originalId: group._id,
      recordLabel: `#${group.groupCode || ''} ${group.name}`.trim(),
      req,
      summaryLines: [
        group.collectionDay ? `Route Day: ${group.collectionDay}` : '',
        group.area ? `Area: ${group.area}` : '',
        group.staffName ? `Staff: ${group.staffName}` : ''
      ],
      snapshot: group
    });

    res.json({ success: true, message: `Group ${group.name} deleted successfully` });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
});

export default router;
