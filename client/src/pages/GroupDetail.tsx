import React, { useEffect, useState, useMemo } from 'react';
import { useParams, Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Users, Calendar, MapPin, UserCheck, Phone, ArrowUpRight, Edit3, X } from 'lucide-react';
import { api } from '../services/api';
import { useAuth, useBranch } from '../context/appContexts';
import { usePagePermission } from '../hooks/usePagePermission';
import { extractBranchId, getPageCapabilities } from '../utils/permissions';
import { SortableTh } from '../components/SortableTh';
import { useTableSort } from '../utils/tableSort';
import { formatMonthlyScheduleLabel, isMonthlyLoan } from '../utils/scheduleLabel';
import { formatShortCustomerId, formatShortGroupCode, formatShortLoanNumber, validateShortOrCanonicalGroupCode } from '../utils/loanNumber';
import { sanitizePhoneInput, validateOptionalPhone10 } from '../utils/phoneValidation';
import { DetailPrevNextNav } from '../components/DetailPrevNextNav';

export const GroupDetail: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const queryClient = useQueryClient();
  const { selectedBranchId } = useBranch();
  const { user } = useAuth();
  const { canEdit: pageCanEdit } = usePagePermission('groups');

  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [editGroupForm, setEditGroupForm] = useState({
    name: '',
    groupCode: '',
    collectionDay: 'MONDAY',
    headName: '',
    headPhone: '',
    area: '',
    staffId: '',
    staffName: '',
    cycle: 1,
    status: 'LIVE'
  });
  const [editGroupError, setEditGroupError] = useState('');

  useEffect(() => {
    setIsEditModalOpen(false);
    setEditGroupError('');
  }, [id]);

  const { data, isLoading, isError, error } = useQuery({
    queryKey: ['group', id],
    queryFn: () => api.getGroup(id!),
    enabled: !!id
  });

  const groupBranchForStaff = extractBranchId(data?.group?.branchId) || selectedBranchId;
  const isStaffUser = user?.role === 'COLLECTION_STAFF';
  const { data: staffUsersData } = useQuery({
    queryKey: ['staffUsersList', groupBranchForStaff],
    queryFn: () => api.getUsers({ role: 'COLLECTION_STAFF', branchId: groupBranchForStaff }),
    enabled: !isStaffUser && Boolean(data?.group),
    staleTime: 5 * 60 * 1000
  });

  const updateGroupMutation = useMutation({
    mutationFn: (updateData: any) => api.updateGroup(id!, updateData),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['group', id] });
      queryClient.invalidateQueries({ queryKey: ['groups'] });
      queryClient.invalidateQueries({ queryKey: ['loans'] });
      queryClient.invalidateQueries({ queryKey: ['customers'] });
      setIsEditModalOpen(false);
      setEditGroupError('');
    },
    onError: (err: any) => {
      setEditGroupError(err.message || 'Failed to update group');
    }
  });

  const handleOpenEdit = () => {
    if (!group) return;
    const rawSid = group.staffId?._id ? String(group.staffId._id) : (group.staffId ? String(group.staffId) : '');
    const rawSname = String(group.staffName || '').trim();
    const activeStaffList = (staffUsersData?.users || []).filter((u: any) => u.active !== false && u.status !== 'INACTIVE');
    const matchedByName = !rawSid && rawSname
      ? activeStaffList.find(
          (u: any) => String(u.name || '').trim().toLowerCase() === rawSname.toLowerCase()
        )
      : null;
    setEditGroupForm({
      name: group.name || '',
      groupCode: formatShortGroupCode(group.groupCode) || '',
      collectionDay: group.collectionDay || 'MONDAY',
      headName: group.headName || '',
      headPhone: group.headPhone || '',
      area: group.area || '',
      staffId: rawSid || (matchedByName ? String(matchedByName._id) : ''),
      staffName: matchedByName?.name || group.staffName || '',
      cycle: group.cycle || 1,
      status: group.status || 'LIVE'
    });
    setEditGroupError('');
    setIsEditModalOpen(true);
  };

  const handleEditSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = String(editGroupForm.name || '').trim();
    if (!cleanName) {
      setEditGroupError('Group name is required');
      return;
    }
    const codeCheck = validateShortOrCanonicalGroupCode(editGroupForm.groupCode);
    if (!codeCheck.ok) {
      setEditGroupError(codeCheck.message);
      return;
    }
    const phErr = validateOptionalPhone10(editGroupForm.headPhone, 'Group Head Phone', group?.headPhone || '');
    if (phErr) {
      setEditGroupError(phErr);
      return;
    }
    updateGroupMutation.mutate({
      ...editGroupForm,
      name: cleanName,
      groupCode: codeCheck.groupCode,
      cycle: Math.min(10, Math.max(1, Number(editGroupForm.cycle) || 1))
    });
  };

  const group = data?.group;
  const grpCaps = group
    ? getPageCapabilities(user, 'groups', extractBranchId(group.branchId) || selectedBranchId)
    : { canEdit: pageCanEdit };
  const canEditGroup = grpCaps.canEdit;
  const summary = data?.summary || {};

  // Build row entries covering ALL loans per member (plus members without loans)
  const memberEntries = useMemo(() => {
    const rawMembers = data?.members || [];
    const memberMap = new Map<string, any>();
    rawMembers.forEach((m: any) => {
      if (m && m._id) memberMap.set(String(m._id), m);
    });
    const allLoans: any[] = data?.loans || [];
    const entries: Array<{ rowKey: string; member: any; memberLoan: any | null }> = [];
    const membersWithLoans = new Set<string>();

    allLoans.forEach((l: any) => {
      const custObj = l.customerId && typeof l.customerId === 'object' ? l.customerId : null;
      const custIdStr = custObj?._id ? String(custObj._id) : String(l.customerId || '');
      if (custObj?._id && !memberMap.has(custIdStr)) {
        memberMap.set(custIdStr, custObj);
      }
      const member = memberMap.get(custIdStr) || custObj || { _id: custIdStr, name: l.customerName || 'Customer', phone: l.customerPhone || '' };
      if (custIdStr) membersWithLoans.add(custIdStr);
      entries.push({
        rowKey: `${custIdStr || 'cust'}-${l._id}`,
        member,
        memberLoan: l
      });
    });

    memberMap.forEach((m, cid) => {
      if (!membersWithLoans.has(cid)) {
        entries.push({
          rowKey: `${cid}-noloan`,
          member: m,
          memberLoan: null
        });
      }
    });

    return entries;
  }, [data]);

  const { sortState: memberSortState, toggleSort: toggleMemberSort, sortedRows: sortedMemberEntries } = useTableSort(memberEntries, {
    name: (r) => r.member?.name || '',
    customerId: (r) => r.member?.customerId || '',
    nomineeName: (r) => r.member?.nomineeName || r.memberLoan?.nomineeName || r.member?.spouseName || r.memberLoan?.spouseName || '',
    loanNumber: (r) => formatShortLoanNumber(r.memberLoan?.loanNumber || ''),
    principal: (r) => Number(r.memberLoan?.principal || 0),
    balanceWeeks: (r) => Number(r.memberLoan?.balanceWeeks ?? 0),
    totalPaid: (r) => Number(r.memberLoan?.totalPaid || 0),
    outstandingTotal: (r) => Number(r.memberLoan?.outstandingTotal || 0)
  });

  const customerBreakdown = useMemo(() => {
    // Classify each unique customer in this group as Live, Closed, or Overdue (priority: Overdue > Live > Closed)
    const statusByCustomer = new Map<string, 'LIVE' | 'CLOSED' | 'OVERDUE'>();
    memberEntries.forEach(({ member, memberLoan }) => {
      const cid = String(member?._id || '');
      if (!cid || !memberLoan) return;
      const isClosed = memberLoan.status === 'CLOSED' || memberLoan.status === 'SETTLED' || Number(memberLoan.outstandingTotal || 0) <= 0;
      const isOverdue = !isClosed && (
        Boolean(memberLoan.isOverdueLoan) ||
        memberLoan.status === 'OVERDUE' ||
        memberLoan.status === 'LIVE_OD' ||
        memberLoan.status === 'CLOSED_OD' ||
        memberLoan.status === 'BAD_DEBT'
      );
      const cls: 'LIVE' | 'CLOSED' | 'OVERDUE' = isOverdue ? 'OVERDUE' : isClosed ? 'CLOSED' : 'LIVE';
      const prev = statusByCustomer.get(cid);
      if (!prev || (prev === 'CLOSED' && cls !== 'CLOSED') || (prev === 'LIVE' && cls === 'OVERDUE')) {
        statusByCustomer.set(cid, cls);
      }
    });
    let live = 0;
    let closed = 0;
    let overdue = 0;
    statusByCustomer.forEach((cls) => {
      if (cls === 'LIVE') live++;
      else if (cls === 'CLOSED') closed++;
      else overdue++;
    });
    return { live, closed, overdue };
  }, [memberEntries]);

  if (isLoading) {
    return (
      <div className="space-y-6 animate-pulse">
        <div className="h-5 w-40 bg-stone-200 dark:bg-stone-800 rounded-md" />
        <div className="glass-skeleton p-6 rounded-2xl flex flex-col md:flex-row justify-between gap-6">
          <div className="space-y-3 flex-1">
            <div className="h-6 w-56 bg-stone-300 dark:bg-stone-700 rounded-lg" />
            <div className="h-7 w-64 bg-stone-300 dark:bg-stone-700 rounded-md" />
            <div className="h-4 w-80 bg-stone-200 dark:bg-stone-800 rounded-md" />
          </div>
          <div className="grid grid-cols-2 gap-3 w-full md:w-72">
            {[1, 2, 3, 4].map(i => (
              <div key={i} className="h-14 bg-white/60 dark:bg-stone-800/60 rounded-xl" />
            ))}
          </div>
        </div>
        <div className="glass-skeleton rounded-2xl p-4 space-y-3">
          <div className="h-5 w-52 bg-stone-300 dark:bg-stone-700 rounded-md" />
          {[1, 2, 3, 4].map(i => (
            <div key={i} className="h-10 w-full bg-stone-200/70 dark:bg-stone-800/70 rounded-lg" />
          ))}
        </div>
      </div>
    );
  }

  if (isError) {
    return (
      <div className="glass-card p-8 rounded-2xl text-center space-y-3">
        <p className="text-base font-bold text-stone-800 dark:text-white">Failed to load group details</p>
        <p className="text-xs text-stone-500">{(error as any)?.message || 'Please check your connection and try again.'}</p>
        <Link to="/groups" state={{ restoreNavFilters: true }} className="text-xs text-[#1f6337] dark:text-[#ecc26a] font-bold hover:underline">
          &larr; Back to groups
        </Link>
      </div>
    );
  }

  if (!group) {
    return (
      <div className="glass-card p-8 rounded-2xl text-center space-y-3">
        <p className="text-base font-bold text-stone-800 dark:text-white">Group not found</p>
        <Link to="/groups" state={{ restoreNavFilters: true }} className="text-xs text-[#1f6337] dark:text-[#ecc26a] font-bold hover:underline">
          &larr; Back to groups
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Top Navigation & Action Controls */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <Link
            to="/groups"
            state={{ restoreNavFilters: true }}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-stone-600 dark:text-stone-300 hover:text-stone-900 dark:hover:text-white transition"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Back to Group Details</span>
          </Link>

          <DetailPrevNextNav
            entityKey="group"
            currentId={id}
            basePath="/groups"
          />
        </div>

        <div className="flex items-center gap-2">
          {canEditGroup && (
            <button
              onClick={handleOpenEdit}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-900 font-bold rounded-xl text-xs border border-amber-300 transition cursor-pointer shadow-xs"
              title="Edit all fields of group"
            >
              <Edit3 className="w-3.5 h-3.5 text-amber-700" />
              <span>Edit Group</span>
            </button>
          )}
        </div>
      </div>

      {/* Header Banner */}
      <div className="bg-[#ffffff] p-6 rounded-2xl border border-[#cde0d3] shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-6">
        <div className="space-y-2">
          <div className="flex items-center gap-3 flex-wrap">
            <span className="font-mono text-xs font-bold px-2.5 py-1 rounded-lg bg-[#1f6337] text-white border border-emerald-800/60 shadow-xs">
              {formatShortGroupCode(group.groupCode) || 'GRP-?'} &bull; {Number(group.groupCode) >= 90000 ? 'Business Loan' : `Cycle ${group.cycle} ${group.cycle === 1 ? '(Fresh)' : '(Renewal)'}`}
            </span>
            <span className={`text-[10px] font-bold px-2.5 py-0.5 rounded-full ${
              group.status === 'LIVE' 
                ? 'bg-emerald-100 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-800/60' 
                : 'bg-stone-200 dark:bg-stone-800/60 text-stone-800 dark:text-stone-300 border border-stone-300 dark:border-stone-700'
            }`}>
              {group.status}
            </span>
          </div>
          <h2 className="text-2xl font-black text-stone-900">{group.name}</h2>
          <div className="flex flex-wrap items-center gap-4 text-xs text-stone-600 pt-1">
            <div className="flex items-center gap-1.5 font-bold text-[#164b29] dark:!text-[#ecc26a] uppercase">
              <Calendar className="w-3.5 h-3.5 text-amber-700" />
              <span>Route: {group.collectionDay}</span>
              {formatMonthlyScheduleLabel(group) && (
                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-100 text-indigo-800 border border-indigo-300">
                  {formatMonthlyScheduleLabel(group)}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              <MapPin className="w-3.5 h-3.5 text-amber-700" />
              <span>Area: <strong className="text-stone-800">{group.area || 'N/A'}</strong></span>
            </div>
            <div className="flex items-center gap-1.5">
              <UserCheck className="w-3.5 h-3.5 text-amber-700" />
              <span>Staff: <strong className="text-stone-800">{group.staffName || 'Unassigned'}</strong></span>
            </div>
            {group.headPhone && !/^[-—\s]*$|^(no phone|n\/a|none)$/i.test(group.headPhone) && (
              group.headPhone.split(/[/,]/).map((rawPh: string, pIdx: number) => {
                const trimmed = rawPh.trim();
                const digits = trimmed.replace(/[^0-9+]/g, '');
                if (!digits) return null;
                return (
                  <a
                    key={pIdx}
                    href={`tel:${digits}`}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-[#edf5ef] hover:bg-emerald-50 text-emerald-900 hover:text-emerald-950 font-bold rounded-lg border border-[#cde0d3] hover:border-emerald-300 transition cursor-pointer"
                    title={`Click to call Group Head: ${group.headName} (${trimmed})`}
                  >
                    <Phone className="w-3 h-3 text-emerald-600" />
                    <span>Head: {group.headName} ({trimmed})</span>
                  </a>
                );
              })
            )}
          </div>
        </div>

        {/* Group Totals Card */}
        <div className="grid grid-cols-2 gap-3 bg-[#f5faf6] p-4 rounded-xl border border-[#cde0d3] text-xs">
          <div>
            <p className="text-stone-500 text-[10px] uppercase font-bold">Total Portfolio</p>
            <p className="font-black text-stone-900 text-base">₹{Number(summary.totalPrincipal || 0).toLocaleString('en-IN')}</p>
          </div>
          <div>
            <p className="text-stone-500 text-[10px] uppercase font-bold">Total Collected</p>
            <p className="font-black text-emerald-700 text-base">₹{Number(summary.totalCollected || 0).toLocaleString('en-IN')}</p>
          </div>
          <div>
            <p className="text-stone-500 text-[10px] uppercase font-bold">Balance Due</p>
            <p className="font-black text-rose-700 text-base">₹{Number(summary.totalOutstanding || 0).toLocaleString('en-IN')}</p>
          </div>
          <div>
            <p className="text-stone-500 text-[10px] uppercase font-bold">Customer Status</p>
            <p className="font-black text-xs mt-1 flex flex-wrap gap-2">
              <span className="text-emerald-700">Live: {customerBreakdown.live}</span>
              <span className="text-slate-600">Closed: {customerBreakdown.closed}</span>
              <span className="text-rose-700">Overdue: {customerBreakdown.overdue}</span>
            </p>
          </div>
        </div>
      </div>

      {/* Group Members and Individual Loans */}
      <div className="bg-[#ffffff] rounded-2xl border border-[#cde0d3] shadow-xs overflow-hidden">
        <div className="p-4 bg-[#edf5ef] border-b border-[#cde0d3] flex items-center justify-between">
          <h3 className="text-sm font-bold text-stone-900 flex items-center gap-2">
            <Users className="w-4 h-4 text-amber-800" />
            <span>Group Members &amp; Loan Accounts ({memberEntries.length})</span>
          </h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#f5faf6] text-[#164b29] font-bold uppercase tracking-wider border-b border-[#cde0d3]">
              <tr>
                <SortableTh label="Member & Phone" sortKey="name" sortState={memberSortState} onSort={toggleMemberSort} />
                <SortableTh label="Customer ID" sortKey="customerId" sortState={memberSortState} onSort={toggleMemberSort} />
                <SortableTh label="Nominee & Phone" sortKey="nomineeName" sortState={memberSortState} onSort={toggleMemberSort} />
                <SortableTh label="Loan Account" sortKey="loanNumber" sortState={memberSortState} onSort={toggleMemberSort} />
                <SortableTh label="Loan Amount" sortKey="principal" sortState={memberSortState} onSort={toggleMemberSort} defaultDir="desc" />
                <SortableTh label={isMonthlyLoan(group) ? 'Total / Bal Months' : 'Total / Bal Weeks'} sortKey="balanceWeeks" sortState={memberSortState} onSort={toggleMemberSort} defaultDir="desc" />
                <SortableTh label="Paid" sortKey="totalPaid" sortState={memberSortState} onSort={toggleMemberSort} defaultDir="desc" />
                <SortableTh label="Outstanding" sortKey="outstandingTotal" sortState={memberSortState} onSort={toggleMemberSort} defaultDir="desc" />
                <th className="px-4 py-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#dcebe0]">
              {sortedMemberEntries.length > 0 ? (
                sortedMemberEntries.map(({ rowKey, member: m, memberLoan }) => {
                  return (
                    <tr key={rowKey} className="hover:bg-[#f2f8f4] transition">
                      <td className="px-4 py-3.5">
                        <div className="font-bold text-stone-900">
                          <span>{m.name}</span>
                          {((group.headCustomerId && String((group.headCustomerId as any)?._id || group.headCustomerId) === String(m._id)) ||
                            (group.headName && m.name && group.headName.trim().toUpperCase() === m.name.trim().toUpperCase())) && (
                            <span className="ml-2 inline-flex items-center px-1.5 py-0.5 rounded text-[9px] font-black uppercase bg-amber-100 text-amber-900 border border-amber-300">
                              Head
                            </span>
                          )}
                        </div>
                        <div className="mt-1">
                          {m.phone && !/^[-—\s]*$|^(no phone|n\/a|none)$/i.test(m.phone) ? (
                            <div className="flex flex-wrap gap-1.5">
                              {m.phone.split(/[/,]/).map((rawPh: string, pIdx: number) => {
                                const trimmed = rawPh.trim();
                                const digits = trimmed.replace(/[^0-9+]/g, '');
                                if (!digits) return null;
                                return (
                                  <a
                                    key={pIdx}
                                    href={`tel:${digits}`}
                                    className="inline-flex items-center gap-1 text-stone-700 hover:text-emerald-700 font-mono text-[11px] font-bold transition cursor-pointer"
                                    title={`Click to call ${m.name} (${trimmed})`}
                                  >
                                    <Phone className="w-2.5 h-2.5 text-emerald-600" />
                                    <span>{trimmed}</span>
                                  </a>
                                );
                              })}
                            </div>
                          ) : (
                            <span className="font-mono text-[11px] text-stone-400 italic">No phone</span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3.5 font-mono text-stone-700 font-bold" title={m.customerId}>{formatShortCustomerId(m.customerId) || '—'}</td>
                      <td className="px-4 py-3.5">
                        {(() => {
                          const nomName = (m.nomineeName || memberLoan?.nomineeName || m.spouseName || memberLoan?.spouseName || '').trim();
                          const nomRel = (m.nomineeRelationship || memberLoan?.nomineeRelationship || '').trim();
                          const nomPhone = (m.nomineePhone || memberLoan?.nomineePhone || '').trim();
                          const hasNomName = nomName && nomName !== '-';
                          const hasNomPhone = nomPhone && !/^[-—\s]*$|^(no phone|n\/a|none)$/i.test(nomPhone);
                          return (
                            <div>
                              {hasNomName ? (
                                <div className="font-semibold text-stone-800">
                                  {nomName}
                                  {nomRel && (
                                    <span className="text-[10px] text-stone-500 font-medium ml-1">({nomRel})</span>
                                  )}
                                </div>
                              ) : hasNomPhone ? (
                                <span className="text-[10px] font-medium text-stone-400 italic block">Nominee name not recorded</span>
                              ) : (
                                <span className="text-stone-400">—</span>
                              )}
                              {hasNomPhone && (
                                <div className="mt-0.5">
                                  <div className="flex flex-wrap gap-1.5">
                                    {nomPhone.split(/[/,]/).map((rawPh: string, pIdx: number) => {
                                      const trimmed = rawPh.trim();
                                      const digits = trimmed.replace(/[^0-9+]/g, '');
                                      if (!digits) return null;
                                      return (
                                        <a
                                          key={pIdx}
                                          href={`tel:${digits}`}
                                          className="inline-flex items-center gap-1 text-[#164b29] hover:text-emerald-700 font-mono text-[11px] font-bold transition cursor-pointer"
                                          title={`Click to call nominee ${nomName || ''} (${trimmed})`}
                                        >
                                          <Phone className="w-2.5 h-2.5 text-emerald-600" />
                                          <span>{trimmed}</span>
                                        </a>
                                      );
                                    })}
                                  </div>
                                </div>
                              )}
                            </div>
                          );
                        })()}
                      </td>
                      <td title={memberLoan?.loanNumber || undefined} className="px-4 py-3.5 font-mono text-stone-700">
                        {memberLoan ? formatShortLoanNumber(memberLoan.loanNumber) : <span className="text-stone-400 italic">No loan</span>}
                      </td>
                      <td className="px-4 py-3.5 font-bold text-stone-800">
                        {memberLoan ? `₹${memberLoan.principal?.toLocaleString('en-IN')}` : '-'}
                      </td>
                      <td className="px-4 py-3.5 font-bold text-stone-700">
                        {memberLoan ? (
                          <span className="inline-flex items-center gap-1 font-mono text-[11px]">
                            <span>{memberLoan.totalWeeks ?? memberLoan.tenureWeeks ?? 0}</span>
                            <span className="text-stone-400">/</span>
                            <span className={(memberLoan.balanceWeeks ?? 0) > 0 ? 'text-amber-800' : 'text-emerald-700'}>
                              {memberLoan.balanceWeeks ?? 0}
                            </span>
                          </span>
                        ) : '-'}
                      </td>
                      <td className="px-4 py-3.5 font-bold text-emerald-700">
                        {memberLoan ? `₹${memberLoan.totalPaid?.toLocaleString('en-IN')}` : '-'}
                      </td>
                      <td className="px-4 py-3.5 font-bold text-rose-700">
                        {memberLoan ? `₹${memberLoan.outstandingTotal?.toLocaleString('en-IN')}` : '-'}
                      </td>
                      <td className="px-4 py-3.5 text-right">
                        {m._id ? (
                          <Link
                            to={`/customers/${m._id}`}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-[#edf5ef] hover:bg-[#dcebe0] text-[#164b29] font-bold rounded-lg text-xs border border-[#cde0d3] transition cursor-pointer"
                          >
                            <span>Profile</span>
                            <ArrowUpRight className="w-3.5 h-3.5 text-amber-700" />
                          </Link>
                        ) : (
                          <span className="text-stone-400 italic text-[11px]">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={9} className="text-center py-8 text-stone-400">
                    No members registered in this group
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
      {/* Edit Group Modal (Manager & Admin - All Fields) */}
      {isEditModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/70 p-4 overflow-y-auto">
          <div className="bg-[#ffffff] rounded-2xl max-w-lg w-full p-6 space-y-4 shadow-2xl border border-emerald-900/30 my-8 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-[#cde0d3] pb-3">
              <div>
                <h3 className="text-base font-black text-stone-900 flex items-center gap-2">
                  <Edit3 className="w-5 h-5 text-amber-700" />
                  <span>Edit {formatShortGroupCode(group.groupCode) || `Group ${group.groupCode}`}: {group.name}</span>
                </h3>
                <p className="text-xs text-stone-500 font-medium mt-0.5">
                  Update group details, route day, area, staff collector, head details, and status.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsEditModalOpen(false)}
                className="p-1.5 rounded-lg text-stone-400 hover:text-stone-700 hover:bg-[#edf5ef] transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {editGroupError && (
              <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 p-2.5 rounded-xl font-medium">
                {editGroupError}
              </p>
            )}

            <form onSubmit={handleEditSubmit} className="space-y-3.5 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="sm:col-span-2">
                  <label className="block font-bold text-stone-800 mb-1">Group Name *</label>
                  <input
                    type="text"
                    required
                    value={editGroupForm.name}
                    onChange={(e) => setEditGroupForm({ ...editGroupForm, name: e.target.value })}
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900 focus:outline-none focus:border-emerald-600"
                  />
                </div>

                <div>
                  <label className="block font-bold text-stone-800 mb-1">Group Code / Number *</label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. GRP-106"
                    value={editGroupForm.groupCode}
                    onChange={(e) => setEditGroupForm({ ...editGroupForm, groupCode: e.target.value.toUpperCase() })}
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-mono font-bold text-stone-900 focus:outline-none focus:border-emerald-600"
                  />
                </div>

                <div>
                  <label className="block font-bold text-stone-800 mb-1">Collection Day *</label>
                  <select
                    value={editGroupForm.collectionDay}
                    onChange={(e) => setEditGroupForm({ ...editGroupForm, collectionDay: e.target.value })}
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900 focus:outline-none focus:border-emerald-600"
                  >
                    <option value="MONDAY">MONDAY</option>
                    <option value="TUESDAY">TUESDAY</option>
                    <option value="WEDNESDAY">WEDNESDAY</option>
                    <option value="THURSDAY">THURSDAY</option>
                    <option value="FRIDAY">FRIDAY</option>
                    <option value="SATURDAY">SATURDAY</option>
                    <option value="MONTHLY">MONTHLY</option>
                  </select>
                </div>

                <div>
                  <label className="block font-bold text-stone-800 mb-1">Operational Area / Village</label>
                  <input
                    type="text"
                    value={editGroupForm.area}
                    onChange={(e) => setEditGroupForm({ ...editGroupForm, area: e.target.value })}
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-medium text-stone-900 focus:outline-none focus:border-emerald-600"
                  />
                </div>

                <div>
                  <label className="block font-bold text-stone-800 mb-1">Staff Collector</label>
                  {(() => {
                    const activeStaffList = (staffUsersData?.users || []).filter(
                      (u: any) => u.active !== false && u.status !== 'INACTIVE'
                    );
                    const matchedByName = !editGroupForm.staffId && editGroupForm.staffName
                      ? activeStaffList.find((u: any) => String(u.name || '').trim().toLowerCase() === String(editGroupForm.staffName || '').trim().toLowerCase())
                      : null;
                    const resolvedStaffId = editGroupForm.staffId || (matchedByName ? String(matchedByName._id) : '');
                    return (
                      <select
                        value={resolvedStaffId || (editGroupForm.staffName ? '__LEGACY__' : '')}
                        onChange={(e) => {
                          const nextId = e.target.value;
                          if (nextId === '__LEGACY__') return;
                          const matched = activeStaffList.find((u: any) => String(u._id) === nextId);
                          setEditGroupForm({
                            ...editGroupForm,
                            staffId: nextId,
                            staffName: matched?.name || ''
                          });
                        }}
                        className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900 focus:outline-none focus:border-emerald-600"
                      >
                        <option value="">-- Unassigned --</option>
                        {!resolvedStaffId && editGroupForm.staffName && (
                          <option value="__LEGACY__">{editGroupForm.staffName} (Unlinked)</option>
                        )}
                        {activeStaffList.map((u: any) => (
                          <option key={u._id} value={u._id}>{u.name}</option>
                        ))}
                      </select>
                    );
                  })()}
                </div>

                <div>
                  <label className="block font-bold text-stone-800 mb-1">Group Head Leader Name</label>
                  <input
                    type="text"
                    value={editGroupForm.headName}
                    onChange={(e) => setEditGroupForm({ ...editGroupForm, headName: e.target.value })}
                    placeholder="e.g. KAVITHA.M"
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-medium text-stone-900 focus:outline-none focus:border-emerald-600"
                  />
                </div>

                <div>
                  <label className="block font-bold text-stone-800 mb-1">Group Head Phone</label>
                  <input
                    type="tel"
                    inputMode="numeric"
                    maxLength={10}
                    pattern="[0-9]{10}"
                    value={editGroupForm.headPhone}
                    onChange={(e) => setEditGroupForm({ ...editGroupForm, headPhone: sanitizePhoneInput(e.target.value) })}
                    placeholder="10-digit number"
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-mono text-stone-900 focus:outline-none focus:border-emerald-600"
                  />
                </div>

                <div>
                  <label className="block font-bold text-stone-800 mb-1">Lending Cycle</label>
                  <input
                    type="number"
                    min={1}
                    max={10}
                    value={editGroupForm.cycle || ''}
                    onChange={(e) => {
                      const v = parseInt(e.target.value, 10);
                      setEditGroupForm({ ...editGroupForm, cycle: Number.isNaN(v) ? 0 : v });
                    }}
                    onBlur={() => setEditGroupForm((prev) => ({ ...prev, cycle: Math.min(10, Math.max(1, prev.cycle || 1)) }))}
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-mono font-bold text-stone-900 focus:outline-none focus:border-emerald-600"
                  />
                </div>

                <div>
                  <label className="block font-bold text-stone-800 mb-1">Group Status</label>
                  <select
                    value={editGroupForm.status}
                    onChange={(e) => setEditGroupForm({ ...editGroupForm, status: e.target.value })}
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900 focus:outline-none focus:border-emerald-600"
                  >
                    <option value="LIVE">LIVE (Active)</option>
                    <option value="CLOSED">CLOSED (Completed)</option>
                  </select>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#cde0d3]">
                <button
                  type="button"
                  onClick={() => setIsEditModalOpen(false)}
                  className="px-4 py-2 border border-[#cde0d3] rounded-xl font-bold text-stone-700 hover:bg-[#edf5ef] transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={updateGroupMutation.isPending}
                  className="px-5 py-2 bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] hover:from-emerald-600 hover:to-[#1f6337] text-white font-bold rounded-xl shadow-md shadow-emerald-950/20 transition cursor-pointer disabled:opacity-50"
                >
                  {updateGroupMutation.isPending ? 'Saving...' : 'Save Group Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
