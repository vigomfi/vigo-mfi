import React, { useEffect, useMemo, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { 
  ArrowLeft, 
  User, 
  Phone, 
  MapPin, 
  Calendar, 
  HandCoins, 
  CheckCircle2, 
  AlertCircle,
  ShieldCheck,
  Edit3,
  X,
  ChevronDown,
  ChevronRight
} from 'lucide-react';
import { api } from '../services/api';
import { useAuth, useBranch } from '../context/appContexts';
import { usePagePermission } from '../hooks/usePagePermission';
import { useScopedState } from '../hooks/useScopedState';
import { extractBranchId, getPageCapabilities } from '../utils/permissions';
import { SortableTh } from '../components/SortableTh';
import { useTableSort } from '../utils/tableSort';
import { getInstallmentUnits, getLoanMonthlyScheduleLabel, isMonthlyLoan, formatMonthlyScheduleLabel } from '../utils/scheduleLabel';
import { formatInstallmentStatusLabel, formatLoanStatusLabel } from '../utils/loanStatusLabel';
import { formatShortCustomerId, formatShortLoanNumber, formatProductTierName, validateShortOrCanonicalCustomerId } from '../utils/loanNumber';
import { CustomerLocationModal, LocationInputField } from '../components/CustomerLocationModal';
import { buildGoogleMapsUrl, formatLocationText, parseLocationInput } from '../utils/location';
import { DetailPrevNextNav } from '../components/DetailPrevNextNav';
import { toCustomerNavItems } from '../utils/loanNavQueue';
import {
  sanitizePhoneInput,
  validateOptionalPhone10,
  formatGuardianDisplay,
  sanitizeAadhaarInput,
  sanitizeSmartCardInput,
  sanitizePanInput,
  validateAadhaar12,
  validateSmartCard12,
  validatePan10,
  validateVoterId
} from '../utils/phoneValidation';
import { AadhaarUidaiLinkButton } from '../components/AadhaarUidaiLinkButton';

export const CustomerDetail: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const queryClient = useQueryClient();
  const { selectedBranchId } = useBranch();
  const { user } = useAuth();
  const { canEdit: pageCanEdit } = usePagePermission('customers');

  const [isLocationModalOpen, setIsLocationModalOpen] = useState(false);
  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [editFormData, setEditFormData] = useState({
    customerId: '',
    name: '',
    phone: '',
    guardianRelation: '',
    spouseName: '',
    nomineeName: '',
    nomineeRelationship: 'Spouse',
    nomineePhone: '',
    address: '',
    area: '',
    locationText: '',
    smartCardNumber: '',
    aadharNumber: '',
    voterIdNumber: '',
    panNumber: '',
    status: 'ACTIVE',
    notes: ''
  });
  const [editFormError, setEditFormError] = useState('');

  const [selectedLoanId, setSelectedLoanId] = useScopedState<string | null>(null, id || '');
  const [collapsedRows, setCollapsedRows] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setIsLocationModalOpen(false);
    setIsEditModalOpen(false);
    setCollapsedRows({});
    setEditFormError('');
  }, [id]);

  const { data, isLoading, isError, error } = useQuery({
    queryKey: ['customer', id],
    queryFn: () => api.getCustomer(id!),
    enabled: !!id,
    staleTime: 5 * 60 * 1000
  });

  const { data: loanTiersData } = useQuery({
    queryKey: ['loanTiers'],
    queryFn: () => api.getLoanPresets(),
    staleTime: 5 * 60 * 1000
  });
  const dbTiers = loanTiersData?.tiers || loanTiersData?.presets || [];

  const updateCustomerMutation = useMutation({
    mutationFn: (updateData: any) => api.updateCustomer(id!, updateData),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['customer', id] });
      queryClient.invalidateQueries({ queryKey: ['customers'] });
      queryClient.invalidateQueries({ queryKey: ['customersList'] });
      queryClient.invalidateQueries({ queryKey: ['loans'] });
      queryClient.invalidateQueries({ queryKey: ['loanDetails'] });
      queryClient.invalidateQueries({ queryKey: ['collections'] });
      queryClient.invalidateQueries({ queryKey: ['groups'] });
      queryClient.invalidateQueries({ queryKey: ['dashboardMetrics'] });
      setIsEditModalOpen(false);
      setEditFormError('');
    },
    onError: (err: any) => {
      setEditFormError(err.message || 'Failed to update customer');
    }
  });

  const handleOpenEdit = () => {
    if (!customer) return;
    setEditFormData({
      customerId: formatShortCustomerId(customer.customerId || ''),
      name: customer.name || '',
      phone: customer.phone || '',
      guardianRelation: customer.guardianRelation || '',
      spouseName: customer.spouseName || '',
      nomineeName: customer.nomineeName || '',
      nomineeRelationship: customer.nomineeRelationship || 'Spouse',
      nomineePhone: customer.nomineePhone || '',
      address: customer.address || '',
      area: customer.area || '',
      locationText: formatLocationText(customer.location),
      smartCardNumber: customer.smartCardNumber || '',
      aadharNumber: customer.aadharNumber || '',
      voterIdNumber: customer.voterIdNumber || '',
      panNumber: customer.panNumber || '',
      status: customer.status || 'ACTIVE',
      notes: customer.notes || ''
    });
    setEditFormError('');
    setIsEditModalOpen(true);
  };

  const handleEditSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cidCheck = validateShortOrCanonicalCustomerId(editFormData.customerId);
    if (!cidCheck.ok) {
      setEditFormError(cidCheck.message);
      return;
    }
    if (!editFormData.name.trim()) {
      setEditFormError('Customer name is required');
      return;
    }
    const phErr = validateOptionalPhone10(editFormData.phone, 'Primary Phone Number', customer?.phone || '');
    if (phErr) {
      setEditFormError(phErr);
      return;
    }
    const nomErr = validateOptionalPhone10(editFormData.nomineePhone, 'Nominee Phone', customer?.nomineePhone || '');
    if (nomErr) {
      setEditFormError(nomErr);
      return;
    }
    const aadharErr = validateAadhaar12(editFormData.aadharNumber, { untouchedLegacyValue: customer?.aadharNumber || '' });
    if (aadharErr) {
      setEditFormError(aadharErr);
      return;
    }
    const scErr = validateSmartCard12(editFormData.smartCardNumber, { untouchedLegacyValue: customer?.smartCardNumber || '' });
    if (scErr) {
      setEditFormError(scErr);
      return;
    }
    const panErr = validatePan10(editFormData.panNumber, { untouchedLegacyValue: customer?.panNumber || '' });
    if (panErr) {
      setEditFormError(panErr);
      return;
    }
    const voterErr = validateVoterId(editFormData.voterIdNumber, { untouchedLegacyValue: customer?.voterIdNumber || '' });
    if (voterErr) {
      setEditFormError(voterErr);
      return;
    }
    const parsedLoc = editFormData.locationText.trim()
      ? parseLocationInput(editFormData.locationText)
      : null;
    if (editFormData.locationText.trim() && !parsedLoc) {
      setEditFormError('Invalid location coordinates. Enter format "lat, lng" (e.g. 10.6589, 77.0087) or a Google Maps link.');
      return;
    }
    const { locationText: _omitLoc, ...restEdit } = editFormData;
    updateCustomerMutation.mutate({ ...restEdit, location: parsedLoc });
  };

  const customer = data?.customer;
  const custCaps = customer
    ? getPageCapabilities(user, 'customers', extractBranchId(customer.branchId) || selectedBranchId)
    : { canEdit: pageCanEdit, canDelete: false };
  const canEditCustomer = custCaps.canEdit;
  const loans = data?.loans || [];
  const activeLoan = data?.activeLoan;

  // Derive effective loan ID to view: selected loan (only if still present in this customer's loans) or active loan or first loan
  const effectiveLoanId =
    (selectedLoanId && loans.some((l: any) => l._id === selectedLoanId) ? selectedLoanId : null) ||
    activeLoan?._id ||
    loans[0]?._id;

  // Fetch full details, installments and payments for the selected cycle (skip duplicate fetch when viewing default activeLoan already returned above)
  const { data: loanDetailData, isLoading: isLoanDetailLoading } = useQuery({
    queryKey: ['loanDetails', effectiveLoanId],
    queryFn: () => api.getLoan(effectiveLoanId!),
    enabled: Boolean(effectiveLoanId && (!activeLoan || String(effectiveLoanId) !== String(activeLoan._id))),
    staleTime: 5 * 60 * 1000
  });

  const isViewingDefaultActive = !effectiveLoanId || effectiveLoanId === activeLoan?._id;
  const currentLoan = loanDetailData?.loan || (loans.find((l: any) => l._id === effectiveLoanId) || activeLoan);
  const installments = loanDetailData?.installments ?? (isViewingDefaultActive ? data?.installments : []) ?? [];
  const payments = loanDetailData?.payments ?? (isViewingDefaultActive ? data?.payments : []) ?? [];

  const paymentsByInstallment = useMemo(() => {
    const map: Record<string, any[]> = {};
    const instIdByNo = new Map<number, string>();
    for (const ins of installments) {
      if (ins?._id) {
        map[String(ins._id)] = [];
        instIdByNo.set(Number(ins.installmentNumber), String(ins._id));
      }
    }
    for (const p of payments) {
      if (!p || p.isReversed) continue;
      const allocs = Array.isArray(p.allocations) ? p.allocations : [];
      if (allocs.length > 0) {
        for (const a of allocs) {
          const targetId = a.installmentId
            ? String(a.installmentId)
            : instIdByNo.get(Number(a.installmentNumber));
          if (!targetId || !map[targetId]) continue;
          map[targetId].push({
            _id: `${p._id}-${a.installmentNumber || targetId}`,
            receiptNumber: p.receiptNumber,
            paymentDate: p.paymentDate || p.createdAt,
            createdAt: p.createdAt,
            amount: a.amount ?? p.amount,
            principalPortion: a.principalPortion || 0,
            interestPortion: a.interestPortion || 0,
            savingsPortion: a.savingsPortion || 0,
            paymentMethod: p.paymentMethod || 'CASH',
            remarks: p.remarks || '',
            isSyntheticLedger: Boolean(p.isSyntheticLedger)
          });
        }
      } else if (p.isSyntheticLedger) {
        const m = String(p.receiptNumber || '').match(/LEDGER-[WM](\d+)/i);
        const targetId = m ? instIdByNo.get(Number(m[1])) : undefined;
        if (targetId && map[targetId]) {
          map[targetId].push({
            _id: p._id,
            receiptNumber: p.receiptNumber,
            paymentDate: p.paymentDate || p.createdAt,
            createdAt: p.createdAt,
            amount: p.amount || 0,
            principalPortion: 0,
            interestPortion: 0,
            savingsPortion: 0,
            paymentMethod: p.paymentMethod || 'CASH',
            remarks: p.remarks || '',
            isSyntheticLedger: true
          });
        }
      }
    }
    for (const key of Object.keys(map)) {
      map[key].sort((a, b) => {
        const tA = new Date(a.paymentDate || a.createdAt || 0).getTime();
        const tB = new Date(b.paymentDate || b.createdAt || 0).getTime();
        if (tA !== tB) return tA - tB;
        return String(a.receiptNumber || '').localeCompare(String(b.receiptNumber || ''), undefined, { numeric: true });
      });
    }
    return map;
  }, [installments, payments]);

  const { sortState: instSortState, toggleSort: toggleInstSort, sortedRows: sortedInstallments } = useTableSort(installments, {
    installmentNumber: (i: any) => Number(i.installmentNumber || 0),
    dueDate: (i: any) => i.dueDate || '',
    paidDate: (i: any) => i.paidDate || '',
    expectedAmount: (i: any) => Number(i.expectedAmount || 0),
    allocatedPrincipal: (i: any) => Number(i.allocatedPrincipal || 0),
    allocatedInterest: (i: any) => Number(i.allocatedInterest || 0),
    allocatedSavings: (i: any) => Number(i.allocatedSavings || 0),
    paidAmount: (i: any) => Number(i.paidAmount || 0),
    balanceAmount: (i: any) => Number(i.balanceAmount || 0),
    status: (i: any) => formatInstallmentStatusLabel(i.status, i.dueDate)
  });

  const { sortState: paySortState, toggleSort: togglePaySort, sortedRows: sortedPayments } = useTableSort(payments, {
    paymentDate: (p: any) => p.paymentDate || p.createdAt || '',
    amount: (p: any) => Number(p.amount || 0),
    paymentMethod: (p: any) => p.paymentMethod || '',
    receiptNumber: (p: any) => p.receiptNumber || '',
    collector: (p: any) =>
      p.collectorId?.name || p.collectorName || currentLoan?.assignedStaffId?.name || currentLoan?.assignedStaffName || currentLoan?.groupId?.staffName || 'Branch Staff',
    remarks: (p: any) => p.remarks || 'Regular payment'
  });

  if (isLoading) {
    return (
      <div className="space-y-6 animate-pulse">
        <div className="h-5 w-36 bg-stone-200 dark:bg-stone-800 rounded-md" />
        <div className="glass-skeleton p-6 rounded-2xl space-y-4">
          <div className="flex items-center gap-4">
            <div className="w-14 h-14 rounded-2xl bg-emerald-500/20" />
            <div className="space-y-2 flex-1">
              <div className="h-6 w-48 bg-stone-300 dark:bg-stone-700 rounded-md" />
              <div className="h-3.5 w-64 bg-stone-200 dark:bg-stone-800 rounded-md" />
            </div>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="h-16 bg-stone-200/70 dark:bg-stone-800/70 rounded-xl" />
            ))}
          </div>
        </div>
        <div className="glass-skeleton p-5 rounded-2xl space-y-3">
          <div className="h-4 w-44 bg-stone-300 dark:bg-stone-700 rounded-md" />
          {[0, 1, 2, 3, 4].map((r) => (
            <div key={r} className="h-9 bg-stone-200/70 dark:bg-stone-800/70 rounded-lg" />
          ))}
        </div>
      </div>
    );
  }

  if (isError) {
    return (
      <div className="glass-card p-8 rounded-2xl text-center space-y-3">
        <AlertCircle className="w-8 h-8 text-rose-500 mx-auto" />
        <h3 className="text-base font-bold text-stone-800 dark:text-white">Failed to load customer profile</h3>
        <p className="text-xs text-stone-500">{(error as any)?.message || 'Please check your connection and try again.'}</p>
        <Link to="/customers" state={{ restoreNavFilters: true }} className="text-xs text-[#1f6337] dark:text-[#ecc26a] font-bold hover:underline">
          &larr; Back to customer directory
        </Link>
      </div>
    );
  }

  if (!customer) {
    return (
      <div className="glass-card p-8 rounded-2xl text-center space-y-3">
        <AlertCircle className="w-8 h-8 text-rose-500 mx-auto" />
        <h3 className="text-base font-bold text-stone-800 dark:text-white">Customer Not Found</h3>
        <Link to="/customers" state={{ restoreNavFilters: true }} className="text-xs text-[#1f6337] dark:text-[#ecc26a] font-bold hover:underline">
          &larr; Back to customer directory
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
            to="/customers"
            state={{ restoreNavFilters: true }}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 transition"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Back to Customers</span>
          </Link>

          <DetailPrevNextNav
            entityKey="customer"
            currentId={id}
            basePath="/customers"
            fetchPage={async (qp, p) => {
              const res = await api.getCustomers({ ...qp, page: p });
              return {
                items: toCustomerNavItems(res?.customers || []),
                totalPages: Number(res?.pagination?.pages ?? 1),
                total: Number(res?.pagination?.total ?? 0)
              };
            }}
          />
        </div>

        <div className="flex items-center gap-2">
          {canEditCustomer && (
            <button
              onClick={handleOpenEdit}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-900 font-bold rounded-xl text-xs border border-amber-300 transition cursor-pointer shadow-xs"
              title="Edit all fields of customer"
            >
              <Edit3 className="w-3.5 h-3.5 text-amber-700" />
              <span>Edit Customer</span>
            </button>
          )}
        </div>
      </div>

      {/* Customer Header Banner */}
      <div className="bg-[#ffffff] p-6 rounded-2xl border border-[#cde0d3] shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-6">
        <div className="flex items-start gap-4">
          <div className="w-14 h-14 rounded-2xl bg-gradient-to-tr from-[#1f6337] via-emerald-600 to-[#2d7d46] flex items-center justify-center text-white font-black text-xl shadow-md shrink-0">
            {customer.name?.charAt(0) || <User className="w-6 h-6" />}
          </div>
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2 sm:gap-3">
              <h2 className="text-xl font-black text-stone-900">{customer.name}</h2>
              <span className="font-mono text-xs font-bold px-2 py-0.5 rounded-lg bg-[#1f6337] text-white border border-emerald-800/60 shadow-xs" title={customer.customerId}>
                {formatShortCustomerId(customer.customerId)}
              </span>
              <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${customer.status === 'ACTIVE' ? 'bg-emerald-100 text-emerald-800 border-emerald-300' : 'bg-rose-100 text-rose-800 border-rose-300'}`}>
                {customer.status}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2 sm:gap-3 text-xs pt-1">
              {customer.phone && !/^[-—\s]*$|^(no phone|n\/a|none)$/i.test(customer.phone) && (
                customer.phone.split(/[/,]/).map((rawPh: string, pIdx: number) => {
                  const trimmedPh = rawPh.trim();
                  const telDigits = trimmedPh.replace(/[^0-9+]/g, '');
                  if (!telDigits) return null;
                  return (
                    <a
                      key={pIdx}
                      href={`tel:${telDigits}`}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-[#edf5ef] hover:bg-emerald-50 text-stone-900 hover:text-emerald-800 font-bold rounded-lg border border-[#cde0d3] hover:border-emerald-300 transition cursor-pointer"
                      title={`Click to call ${customer.name} (${trimmedPh})`}
                    >
                      <Phone className="w-3 h-3 text-emerald-600" />
                      <span>{trimmedPh}</span>
                    </a>
                  );
                })
              )}
              {customer.nomineePhone && !/^[-—\s]*$|^(no phone|n\/a|none)$/i.test(customer.nomineePhone) && (() => {
                const nomName = String(customer.nomineeName || '').trim();
                const nomLabel = nomName && nomName !== '-' ? nomName : 'Nominee';
                return customer.nomineePhone.split(/[/,]/).map((rawNom: string, nIdx: number) => {
                  const trimmedNom = rawNom.trim();
                  const telDigits = trimmedNom.replace(/[^0-9+]/g, '');
                  if (!telDigits) return null;
                  return (
                    <a
                      key={`nom-${nIdx}`}
                      href={`tel:${telDigits}`}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-[#f5faf6] hover:bg-emerald-50 text-stone-700 hover:text-emerald-800 font-medium rounded-lg border border-[#cde0d3] hover:border-emerald-300 transition cursor-pointer"
                      title={`Click to call ${nomLabel} (${trimmedNom})`}
                    >
                      <Phone className="w-3 h-3 text-stone-500" />
                      <span>{nomLabel}: {trimmedNom}</span>
                    </a>
                  );
                });
              })()}
              <div className="flex items-center gap-1 text-stone-600">
                <MapPin className="w-3.5 h-3.5 text-[#1f6337] dark:text-[#ecc26a]" />
                <span>{customer.area || 'Unknown Area'}</span>
              </div>
              <div className="flex items-center gap-1 text-stone-600">
                <Calendar className="w-3.5 h-3.5 text-[#1f6337] dark:text-[#ecc26a]" />
                <span>Branch: {customer.branchId?.name || '—'}</span>
              </div>
            </div>
          </div>
        </div>

        {/* Active Group Badge */}
        <div className="bg-[#f5faf6] border border-[#cde0d3] p-4 rounded-xl text-left md:text-right">
          <p className="text-[11px] font-bold text-stone-500 uppercase tracking-wider">Allocated Group</p>
          {customer.activeGroupId ? (
            <>
              <Link
                to={`/groups/${customer.activeGroupId._id}`}
                className="text-sm font-black text-stone-900 hover:text-[#1f6337] dark:hover:text-[#ecc26a] transition block"
              >
                {customer.activeGroupId.name}
              </Link>
              <div className="flex items-center md:justify-end gap-1.5 mt-0.5 flex-wrap">
                {Number(customer.activeGroupId.groupCode) >= 90000 && (
                  <span className="px-1.5 py-0.2 rounded text-[9px] font-black uppercase bg-indigo-100 text-indigo-800">
                    BL
                  </span>
                )}
                <p className="text-xs text-[#1f6337] dark:text-[#ecc26a] font-bold uppercase">
                  Route: {customer.activeGroupId.collectionDay}
                </p>
                {formatMonthlyScheduleLabel(customer.activeGroupId) && (
                  <span className="text-[10px] font-bold text-indigo-700 dark:text-indigo-300">
                    • {formatMonthlyScheduleLabel(customer.activeGroupId)}
                  </span>
                )}
              </div>
            </>
          ) : (
            <p className="text-sm font-black text-stone-900">No Active Group</p>
          )}
        </div>
      </div>

      {/* Customer KYC & Government Identity Verification Card */}
      <div className="bg-[#ffffff] rounded-2xl border border-[#cde0d3] p-5 shadow-xs space-y-4">
        <div className="flex items-center justify-between border-b border-[#dcebe0] pb-3">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="w-5 h-5 text-amber-700" />
            <div>
              <h3 className="text-sm font-black text-stone-900 uppercase tracking-wide">Customer KYC & Identity Documents</h3>
              <p className="text-[11px] text-stone-500 font-medium">Permanent identification credentials and family nominee records</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <AadhaarUidaiLinkButton aadhaar={customer.aadharNumber} phone={customer.phone} />
            <span className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold ${
              customer.aadharNumber || customer.smartCardNumber
                ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                : 'bg-amber-100 text-amber-900 border border-amber-300'
            }`}>
              <CheckCircle2 className="w-3 h-3 text-emerald-700" />
              <span>{customer.aadharNumber || customer.smartCardNumber ? 'KYC Documented' : 'KYC Pending'}</span>
            </span>
          </div>
        </div>

        {/* 4 Identity Document Cards */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
          <div className="bg-[#f5faf6] p-3 rounded-xl border border-[#cde0d3]">
            <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">1. Smart Card Number</p>
            <p className="font-mono font-bold text-stone-900 text-sm mt-1">
              {customer.smartCardNumber || 'Not recorded'}
            </p>
          </div>
          <div className="bg-[#f5faf6] p-3 rounded-xl border border-[#cde0d3]">
            <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">2. Aadhaar Number</p>
            <p className="font-mono font-bold text-stone-900 text-sm mt-1">
              {customer.aadharNumber || 'Not recorded'}
            </p>
          </div>
          <div className="bg-[#f5faf6] p-3 rounded-xl border border-[#cde0d3]">
            <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">3. Voter ID Number</p>
            <p className="font-mono font-bold text-stone-900 text-sm mt-1">
              {customer.voterIdNumber || 'Not recorded'}
            </p>
          </div>
          <div className="bg-[#f5faf6] p-3 rounded-xl border border-[#cde0d3]">
            <p className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">4. PAN Card Number</p>
            <p className="font-mono font-bold text-stone-900 text-sm mt-1 uppercase">
              {customer.panNumber || 'Not recorded'}
            </p>
          </div>
        </div>

        {/* Family & Nominee Details */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs pt-1 border-t border-[#dcebe0]">
          <div className="bg-[#edf5ef] p-3 rounded-xl border border-[#cde0d3]">
            <span className="text-[10px] font-bold text-stone-500 uppercase block mb-1">Spouse / Father Name</span>
            <span className="font-bold text-stone-900 text-sm">
              {formatGuardianDisplay(customer.spouseName, customer.guardianRelation) || '—'}
            </span>
          </div>
          <div className="bg-[#edf5ef] p-3 rounded-xl border border-[#cde0d3]">
            <span className="text-[10px] font-bold text-stone-500 uppercase block mb-1">Nominee & Relationship</span>
            <span className="font-bold text-stone-900 text-sm">
              {customer.nomineeName ? `${customer.nomineeName} (${customer.nomineeRelationship || 'Spouse'})` : '—'}
            </span>
          </div>
          <div className="bg-[#edf5ef] p-3 rounded-xl border border-[#cde0d3]">
            <div className="flex items-center justify-between gap-2 mb-1">
              <span className="text-[10px] font-bold text-stone-500 uppercase">Residential Address &amp; Location</span>
              {canEditCustomer && (
                <button
                  type="button"
                  onClick={() => setIsLocationModalOpen(true)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-100 hover:bg-emerald-200 text-emerald-900 border border-emerald-300 transition cursor-pointer"
                  title="Edit customer location by typing coordinates or using GPS"
                >
                  <Edit3 className="w-2.5 h-2.5" />
                  <span>{customer.location?.lat != null ? 'Edit Location' : 'Add Location'}</span>
                </button>
              )}
            </div>
            <span className="font-medium text-stone-800 text-xs block">
              {customer.address ? `${customer.address}, ${customer.area}` : customer.area || '—'}
            </span>
            {customer.location?.lat != null && customer.location?.lng != null && (
              <div className="mt-1.5 flex items-center gap-2">
                <a
                  href={buildGoogleMapsUrl(customer.location)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-sky-50 hover:bg-sky-100 text-sky-800 border border-sky-200 text-[11px] font-bold transition"
                  title={`Open Location (${Number(customer.location.lat).toFixed(5)}, ${Number(customer.location.lng).toFixed(5)})`}
                >
                  <MapPin className="w-3.5 h-3.5" />
                  <span className="font-mono">{Number(customer.location.lat).toFixed(5)}, {Number(customer.location.lng).toFixed(5)}</span>
                </a>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Loan Cycles Section */}
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold text-slate-800 flex items-center gap-2">
            <HandCoins className="w-4 h-4 text-brand-600" />
            <span>Loan Cycle History ({loans.length})</span>
          </h3>
          <Link
            to={`/loans?customerId=${customer._id}`}
            className="text-xs font-semibold text-brand-600 hover:underline"
          >
            Apply New Loan Cycle
          </Link>
        </div>

        {/* Quick Cycle Switcher Tabs */}
        {loans.length > 1 && (
          <div className="flex items-center gap-2 overflow-x-auto pb-1">
            <span className="text-xs font-bold text-slate-500 mr-1">Switch Cycle:</span>
            {loans.map((l: any) => {
              const isSelected = effectiveLoanId === l._id;
              return (
                <button
                  key={l._id}
                  onClick={() => setSelectedLoanId(l._id)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center gap-2 cursor-pointer ${
                    isSelected
                      ? 'bg-brand-600 text-white shadow-xs'
                      : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <span>Cycle {l.cycle} ({formatLoanStatusLabel(l.status)})</span>
                  <span className={`text-[10px] px-1.5 py-0.2 rounded font-mono ${isSelected ? 'bg-brand-700 text-white' : 'bg-slate-100 text-slate-600'}`}>
                    ₹{l.principal?.toLocaleString('en-IN')}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {loans.length === 0 ? (
            <div className="col-span-full glass-card p-6 rounded-xl text-center text-xs text-stone-500">
              No loan cycles recorded for this customer yet.
            </div>
          ) : loans.map((l: any) => {
            const isSelected = effectiveLoanId === l._id;
            return (
              <div
                key={l._id}
                onClick={() => setSelectedLoanId(l._id)}
                className={`p-4 rounded-xl border transition cursor-pointer relative ${
                  isSelected
                    ? 'bg-emerald-50/70 dark:bg-[#173122] border-[#1f6337] dark:border-[#ecc26a] shadow-md ring-2 ring-[#1f6337]/40 dark:ring-[#ecc26a]/40'
                    : 'bg-white border-[#cde0d3] hover:border-[#1f6337]/50'
                }`}
              >
                <div className="flex items-center justify-between mb-2">
                  <span title={l.loanNumber} className="font-mono text-xs font-bold text-stone-700">{formatShortLoanNumber(l.loanNumber)}</span>
                  <div className="flex items-center gap-1.5">
                    {isSelected && (
                      <span className="bg-[#1f6337] text-white text-[10px] font-bold px-2 py-0.5 rounded-full">
                        Selected
                      </span>
                    )}
                    <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                      l.status === 'ACTIVE' ? 'bg-emerald-100 text-emerald-800' :
                      l.status === 'CLOSED' || l.status === 'SETTLED' ? 'bg-stone-200 text-stone-700' :
                      l.status === 'CLOSED_OD' || l.status === 'OVERDUE' ? 'bg-rose-100 text-rose-800' :
                      l.status === 'BAD_DEBT' ? 'bg-purple-100 text-purple-900' :
                      'bg-amber-100 text-amber-800'
                    }`}>
                      {formatLoanStatusLabel(l.status)}
                    </span>
                  </div>
                </div>
                <p className="text-xs text-stone-500">Cycle {l.cycle} &bull; {formatProductTierName(l.productType, l.principal, l.tenureWeeks, dbTiers, l.interestAmount)}</p>
                {(l.groupId?.collectionDay || l.collectionDay || l.groupId?.name || l.groupName) && (
                  <div className="flex items-center gap-1.5 flex-wrap mt-1">
                    {(l.groupId?.collectionDay || l.collectionDay) && (
                      <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[9px] font-bold uppercase bg-amber-100 text-amber-900 border border-amber-300">
                        {l.groupId?.collectionDay || l.collectionDay}
                      </span>
                    )}
                    {(l.groupId?.name || l.groupName) && (
                      <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[9px] font-bold uppercase bg-stone-100 text-stone-800 border border-stone-300">
                        {l.groupId?.name || l.groupName}
                      </span>
                    )}
                    {getLoanMonthlyScheduleLabel(l) && (
                      <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[9px] font-bold uppercase bg-indigo-100 text-indigo-800 border border-indigo-300">
                        {getLoanMonthlyScheduleLabel(l)}
                      </span>
                    )}
                  </div>
                )}
                <div className="mt-3 grid grid-cols-2 gap-2 text-xs pt-2 border-t border-slate-100">
                  <div>
                    <p className="text-[10px] text-slate-400">Principal</p>
                    <p className="font-bold text-slate-800">₹{l.principal?.toLocaleString('en-IN')}</p>
                  </div>
                  <div>
                    <p className="text-[10px] text-slate-400">Total Payable</p>
                    <p className="font-bold text-slate-800">₹{l.totalPayable?.toLocaleString('en-IN')}</p>
                  </div>
                  <div>
                    <p className="text-[10px] text-slate-400">Paid to date</p>
                    <p className="font-bold text-emerald-600">₹{l.totalPaid?.toLocaleString('en-IN')}</p>
                  </div>
                  <div>
                    <p className="text-[10px] text-slate-400">Balance</p>
                    <p className="font-bold text-rose-600">₹{l.outstandingTotal?.toLocaleString('en-IN')}</p>
                  </div>
                </div>
                <div className="mt-3 pt-2 border-t border-slate-100 flex items-center justify-between text-xs">
                  <span className="text-[11px] font-semibold text-slate-400">
                    {isSelected ? 'Viewing this schedule below' : 'Click to view schedule'}
                  </span>
                  <Link
                    to={`/loans/${l._id}`}
                    onClick={(e) => e.stopPropagation()}
                    className="font-semibold text-brand-600 hover:text-brand-800"
                  >
                    Manage &rarr;
                  </Link>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Selected Loan Amortization Schedule */}
      {currentLoan && (
        <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
          <div className="p-4 bg-slate-50 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h3 title={currentLoan.loanNumber} className="text-sm font-bold text-slate-800">
                  Repayment Schedule — Cycle {currentLoan.cycle} ({formatShortLoanNumber(currentLoan.loanNumber)})
                </h3>
                <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                  currentLoan.status === 'ACTIVE' ? 'bg-emerald-100 text-emerald-800' :
                  currentLoan.status === 'CLOSED' ? 'bg-slate-100 text-slate-600' :
                  'bg-amber-100 text-amber-800'
                }`}>
                  {formatLoanStatusLabel(currentLoan.status)}
                </span>
                {getLoanMonthlyScheduleLabel(currentLoan) && (
                  <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-indigo-100 text-indigo-800 border border-indigo-300">
                    {getLoanMonthlyScheduleLabel(currentLoan)}
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500">
                Principal ₹{currentLoan.principal?.toLocaleString('en-IN')} &bull; Total Payable ₹{currentLoan.totalPayable?.toLocaleString('en-IN')} across {currentLoan.tenureWeeks} {isMonthlyLoan(currentLoan) ? 'months' : 'weeks'}
              </p>
            </div>
            <div className="text-right">
              <span className="text-xs text-slate-500 font-medium">Outstanding Balance: </span>
              <span className="text-sm font-bold text-rose-600">₹{currentLoan.outstandingTotal?.toLocaleString('en-IN')}</span>
            </div>
          </div>
          <div className="overflow-x-auto overflow-y-auto max-h-96">
            <table className="w-full min-w-[700px] text-left text-[11px] table-auto">
              <thead className="bg-slate-100 text-slate-600 text-[10px] font-semibold uppercase tracking-wide sticky top-0 border-b border-slate-200 z-10">
                <tr>
                  <SortableTh label={getInstallmentUnits(currentLoan).shortAbbr} sortKey="installmentNumber" sortState={instSortState} onSort={toggleInstSort} className="!px-2 py-2 whitespace-nowrap" />
                  <SortableTh label="Due Date" sortKey="dueDate" sortState={instSortState} onSort={toggleInstSort} className="!px-2 py-2 whitespace-nowrap" />
                  <SortableTh label="Collected Date" sortKey="paidDate" sortState={instSortState} onSort={toggleInstSort} className="!px-2 py-2 whitespace-nowrap" />
                  <SortableTh label="Expected" sortKey="expectedAmount" sortState={instSortState} onSort={toggleInstSort} className="!px-2 py-2 whitespace-nowrap" defaultDir="desc" />
                  <SortableTh label="Principal" sortKey="allocatedPrincipal" sortState={instSortState} onSort={toggleInstSort} className="!px-2 py-2 whitespace-nowrap" defaultDir="desc" />
                  <SortableTh label="Interest" sortKey="allocatedInterest" sortState={instSortState} onSort={toggleInstSort} className="!px-2 py-2 whitespace-nowrap" defaultDir="desc" />
                  <SortableTh label="Savings" sortKey="allocatedSavings" sortState={instSortState} onSort={toggleInstSort} className="!px-2 py-2 whitespace-nowrap" defaultDir="desc" />
                  <SortableTh label="Paid" sortKey="paidAmount" sortState={instSortState} onSort={toggleInstSort} className="!px-2 py-2 whitespace-nowrap" defaultDir="desc" />
                  <SortableTh label="Balance" sortKey="balanceAmount" sortState={instSortState} onSort={toggleInstSort} className="!px-2 py-2 whitespace-nowrap" defaultDir="desc" />
                  <SortableTh label="Status" sortKey="status" sortState={instSortState} onSort={toggleInstSort} align="right" className="!px-2 py-2 whitespace-nowrap" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {isLoanDetailLoading ? (
                  <tr>
                    <td colSpan={10} className="text-center py-8 text-stone-400">
                      Loading cycle installment schedule...
                    </td>
                  </tr>
                ) : sortedInstallments.map((inst: any) => {
                  const displayStatus = formatInstallmentStatusLabel(inst.status, inst.dueDate);
                  const instPayments = paymentsByInstallment[String(inst._id)] || [];
                  const hasMulti = instPayments.length > 1;
                  const isExpanded = !collapsedRows[String(inst._id)];
                  return (
                  <React.Fragment key={inst._id}>
                  <tr className={`transition ${hasMulti ? 'bg-amber-50/30 hover:bg-amber-50/50 dark:bg-amber-950/20' : 'hover:bg-slate-50/80'}`}>
                    <td className="px-2 py-2 font-mono font-bold text-slate-700 whitespace-nowrap">
                      <div className="flex items-center gap-1">
                        {hasMulti && (
                          <button
                            type="button"
                            onClick={() => setCollapsedRows((prev) => ({ ...prev, [String(inst._id)]: !prev[String(inst._id)] }))}
                            className="p-0.5 rounded bg-amber-100 hover:bg-amber-200 text-amber-950 transition cursor-pointer"
                            title={isExpanded ? 'Hide partial payments' : 'Show partial payments'}
                          >
                            {isExpanded ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
                          </button>
                        )}
                        <span>{getInstallmentUnits(currentLoan).shortCode}{inst.installmentNumber}</span>
                      </div>
                    </td>
                    <td className="px-2 py-2 text-slate-600 font-mono whitespace-nowrap">
                      {new Date(inst.dueDate).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })}
                    </td>
                    <td className="px-2 py-2 font-mono whitespace-nowrap">
                      {hasMulti ? (
                        <div className="flex flex-col gap-0.5">
                          <div className="flex items-center gap-1">
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-black bg-amber-200 text-amber-950 border border-amber-300">
                              {instPayments.length} Collections
                            </span>
                            <button
                              type="button"
                              onClick={() => setCollapsedRows((prev) => ({ ...prev, [String(inst._id)]: !prev[String(inst._id)] }))}
                              className="text-[10px] font-bold text-amber-800 hover:underline cursor-pointer"
                            >
                              {isExpanded ? 'Hide' : 'Show'}
                            </button>
                          </div>
                          {inst.paidDate && (
                            <span className="text-[10px] text-emerald-700 font-medium">
                              Latest: {new Date(inst.paidDate).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })}
                            </span>
                          )}
                        </div>
                      ) : inst.paidDate ? (
                        <span className="text-emerald-700 font-medium">{new Date(inst.paidDate).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })}</span>
                      ) : (
                        <span className="text-slate-400 dark:text-stone-500">—</span>
                      )}
                    </td>
                    <td className="px-2 py-2 font-bold text-slate-800 whitespace-nowrap">₹{(inst.expectedAmount ?? 0).toLocaleString('en-IN')}</td>
                    <td className="px-2 py-2 text-slate-500 whitespace-nowrap">₹{(inst.allocatedPrincipal ?? 0).toLocaleString('en-IN')}</td>
                    <td className="px-2 py-2 text-slate-500 whitespace-nowrap">₹{(inst.allocatedInterest ?? 0).toLocaleString('en-IN')}</td>
                    <td className="px-2 py-2 text-slate-500 whitespace-nowrap">₹{(inst.allocatedSavings ?? 0).toLocaleString('en-IN')}</td>
                    <td className="px-2 py-2 text-emerald-600 font-semibold whitespace-nowrap">₹{(inst.paidAmount ?? 0).toLocaleString('en-IN')}</td>
                    <td className="px-2 py-2 text-rose-600 font-semibold whitespace-nowrap">₹{(inst.balanceAmount ?? 0).toLocaleString('en-IN')}</td>
                    <td className="px-2 py-2 text-right whitespace-nowrap">
                      <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold ${
                        displayStatus === 'PAID' ? 'bg-emerald-100 text-emerald-800' :
                        displayStatus === 'BAD_DEBT' ? 'bg-purple-100 text-purple-900 border border-purple-300 font-black' :
                        displayStatus === 'OVERDUE' ? 'bg-rose-100 text-rose-800 border border-rose-300 font-black' :
                        displayStatus === 'PARTIAL' ? 'bg-amber-100 text-amber-800' :
                        displayStatus === 'DISCOUNT' ? 'bg-purple-100 text-purple-800 border border-purple-300 font-black' :
                        displayStatus === 'WAIVED' ? 'bg-indigo-100 text-indigo-800 border border-indigo-200' :
                        displayStatus === 'UPCOMING' ? 'bg-sky-200 text-sky-900 border border-sky-300 dark:bg-sky-900/70 dark:text-sky-200 dark:border-sky-600' :
                        'bg-slate-100 text-slate-600'
                      }`}>
                        {displayStatus === 'PAID' && <CheckCircle2 className="w-2.5 h-2.5" />}
                        <span className={
                          displayStatus === 'PAID' ? 'text-emerald-800 dark:!text-emerald-300' :
                          displayStatus === 'BAD_DEBT' ? 'text-purple-900 dark:!text-purple-300' :
                          displayStatus === 'OVERDUE' ? 'text-rose-800 dark:!text-rose-300' :
                          displayStatus === 'PARTIAL' ? 'text-amber-800 dark:!text-amber-300' :
                          displayStatus === 'DISCOUNT' ? 'text-purple-800 dark:!text-purple-300' :
                          displayStatus === 'WAIVED' ? 'text-indigo-800 dark:!text-indigo-300' :
                          displayStatus === 'UPCOMING' ? 'text-sky-900 dark:!text-sky-200' :
                          'text-slate-600 dark:!text-stone-300'
                        }>{displayStatus}</span>
                      </span>
                    </td>
                  </tr>
                  {hasMulti && isExpanded && instPayments.map((p: any, pIdx: number) => {
                    const hasPortions = (p.principalPortion || 0) > 0 || (p.interestPortion || 0) > 0 || (p.savingsPortion || 0) > 0;
                    return (
                      <tr
                        key={p._id || `${inst._id}-part-${pIdx}`}
                        className="bg-amber-50/40 hover:bg-amber-100/40 dark:bg-amber-950/30 text-[11px] transition"
                      >
                        <td className="px-2 py-1.5 pl-5 font-mono font-bold text-amber-950 dark:text-amber-200 whitespace-nowrap">
                          <span className="inline-flex items-center gap-1">
                            <span className="text-amber-600 font-black">↳</span>
                            <span className="px-1.5 py-0.5 rounded bg-amber-200/80 text-[10px] font-black text-amber-950">
                              Part {pIdx + 1}
                            </span>
                          </span>
                        </td>
                        <td className="px-2 py-1.5 text-slate-400 font-mono whitespace-nowrap">
                          {new Date(inst.dueDate).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })}
                        </td>
                        <td className="px-2 py-1.5 font-mono whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <span className="text-emerald-700 font-semibold">
                              {new Date(p.paymentDate).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' })}
                            </span>
                            <span className="text-[9px] font-black uppercase bg-stone-100 text-stone-700 px-1 py-0.5 rounded border border-stone-200">
                              {p.paymentMethod || 'CASH'}
                            </span>
                            {p.receiptNumber && (
                              <span className="text-[10px] text-amber-900 font-semibold">
                                {p.receiptNumber}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-2 py-1.5 text-slate-400 whitespace-nowrap">—</td>
                        <td className="px-2 py-1.5 text-slate-500 whitespace-nowrap">
                          {hasPortions || !p.isSyntheticLedger ? `₹${(p.principalPortion || 0).toLocaleString('en-IN')}` : '—'}
                        </td>
                        <td className="px-2 py-1.5 text-slate-500 whitespace-nowrap">
                          {hasPortions || !p.isSyntheticLedger ? `₹${(p.interestPortion || 0).toLocaleString('en-IN')}` : '—'}
                        </td>
                        <td className="px-2 py-1.5 text-slate-500 whitespace-nowrap">
                          {hasPortions || !p.isSyntheticLedger ? `₹${(p.savingsPortion || 0).toLocaleString('en-IN')}` : '—'}
                        </td>
                        <td className="px-2 py-1.5 text-emerald-700 font-bold whitespace-nowrap">
                          ₹{(p.amount || 0).toLocaleString('en-IN')}
                        </td>
                        <td className="px-2 py-1.5 text-slate-400 whitespace-nowrap">—</td>
                        <td className="px-2 py-1.5 text-right whitespace-nowrap">
                          <span
                            className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-900 border border-amber-300"
                            title={p.remarks || `Part ${pIdx + 1} collection`}
                          >
                            COLLECTED
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                  </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Payment & Collection History */}
      <div className="bg-[#ffffff] rounded-2xl border border-[#cde0d3] shadow-xs overflow-hidden">
        <div className="p-4 bg-[#edf5ef] border-b border-[#cde0d3] flex items-center justify-between">
          <h3 className="text-sm font-black text-stone-900 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-700" />
            <span>Repayment Collections{currentLoan ? ` — Cycle ${currentLoan.cycle}` : ''} ({payments.length})</span>
          </h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#f2f8f4] text-[#164b29] font-bold uppercase tracking-wider border-b border-[#cde0d3]">
              <tr>
                <SortableTh label="Payment Date" sortKey="paymentDate" sortState={paySortState} onSort={togglePaySort} className="py-2.5" defaultDir="desc" />
                <SortableTh label="Amount Collected" sortKey="amount" sortState={paySortState} onSort={togglePaySort} className="py-2.5" defaultDir="desc" />
                <SortableTh label="Method" sortKey="paymentMethod" sortState={paySortState} onSort={togglePaySort} className="py-2.5" />
                <SortableTh label="Receipt #" sortKey="receiptNumber" sortState={paySortState} onSort={togglePaySort} className="py-2.5" />
                <SortableTh label="Collector" sortKey="collector" sortState={paySortState} onSort={togglePaySort} className="py-2.5" />
                <SortableTh label="Notes / Status" sortKey="remarks" sortState={paySortState} onSort={togglePaySort} className="py-2.5" />
              </tr>
            </thead>
            <tbody className="divide-y divide-[#dcebe0]">
              {sortedPayments.length > 0 ? (
                sortedPayments.map((p: any) => (
                  <tr key={p._id} className="hover:bg-[#f2f8f4] transition">
                    <td className="px-4 py-2.5 text-stone-700 font-mono font-medium">
                      {new Date(p.paymentDate || p.createdAt).toLocaleDateString('en-IN', {
                        timeZone: 'Asia/Kolkata',
                        day: '2-digit',
                        month: 'short',
                        year: 'numeric'
                      })}
                    </td>
                    <td className="px-4 py-2.5 font-black text-emerald-700 text-sm">₹{p.amount?.toLocaleString('en-IN')}</td>
                    <td className="px-4 py-2.5">
                      <span className="inline-block px-2 py-0.5 rounded-md bg-[#edf5ef] border border-[#cde0d3] text-stone-800 text-[10px] font-mono font-bold uppercase">
                        {p.paymentMethod}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 font-mono text-stone-600 font-medium">{p.receiptNumber || '-'}</td>
                    <td className="px-4 py-2.5 text-stone-700 font-medium">
                      {p.collectorId?.name || p.collectorName || currentLoan?.assignedStaffId?.name || currentLoan?.assignedStaffName || currentLoan?.groupId?.staffName || 'Branch Staff'}
                    </td>
                    <td className="px-4 py-2.5 text-stone-500 italic">{p.remarks || 'Regular payment'}</td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={6} className="text-center py-6 text-stone-400 font-medium">
                    No payment collections recorded for this customer yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
      {/* Edit Customer Modal (Manager & Admin - All Fields) */}
      {isEditModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/70 p-4 overflow-y-auto">
          <div className="bg-[#ffffff] rounded-2xl max-w-2xl w-full p-6 space-y-4 shadow-2xl border border-emerald-900/30 my-8 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-[#cde0d3] pb-3">
              <div>
                <h3 className="text-base font-black text-stone-900 flex items-center gap-2">
                  <Edit3 className="w-5 h-5 text-amber-700" />
                  <span>Edit Customer: {customer.name}</span>
                </h3>
                <p className="text-xs text-stone-500 font-medium mt-0.5">
                  Update customer records, nominee contact, KYC documents, and account status.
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

            {editFormError && (
              <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 p-2.5 rounded-xl font-medium">
                {editFormError}
              </p>
            )}

            <form onSubmit={handleEditSubmit} className="space-y-4 text-xs">
              {/* Section 1: Basic Information */}
              <div className="space-y-3">
                <h4 className="font-bold text-[#164b29] uppercase tracking-wider text-[11px] border-b border-[#dcebe0] pb-1">
                  1. Customer Basic Information
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="sm:col-span-2">
                    <label className="block font-bold text-stone-800 mb-1">
                      Customer ID / Number * <span className="text-[10px] font-medium text-amber-800">(Auto-updates linked Loan numbers)</span>
                    </label>
                    <input
                      type="text"
                      required
                      value={editFormData.customerId}
                      onChange={(e) => setEditFormData({ ...editFormData, customerId: e.target.value.toUpperCase() })}
                      placeholder="e.g. CUST-0045"
                      className="w-full px-3 py-2 bg-white border border-[#ded3be] rounded-xl font-mono font-bold uppercase text-stone-900 focus:outline-none focus:border-amber-600"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-stone-800 mb-1">Customer Full Name *</label>
                    <input
                      type="text"
                      required
                      value={editFormData.name}
                      onChange={(e) => setEditFormData({ ...editFormData, name: e.target.value })}
                      className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900 focus:outline-none focus:border-emerald-600"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-stone-800 mb-1">Primary Phone Number</label>
                    <input
                      type="tel"
                      inputMode="numeric"
                      maxLength={10}
                      pattern="[0-9]{10}"
                      value={editFormData.phone}
                      onChange={(e) => setEditFormData({ ...editFormData, phone: sanitizePhoneInput(e.target.value) })}
                      placeholder="10-digit mobile"
                      className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-mono text-stone-900 focus:outline-none focus:border-emerald-600"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-stone-800 mb-1">Husband / Father Name</label>
                    <div className="flex gap-2">
                      <select
                        value={editFormData.guardianRelation}
                        onChange={(e) => setEditFormData({ ...editFormData, guardianRelation: e.target.value })}
                        className="w-24 shrink-0 px-2 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900 focus:outline-none focus:border-emerald-600"
                      >
                        <option value="">—</option>
                        <option value="W/O">W/O</option>
                        <option value="D/O">D/O</option>
                        <option value="S/O">S/O</option>
                        <option value="C/O">C/O</option>
                      </select>
                      <input
                        type="text"
                        value={editFormData.spouseName}
                        onChange={(e) => setEditFormData({ ...editFormData, spouseName: e.target.value })}
                        placeholder="Spouse / Father Name"
                        className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-medium text-stone-900 focus:outline-none focus:border-emerald-600"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block font-bold text-stone-800 mb-1">Operational Area / Village</label>
                    <input
                      type="text"
                      value={editFormData.area}
                      onChange={(e) => setEditFormData({ ...editFormData, area: e.target.value })}
                      placeholder="e.g. PONNAYUR, SOMANDURAI"
                      className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-medium text-stone-900 focus:outline-none focus:border-emerald-600"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <LocationInputField
                      label="Customer Location (Lat, Lng)"
                      value={editFormData.locationText}
                      onChange={(val) => setEditFormData({ ...editFormData, locationText: val })}
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block font-bold text-stone-800 mb-1">Residential Address</label>
                    <textarea
                      rows={2}
                      value={editFormData.address}
                      onChange={(e) => setEditFormData({ ...editFormData, address: e.target.value })}
                      placeholder="Complete residential address..."
                      className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-medium text-stone-900 focus:outline-none focus:border-emerald-600"
                    />
                  </div>
                </div>
              </div>

              {/* Section 2: Nominee Details */}
              <div className="space-y-3">
                <h4 className="font-bold text-[#164b29] uppercase tracking-wider text-[11px] border-b border-[#dcebe0] pb-1">
                  2. Family / Nominee Details
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block font-bold text-stone-800 mb-1">Nominee Name</label>
                    <input
                      type="text"
                      value={editFormData.nomineeName}
                      onChange={(e) => setEditFormData({ ...editFormData, nomineeName: e.target.value })}
                      placeholder="Nominee full name"
                      className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-medium text-stone-900 focus:outline-none focus:border-emerald-600"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-stone-800 mb-1">Relationship</label>
                    <select
                      value={editFormData.nomineeRelationship}
                      onChange={(e) => setEditFormData({ ...editFormData, nomineeRelationship: e.target.value })}
                      className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900 focus:outline-none focus:border-emerald-600"
                    >
                      <option value="Spouse">Spouse (Husband / Wife)</option>
                      <option value="Mother">Mother</option>
                      <option value="Father">Father</option>
                      <option value="Son">Son</option>
                      <option value="Daughter">Daughter</option>
                      <option value="Brother">Brother</option>
                      <option value="Sister">Sister</option>
                      <option value="Other">Other</option>
                      {editFormData.nomineeRelationship &&
                        !['Spouse', 'Mother', 'Father', 'Son', 'Daughter', 'Brother', 'Sister', 'Other'].includes(editFormData.nomineeRelationship) && (
                          <option value={editFormData.nomineeRelationship}>{editFormData.nomineeRelationship}</option>
                      )}
                    </select>
                  </div>
                  <div>
                    <label className="block font-bold text-stone-800 mb-1">Nominee Phone</label>
                    <input
                      type="tel"
                      inputMode="numeric"
                      maxLength={10}
                      pattern="[0-9]{10}"
                      value={editFormData.nomineePhone}
                      onChange={(e) => setEditFormData({ ...editFormData, nomineePhone: sanitizePhoneInput(e.target.value) })}
                      placeholder="10-digit mobile"
                      className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-mono text-stone-900 focus:outline-none focus:border-emerald-600"
                    />
                  </div>
                </div>
              </div>

              {/* Section 3: KYC & Identity Documents */}
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2 border-b border-[#dcebe0] pb-1">
                  <h4 className="font-bold text-[#164b29] uppercase tracking-wider text-[11px] flex items-center gap-1.5">
                    <ShieldCheck className="w-3.5 h-3.5 text-amber-700" />
                    <span>3. KYC & Government Identification Credentials</span>
                  </h4>
                  <AadhaarUidaiLinkButton aadhaar={editFormData.aadharNumber} phone={editFormData.phone || customer?.phone} />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block font-bold text-stone-800 mb-1">Smart Card (Ration Card) # (12 Chars)</label>
                    <input
                      type="text"
                      maxLength={12}
                      value={editFormData.smartCardNumber}
                      onChange={(e) => setEditFormData({ ...editFormData, smartCardNumber: sanitizeSmartCardInput(e.target.value) })}
                      placeholder="12-character Smart Card"
                      className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-mono uppercase text-stone-900 focus:outline-none focus:border-emerald-600"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-stone-800 mb-1">Aadhaar Card # (12 Digits)</label>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={editFormData.aadharNumber}
                      onChange={(e) => setEditFormData({ ...editFormData, aadharNumber: sanitizeAadhaarInput(e.target.value) })}
                      placeholder="12-digit Aadhaar"
                      className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-mono text-stone-900 focus:outline-none focus:border-emerald-600"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-stone-800 mb-1">Voter ID Card #</label>
                    <input
                      type="text"
                      value={editFormData.voterIdNumber}
                      onChange={(e) => setEditFormData({ ...editFormData, voterIdNumber: e.target.value.toUpperCase() })}
                      placeholder="e.g. TN/12/084/102948"
                      className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-mono uppercase text-stone-900 focus:outline-none focus:border-emerald-600"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-stone-800 mb-1">PAN Card # (10 Chars)</label>
                    <input
                      type="text"
                      maxLength={10}
                      value={editFormData.panNumber}
                      onChange={(e) => setEditFormData({ ...editFormData, panNumber: sanitizePanInput(e.target.value) })}
                      placeholder="10-char PAN (e.g. ABCDE1234F)"
                      className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-mono uppercase text-stone-900 focus:outline-none focus:border-emerald-600"
                    />
                  </div>
                </div>
              </div>

              {/* Section 4: Status & Notes */}
              <div className="space-y-3">
                <h4 className="font-bold text-[#164b29] uppercase tracking-wider text-[11px] border-b border-[#dcebe0] pb-1">
                  4. Status & Verification Remarks
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block font-bold text-stone-800 mb-1">Account Status</label>
                    <select
                      value={editFormData.status}
                      onChange={(e) => setEditFormData({ ...editFormData, status: e.target.value })}
                      className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900 focus:outline-none focus:border-emerald-600"
                    >
                      <option value="ACTIVE">ACTIVE</option>
                      <option value="INACTIVE">INACTIVE</option>
                      <option value="BLOCKED">BLOCKED</option>
                    </select>
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block font-bold text-stone-800 mb-1">Internal Notes / KYC Remarks</label>
                    <input
                      type="text"
                      value={editFormData.notes}
                      onChange={(e) => setEditFormData({ ...editFormData, notes: e.target.value })}
                      placeholder="Any additional customer remarks..."
                      className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-medium text-stone-900 focus:outline-none focus:border-emerald-600"
                    />
                  </div>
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
                  disabled={updateCustomerMutation.isPending}
                  className="px-5 py-2 bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] hover:from-emerald-600 hover:to-[#1f6337] text-white font-bold rounded-xl shadow-md shadow-emerald-950/20 transition cursor-pointer disabled:opacity-50"
                >
                  {updateCustomerMutation.isPending ? 'Saving Changes...' : 'Save All Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      <CustomerLocationModal
        customer={isLocationModalOpen ? customer : null}
        onClose={() => setIsLocationModalOpen(false)}
      />
    </div>
  );
};
