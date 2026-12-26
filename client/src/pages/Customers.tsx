import React, { useMemo, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation } from 'react-router-dom';
import { getRestoredNavFilters, saveEntityNavContext, toCustomerNavItems, LoanNavContext } from '../utils/loanNavQueue';
import { useDebounce } from '../hooks/useDebounce';
import { usePagePermission } from '../hooks/usePagePermission';
import { extractBranchId, getPageCapabilities } from '../utils/permissions';
import { useProgressiveRender } from '../utils/useProgressiveRender';
import {
  Users,
  Search,
  Plus,
  Phone,
  ArrowUpRight,
  CheckCircle2,
  Edit3,
  ShieldCheck,
  X,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  Filter,
  AlertCircle,
  GitMerge,
  AlertTriangle,
  FileSpreadsheet,
  MapPin
} from 'lucide-react';
import { api, API_BASE } from '../services/api';
import { authStorage } from '../utils/authStorage';
import { getIstDateString } from '../utils/dateUtils';
import { useBranch, useAuth } from '../context/appContexts';
import { GlassStatCardSkeleton } from '../components/GlassStatCardSkeleton';
import { GlassTableSkeleton } from '../components/GlassTableSkeleton';
import { ShowFilterBar } from '../components/ShowFilterBar';
import { formatMonthlyScheduleLabel } from '../utils/scheduleLabel';
import { formatLoanStatusLabel } from '../utils/loanStatusLabel';
import { CustomerLocationModal, LocationInputField } from '../components/CustomerLocationModal';
import { buildGoogleMapsUrl, formatLocationText, parseLocationInput } from '../utils/location';
import {
  sanitizePhoneInput,
  validateOptionalPhone10,
  sanitizeAadhaarInput,
  sanitizeSmartCardInput,
  sanitizePanInput,
  validateAadhaar12,
  validateSmartCard12,
  validatePan10,
  validateVoterId
} from '../utils/phoneValidation';
import { AadhaarUidaiLinkButton } from '../components/AadhaarUidaiLinkButton';
import { uiAlert, uiConfirm } from '../utils/uiConfirm';
import { formatShortCustomerId, validateShortOrCanonicalCustomerId } from '../utils/loanNumber';

const GlassCustomerTableSkeleton: React.FC = () => (
  <GlassTableSkeleton rows={6} columns={7} density="compact" hasActionColumn={true} />
);

export const Customers: React.FC = () => {
  const { selectedBranchId, isReadOnlyBranch } = useBranch();
  const isConsolidated = selectedBranchId === 'ALL' || isReadOnlyBranch;
  const { user } = useAuth();
  const { canCreate, canEdit } = usePagePermission('customers');
  const queryClient = useQueryClient();
  const location = useLocation();
  const initialNavFilters = getRestoredNavFilters('customer', location.state);

  // Filters & Pagination State
  const [search, setSearch] = useState<string>(() => String(initialNavFilters?.search ?? ''));
  const debouncedSearch = useDebounce(search, 300);
  const [staffFilter, setStaffFilter] = useState<string>(() => String(initialNavFilters?.staffFilter ?? 'ALL'));
  const [statusFilter, setStatusFilter] = useState<string>(() => String(initialNavFilters?.statusFilter ?? 'ALL'));
  const [sortBy, setSortBy] = useState<string>(() => String(initialNavFilters?.sortBy ?? 'default'));
  const [page, setPage] = useState<number>(() => Number(initialNavFilters?.page) || 1);
  const [pageSize, setPageSize] = useState<number | 'ALL'>(() => initialNavFilters?.pageSize ?? 50);

  const initialFormData = {
    name: '',
    phone: '',
    guardianRelation: 'W/O',
    spouseName: '',
    nomineePhone: '',
    address: '',
    area: '',
    locationText: '',
    smartCardNumber: '',
    aadharNumber: '',
    voterIdNumber: '',
    panNumber: '',
    notes: ''
  };

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [formData, setFormData] = useState(initialFormData);
  const [formError, setFormError] = useState('');
  const [duplicateWarning, setDuplicateWarning] = useState<{
    field: string;
    value: string;
    customer: any;
  } | null>(null);

  // Duplicate Customer Merge Modal State (Requires full 'customers' DELETE permission)
  const [isMergeModalOpen, setIsMergeModalOpen] = useState(false);
  const [mergeSourceId, setMergeSourceId] = useState('');
  const [mergeTargetId, setMergeTargetId] = useState('');
  const [mergeSourceCustomer, setMergeSourceCustomer] = useState<any | null>(null);
  const [mergeTargetCustomer, setMergeTargetCustomer] = useState<any | null>(null);
  const [mergeSourceSearch, setMergeSourceSearch] = useState('');
  const [mergeTargetSearch, setMergeTargetSearch] = useState('');
  const debouncedMergeSourceSearch = useDebounce(mergeSourceSearch, 250);
  const debouncedMergeTargetSearch = useDebounce(mergeTargetSearch, 250);
  const [showMergeSourceList, setShowMergeSourceList] = useState(false);
  const [showMergeTargetList, setShowMergeTargetList] = useState(false);

  // Edit Customer Modal State (Manager & Admin)
  const [editingCustomer, setEditingCustomer] = useState<any | null>(null);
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
  const [locationModalCustomer, setLocationModalCustomer] = useState<any | null>(null);
  const [editFormError, setEditFormError] = useState('');
  const [editDuplicateWarning, setEditDuplicateWarning] = useState<{
    field: string;
    value: string;
    customer: any;
  } | null>(null);

  const checkDuplicateForNew = (field: string, val: string) => {
    if (!val || val.trim().length < 3) {
      setDuplicateWarning(null);
      return;
    }
    const cleanVal = val.trim();
    api.checkCustomerDuplicate({ [field]: cleanVal })
      .then((res: any) => {
        if (res?.exists && res?.customer) {
          setDuplicateWarning({
            field: res.matchedField,
            value: res.matchedValue || cleanVal,
            customer: res.customer
          });
        } else {
          setDuplicateWarning(prev => (prev?.value === cleanVal ? null : prev));
        }
      })
      .catch(() => {});
  };

  const checkDuplicateForEdit = (field: string, val: string) => {
    if (!val || val.trim().length < 3) {
      setEditDuplicateWarning(null);
      return;
    }
    const cleanVal = val.trim();
    api.checkCustomerDuplicate({ [field]: cleanVal, excludeId: editingCustomer?._id })
      .then((res: any) => {
        if (res?.exists && res?.customer) {
          setEditDuplicateWarning({
            field: res.matchedField,
            value: res.matchedValue || cleanVal,
            customer: res.customer
          });
        } else {
          setEditDuplicateWarning(prev => (prev?.value === cleanVal ? null : prev));
        }
      })
      .catch(() => {});
  };

  const { data: staffUsersData } = useQuery({
    queryKey: ['staffUsersList', selectedBranchId],
    queryFn: () => api.getUsers({ role: 'COLLECTION_STAFF', branchId: selectedBranchId }),
    staleTime: 5 * 60 * 1000
  });

  const customersQueryParams = useMemo(() => ({
    branchId: selectedBranchId,
    search: debouncedSearch,
    status: statusFilter !== 'ALL' ? statusFilter : undefined,
    staffId: staffFilter !== 'ALL' ? staffFilter : undefined,
    limit: pageSize === 'ALL' ? 'all' : pageSize,
    sortBy
  }), [selectedBranchId, debouncedSearch, statusFilter, staffFilter, pageSize, sortBy]);

  const { data, isLoading, isError, error } = useQuery({
    queryKey: ['customers', selectedBranchId, debouncedSearch, page, pageSize, sortBy, statusFilter, staffFilter],
    queryFn: () =>
      api.getCustomers({
        ...customersQueryParams,
        page
      }),
    staleTime: 5 * 60 * 1000
  });

  const handlePageChange = (newPage: number) => {
    if (newPage >= 1 && newPage <= (data?.pagination?.pages || 1)) {
      setPage(newPage);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handlePageSizeChange = (size: number | 'ALL') => {
    setPageSize(size);
    setPage(1);
  };

  const handleSearchChange = (val: string) => {
    setSearch(val);
    setCustSortCol('');
    setSortBy('default');
    setPage(1);
  };

  const createCustomerMutation = useMutation({
    mutationFn: (newCust: any) => api.createCustomer(newCust),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['customers'] });
      setIsModalOpen(false);
      setFormData(initialFormData);
      setDuplicateWarning(null);
      setFormError('');
    },
    onError: (err: any) => {
      setFormError(err.message || 'Failed to create customer');
    }
  });

  const updateCustomerMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: any }) => api.updateCustomer(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['customers'] });
      queryClient.invalidateQueries({ queryKey: ['customer'] });
      queryClient.invalidateQueries({ queryKey: ['customersList'] });
      queryClient.invalidateQueries({ queryKey: ['groups'] });
      queryClient.invalidateQueries({ queryKey: ['loans'] });
      setEditingCustomer(null);
      setEditDuplicateWarning(null);
      setEditFormError('');
    },
    onError: (err: any) => {
      setEditFormError(err.message || 'Failed to update customer');
    }
  });

  const handleOpenEdit = (c: any) => {
    setEditingCustomer(c);
    setEditFormData({
      customerId: formatShortCustomerId(c.customerId || ''),
      name: c.name || '',
      phone: c.phone || '',
      guardianRelation: c.guardianRelation || '',
      spouseName: c.spouseName || '',
      nomineeName: c.nomineeName || '',
      nomineeRelationship: c.nomineeRelationship || 'Spouse',
      nomineePhone: c.nomineePhone || '',
      address: c.address || '',
      area: c.area || '',
      locationText: formatLocationText(c.location),
      smartCardNumber: c.smartCardNumber || '',
      aadharNumber: c.aadharNumber || '',
      voterIdNumber: c.voterIdNumber || '',
      panNumber: c.panNumber || '',
      status: c.status || 'ACTIVE',
      notes: c.notes || ''
    });
    setEditFormError('');
    setEditDuplicateWarning(null);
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
    const phErr = validateOptionalPhone10(editFormData.phone, 'Primary Phone Number', editingCustomer?.phone || '');
    if (phErr) {
      setEditFormError(phErr);
      return;
    }
    const nomErr = validateOptionalPhone10(editFormData.nomineePhone, 'Nominee Phone', editingCustomer?.nomineePhone || '');
    if (nomErr) {
      setEditFormError(nomErr);
      return;
    }
    const aadharErr = validateAadhaar12(editFormData.aadharNumber, { untouchedLegacyValue: editingCustomer?.aadharNumber || '' });
    if (aadharErr) {
      setEditFormError(aadharErr);
      return;
    }
    const scErr = validateSmartCard12(editFormData.smartCardNumber, { untouchedLegacyValue: editingCustomer?.smartCardNumber || '' });
    if (scErr) {
      setEditFormError(scErr);
      return;
    }
    const panErr = validatePan10(editFormData.panNumber, { untouchedLegacyValue: editingCustomer?.panNumber || '' });
    if (panErr) {
      setEditFormError(panErr);
      return;
    }
    const voterErr = validateVoterId(editFormData.voterIdNumber, { untouchedLegacyValue: editingCustomer?.voterIdNumber || '' });
    if (voterErr) {
      setEditFormError(voterErr);
      return;
    }
    const parsedEditLoc = editFormData.locationText.trim()
      ? parseLocationInput(editFormData.locationText)
      : null;
    if (editFormData.locationText.trim() && !parsedEditLoc) {
      setEditFormError('Invalid location coordinates. Enter format "lat, lng" (e.g. 10.6589, 77.0087) or a Google Maps link.');
      return;
    }
    const { locationText: _omitLoc, ...restEdit } = editFormData;
    updateCustomerMutation.mutate({
      id: editingCustomer._id,
      data: {
        ...restEdit,
        location: parsedEditLoc
      }
    });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isConsolidated) {
      setFormError('Select a specific branch (not Consolidated) before registering a customer.');
      return;
    }
    if (!formData.name.trim()) {
      setFormError('Customer name is required');
      return;
    }
    const phErr = validateOptionalPhone10(formData.phone, 'Mobile Number');
    if (phErr) {
      setFormError(phErr);
      return;
    }
    const nomErr = validateOptionalPhone10(formData.nomineePhone, 'Nominee Contact');
    if (nomErr) {
      setFormError(nomErr);
      return;
    }
    const aadharErr = validateAadhaar12(formData.aadharNumber);
    if (aadharErr) {
      setFormError(aadharErr);
      return;
    }
    const scErr = validateSmartCard12(formData.smartCardNumber);
    if (scErr) {
      setFormError(scErr);
      return;
    }
    const panErr = validatePan10(formData.panNumber);
    if (panErr) {
      setFormError(panErr);
      return;
    }
    const voterErr = validateVoterId(formData.voterIdNumber);
    if (voterErr) {
      setFormError(voterErr);
      return;
    }
    const parsedNewLoc = formData.locationText.trim()
      ? parseLocationInput(formData.locationText)
      : null;
    if (formData.locationText.trim() && !parsedNewLoc) {
      setFormError('Invalid location coordinates. Enter format "lat, lng" (e.g. 10.6589, 77.0087) or a Google Maps link.');
      return;
    }
    const { locationText: _omitLoc, ...restNew } = formData;
    createCustomerMutation.mutate({
      ...restNew,
      ...(parsedNewLoc ? { location: parsedNewLoc } : {}),
      branchId: selectedBranchId
    });
  };

  const customers = useMemo(() => data?.customers || [], [data?.customers]);

  const { data: mergeSourceData, isFetching: isMergeSourceFetching } = useQuery({
    queryKey: ['customersMergeSource', selectedBranchId, debouncedMergeSourceSearch],
    queryFn: () => api.getCustomers({ branchId: selectedBranchId, search: debouncedMergeSourceSearch, page: 1, limit: 50 }),
    enabled: isMergeModalOpen
  });
  const { data: mergeTargetData, isFetching: isMergeTargetFetching } = useQuery({
    queryKey: ['customersMergeTarget', selectedBranchId, debouncedMergeTargetSearch],
    queryFn: () => api.getCustomers({ branchId: selectedBranchId, search: debouncedMergeTargetSearch, page: 1, limit: 50 }),
    enabled: isMergeModalOpen
  });
  const mergeSourceCandidates = mergeSourceData?.customers || customers;
  const mergeTargetCandidates = mergeTargetData?.customers || customers;

  const mergeCustMutation = useMutation({
    mutationFn: (payload: { sourceCustomerId: string; targetCustomerId: string }) => api.mergeCustomers(payload),
    onSuccess: (res: any) => {
      queryClient.invalidateQueries({ queryKey: ['customers'] });
      queryClient.invalidateQueries({ queryKey: ['masterCustomers'] });
      queryClient.invalidateQueries({ queryKey: ['masterLoans'] });
      queryClient.invalidateQueries({ queryKey: ['masterAllLoans'] });
      queryClient.invalidateQueries({ queryKey: ['loans'] });
      queryClient.invalidateQueries({ queryKey: ['groups'] });
      queryClient.invalidateQueries({ queryKey: ['masterGroups'] });
      queryClient.invalidateQueries({ queryKey: ['masterDataStats'] });
      queryClient.invalidateQueries({ queryKey: ['dashboardMetrics'] });
      setIsMergeModalOpen(false);
      setMergeSourceId('');
      setMergeTargetId('');
      setMergeSourceCustomer(null);
      setMergeTargetCustomer(null);
      setMergeSourceSearch('');
      setMergeTargetSearch('');
      setShowMergeSourceList(false);
      setShowMergeTargetList(false);
      uiAlert(res?.message || 'Customers merged successfully!');
    },
    onError: (err: any) => uiAlert(err?.message || 'Failed to merge customers')
  });
  const counts = data?.counts || {
    total: 0,
    active: 0,
    closed: 0,
    activeBorrowersCount: 0,
    closedBorrowersCount: 0,
    activeLoansCount: 0,
    closedLoansCount: 0
  };
  const pagination = data?.pagination || { page: 1, limit: 50, total: 0, pages: 1 };

  const [custSortCol, setCustSortCol] = useState<string>(() => String(initialNavFilters?.custSortCol ?? ''));
  const [custSortDir, setCustSortDir] = useState<'asc' | 'desc'>(() => (initialNavFilters?.custSortDir === 'desc' ? 'desc' : 'asc'));
  const [isExporting, setIsExporting] = useState(false);

  const handleExportExcel = async () => {
    if (!canEdit || isExporting) return;
    setIsExporting(true);
    try {
      const token = authStorage.getToken();
      const params = new URLSearchParams();
      if (selectedBranchId && selectedBranchId !== 'ALL') {
        params.append('branchId', selectedBranchId);
      } else if (selectedBranchId === 'ALL') {
        params.append('branchId', 'ALL');
      }
      if (debouncedSearch.trim()) params.append('search', debouncedSearch.trim());
      if (statusFilter !== 'ALL') params.append('status', statusFilter);
      if (staffFilter !== 'ALL') params.append('staffId', staffFilter);
      if (sortBy) params.append('sortBy', sortBy);
      if (custSortCol) {
        params.append('sortCol', custSortCol);
        params.append('sortDir', custSortDir);
      }

      const res = await fetch(`${API_BASE}/customers/export?${params.toString()}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {}
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.message || `Export failed (${res.status})`);
      }
      const blob = await res.blob();
      const disposition = res.headers.get('content-disposition');
      let filename = `Customers_Directory_${getIstDateString()}.xlsx`;
      if (disposition && disposition.includes('filename=')) {
        const m = disposition.match(/filename="?([^";]+)"?/);
        if (m && m[1]) filename = m[1];
      }
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(url);
    } catch (err: any) {
      uiAlert(err?.message || 'Failed to export customers Excel file.');
    } finally {
      setIsExporting(false);
    }
  };

  const handleCustSort = (col: string) => {
    if (col === 'loan') {
      const nextDir = custSortCol === 'loan' && custSortDir === 'asc' ? 'desc' : 'asc';
      setCustSortCol('loan');
      setCustSortDir(nextDir);
      setSortBy(nextDir === 'asc' ? 'status_asc' : 'status_desc');
      setPage(1);
      return;
    }
    if (col === 'customerId' || col === 'name') {
      const nextDir = custSortCol === col && custSortDir === 'asc' ? 'desc' : 'asc';
      setCustSortCol(col);
      setCustSortDir(nextDir);
      setSortBy(col === 'customerId' ? (nextDir === 'asc' ? 'id_asc' : 'id_desc') : (nextDir === 'asc' ? 'name_asc' : 'name_desc'));
      setPage(1);
      return;
    }
    if (custSortCol === col) {
      setCustSortDir(prev => prev === 'asc' ? 'desc' : 'asc');
    } else {
      setCustSortCol(col);
      setCustSortDir('asc');
    }
  };

  const getCustomerNumericId = (id?: string) => parseInt((id || '').replace(/\D/g, ''), 10) || 0;

  const sortedCustomers = useMemo(() => {
    if (!custSortCol || custSortCol === 'loan' || custSortCol === 'customerId' || custSortCol === 'name') return customers;
    return [...customers].sort((a: any, b: any) => {
      let valA = '';
      let valB = '';
      if (custSortCol === 'phone') {
        valA = a.phone || '';
        valB = b.phone || '';
      } else if (custSortCol === 'nomineePhone') {
        valA = a.nomineePhone || '';
        valB = b.nomineePhone || '';
      } else if (custSortCol === 'area') {
        valA = a.area || '';
        valB = b.area || '';
      } else if (custSortCol === 'group') {
        valA = a.activeGroupId?.name || '';
        valB = b.activeGroupId?.name || '';
      }
      const cmp = valA.localeCompare(valB);
      if (cmp !== 0) return custSortDir === 'asc' ? cmp : -cmp;
      return getCustomerNumericId(a.customerId) - getCustomerNumericId(b.customerId);
    });
  }, [customers, custSortCol, custSortDir]);

  const visibleCustomerCount = useProgressiveRender(
    sortedCustomers.length,
    25,
    100,
    pageSize === 'ALL' || Boolean(debouncedSearch.trim())
  );
  const renderedCustomers = useMemo(
    () => sortedCustomers.slice(0, visibleCustomerCount),
    [sortedCustomers, visibleCustomerCount]
  );

  const customerReturnFilters = useMemo(() => ({
    search,
    staffFilter,
    statusFilter,
    sortBy,
    page,
    pageSize,
    custSortCol,
    custSortDir
  }), [search, staffFilter, statusFilter, sortBy, page, pageSize, custSortCol, custSortDir]);

  const customerNavContext: LoanNavContext = useMemo(() => ({
    items: toCustomerNavItems(sortedCustomers),
    page: pageSize === 'ALL' ? 1 : Number(pagination?.page ?? page),
    totalPages: pageSize === 'ALL' ? 1 : Math.max(1, Number(pagination?.pages ?? 1)),
    total: Number(pagination?.total ?? sortedCustomers.length),
    queryParams: pageSize !== 'ALL' ? customersQueryParams : null,
    returnFilters: customerReturnFilters
  }), [sortedCustomers, pageSize, pagination, page, customersQueryParams, customerReturnFilters]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-2xl font-black text-stone-900 tracking-tight">Customer Directory</h2>
          <p className="text-xs text-stone-500 font-medium mt-0.5">
            Manage permanent customer records, contact information, loan history, and group allocations
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canEdit && (
            <button
              type="button"
              onClick={handleExportExcel}
              disabled={isExporting}
              className="inline-flex items-center gap-2 px-3.5 py-2.5 bg-gradient-to-r from-emerald-800 to-stone-900 text-emerald-200 hover:text-white border border-emerald-700/60 rounded-xl text-xs font-bold shadow-md shadow-stone-900/20 hover:from-emerald-700 hover:to-stone-800 transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              title="Export Customer Directory to Excel (Edit Permission Required)"
            >
              <FileSpreadsheet className="w-4 h-4 text-emerald-400" />
              <span>{isExporting ? 'Exporting...' : 'Export Customers'}</span>
            </button>
          )}
          {canEdit && !isConsolidated && (
            <button
              type="button"
              onClick={() => setIsMergeModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2.5 bg-[#163322] hover:bg-black text-amber-300 rounded-xl text-xs font-bold shadow-xs transition cursor-pointer"
              title="Merge a duplicate customer profile into a primary customer"
            >
              <GitMerge className="w-4 h-4 text-amber-400" />
              <span>Duplicate Customer Merge</span>
            </button>
          )}
          {canCreate && !isConsolidated && (
            <button
              onClick={() => setIsModalOpen(true)}
              className="inline-flex items-center gap-2 px-4 py-2.5 bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] hover:from-emerald-600 hover:to-[#1f6337] text-white rounded-xl text-xs font-bold shadow-md shadow-emerald-950/20 transition cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Register Customer</span>
            </button>
          )}
        </div>
      </div>

      {/* KPI Summary Cards with Frosted Glass Effect */}
      {isLoading && !data ? (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <GlassStatCardSkeleton count={4} variant="horizontal" />
        </div>
      ) : (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="glass-card p-4 rounded-2xl flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-amber-500/15 flex items-center justify-center text-amber-800 shrink-0">
              <Users className="w-5 h-5" />
            </div>
            <div>
              <p className="text-[10px] font-bold uppercase tracking-wider text-stone-500 dark:text-stone-300">Total Customers</p>
              <p className="text-xl font-black text-stone-900 dark:text-white mt-0.5">{counts.total?.toLocaleString() || customers.length}</p>
              <p className="text-[10px] text-stone-500 dark:text-stone-300 font-medium">Permanent Master Registry</p>
            </div>
          </div>

          <div className="glass-card p-4 rounded-2xl flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-500/15 flex items-center justify-center text-emerald-700 shrink-0">
              <CheckCircle2 className="w-5 h-5" />
            </div>
            <div>
              <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-800 dark:text-emerald-300">Active Customers</p>
              <p className="text-xl font-black text-emerald-800 dark:text-emerald-400 mt-0.5">{(counts.activeBorrowersCount ?? counts.activeLoansCount ?? 0).toLocaleString('en-IN')}</p>
              <p className="text-[10px] text-stone-500 dark:text-stone-300 font-medium">{(counts.activeLoansCount ?? 0).toLocaleString('en-IN')} Active Loan Cycles</p>
            </div>
          </div>

          <div className="glass-card p-4 rounded-2xl flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-500/15 flex items-center justify-center text-[#1f6337] dark:text-[#ecc26a] shrink-0">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <p className="text-[10px] font-bold uppercase tracking-wider text-[#164b29] dark:text-amber-300">Settled / Closed</p>
              <p className="text-xl font-black text-[#1f6337] dark:text-amber-400 mt-0.5">{(counts.closedBorrowersCount ?? 0).toLocaleString('en-IN')}</p>
              <p className="text-[10px] text-stone-500 dark:text-stone-300 font-medium">Ready for New Reloan • {(counts.closedLoansCount ?? 0).toLocaleString('en-IN')} closed loans</p>
            </div>
          </div>

          <div className="glass-card p-4 rounded-2xl flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-stone-500/15 flex items-center justify-center text-stone-700 shrink-0">
              <Filter className="w-5 h-5" />
            </div>
            <div>
              <p className="text-[10px] font-bold uppercase tracking-wider text-stone-500 dark:text-stone-300">Currently Showing</p>
              <p className="text-xl font-black text-stone-900 dark:text-white mt-0.5">
                {customers.length} <span className="text-xs font-bold text-stone-500 dark:text-stone-300">/ {counts.total || customers.length}</span>
              </p>
              <p className="text-[10px] text-stone-500 dark:text-stone-300 font-medium">
                Page {pagination.page} of {pagination.pages || 1} • {pageSize === 'ALL' ? 'All' : `${pageSize}/page`}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Controls & Filter Bar */}
      <div className="glass-card p-3 rounded-2xl flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 flex-1">
          {/* Search */}
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-stone-400 absolute left-3 top-2.5" />
            <input
              type="text"
              value={search}
              onChange={(e) => handleSearchChange(e.target.value)}
              placeholder="Search by customer name, phone, ID, or area..."
              className="w-full pl-9 pr-8 py-2 bg-white border border-[#cde0d3] rounded-xl text-xs font-medium text-stone-800 focus:outline-none focus:border-emerald-600 shadow-xs"
            />
            {search && (
              <button
                onClick={() => handleSearchChange('')}
                className="absolute right-2.5 top-2.5 text-stone-400 hover:text-stone-700 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>



          <ShowFilterBar
            staffList={staffUsersData?.users || []}
            staffValue={staffFilter}
            onStaffChange={(val) => { setStaffFilter(val); setPage(1); }}
            statusValue={statusFilter}
            onStatusChange={(val) => { setStatusFilter(val); setPage(1); }}
            statusOptions={[
              { value: 'ALL', label: 'All Statuses' },
              { value: 'ACTIVE', label: 'ACTIVE' },
              { value: 'LIVE_OD', label: 'PENDING' },
              { value: 'CLOSED_OD', label: 'OVERDUE' },
              { value: 'BAD_DEBT', label: 'BAD_DEBT' },
              { value: 'CLOSED', label: 'CLOSED' },
              { value: 'SETTLED', label: 'SETTLED' },
              { value: 'NO_LOAN', label: 'No Loan' }
            ]}
          />
        </div>

        {/* Page Size Selector */}
        <div className="flex items-center gap-1.5 shrink-0 self-end md:self-center">
          <span className="text-[11px] text-stone-500 font-bold uppercase tracking-wider">Per Page:</span>
          {([50, 100, 200, 'ALL'] as (number | 'ALL')[]).map((size) => (
            <button
              key={size}
              onClick={() => handlePageSizeChange(size)}
              className={`px-2.5 py-1 text-xs font-bold rounded-lg transition cursor-pointer ${
                pageSize === size
                  ? 'bg-[#1f6337] text-white shadow-xs'
                  : 'bg-white text-stone-700 border border-[#cde0d3] hover:bg-stone-100'
              }`}
            >
              {size === 'ALL' ? `All (${counts.total || customers.length})` : size}
            </button>
          ))}
        </div>
      </div>

      {/* Table */}
      <div className="glass-card rounded-2xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] xl:min-w-0 xl:table-fixed text-left text-[11px]">
            <thead className="bg-[#edf5ef] text-[#164b29] font-bold uppercase tracking-wide border-b border-[#cde0d3]">
              <tr>
                <th className="w-[9%] pl-3 pr-1 py-2.5 cursor-pointer select-none whitespace-nowrap" onClick={() => handleCustSort('customerId')}>
                  <div className="flex items-center gap-1">
                    <span>Customer ID</span>
                    {custSortCol === 'customerId' ? (
                      custSortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-amber-700" /> : <ArrowDown className="w-3 h-3 text-amber-700" />
                    ) : (
                      <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                    )}
                  </div>
                </th>
                <th className="w-[17%] pl-1 pr-2 py-2.5 cursor-pointer select-none" onClick={() => handleCustSort('name')}>
                  <div className="flex items-center gap-1">
                    <span>Customer Name</span>
                    {custSortCol === 'name' ? (
                      custSortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-amber-700" /> : <ArrowDown className="w-3 h-3 text-amber-700" />
                    ) : (
                      <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                    )}
                  </div>
                </th>
                <th className="w-[15%] px-2 py-2.5 cursor-pointer select-none" onClick={() => handleCustSort('phone')}>
                  <div className="flex items-center gap-1">
                    <span>Phone Numbers</span>
                    {custSortCol === 'phone' ? (
                      custSortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-amber-700" /> : <ArrowDown className="w-3 h-3 text-amber-700" />
                    ) : (
                      <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                    )}
                  </div>
                </th>
                <th className="w-[13%] px-2 py-2.5 cursor-pointer select-none" onClick={() => handleCustSort('area')}>
                  <div className="flex items-center gap-1">
                    <span>Operational Area</span>
                    {custSortCol === 'area' ? (
                      custSortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-amber-700" /> : <ArrowDown className="w-3 h-3 text-amber-700" />
                    ) : (
                      <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                    )}
                  </div>
                </th>
                <th className="w-[20%] px-2 py-2.5 cursor-pointer select-none" onClick={() => handleCustSort('group')}>
                  <div className="flex items-center gap-1">
                    <span>Assigned Group</span>
                    {custSortCol === 'group' ? (
                      custSortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-amber-700" /> : <ArrowDown className="w-3 h-3 text-amber-700" />
                    ) : (
                      <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                    )}
                  </div>
                </th>
                <th className="w-[15%] px-2 py-2.5 cursor-pointer select-none" onClick={() => handleCustSort('loan')}>
                  <div className="flex items-center gap-1">
                    <span>Loan Status & Balance</span>
                    {custSortCol === 'loan' ? (
                      custSortDir === 'asc' ? <ArrowUp className="w-3 h-3 text-amber-700" /> : <ArrowDown className="w-3 h-3 text-amber-700" />
                    ) : (
                      <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                    )}
                  </div>
                </th>
                <th className="w-[11%] pl-2 pr-3 py-2.5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#dcebe0]">
              {isLoading ? (
                <GlassCustomerTableSkeleton />
              ) : renderedCustomers.length > 0 ? (
                renderedCustomers.map((c: any) => (
                  <tr key={c._id} className="hover:bg-[#f2f8f4] transition">
                    <td className="pl-3 pr-1 py-2.5 font-mono font-bold text-stone-800 whitespace-nowrap" title={c.customerId}>{formatShortCustomerId(c.customerId)}</td>
                    <td className="pl-1 pr-2 py-2.5 font-bold text-stone-900 whitespace-normal break-words leading-snug">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span>{c.name}</span>
                        {c.location?.lat != null && c.location?.lng != null && (
                          <a
                            href={buildGoogleMapsUrl(c.location)}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="inline-flex items-center justify-center p-1 rounded-md bg-sky-50 hover:bg-sky-100 text-sky-700 border border-sky-200 transition"
                            title={`Open Customer Location (${Number(c.location.lat).toFixed(5)}, ${Number(c.location.lng).toFixed(5)})`}
                          >
                            <MapPin className="w-3 h-3" />
                          </a>
                        )}
                        {!isConsolidated && getPageCapabilities(user, 'customers', extractBranchId(c.branchId) || selectedBranchId).canEdit && (
                          <button
                            type="button"
                            onClick={() => setLocationModalCustomer(c)}
                            className="inline-flex items-center justify-center p-1 rounded-md bg-[#edf5ef] hover:bg-emerald-100 text-emerald-800 border border-[#cde0d3] transition cursor-pointer"
                            title={c.location?.lat != null ? 'Edit Customer Location' : 'Add Customer Location'}
                          >
                            <Edit3 className="w-2.5 h-2.5" />
                          </button>
                        )}
                      </div>
                    </td>
                    <td className="px-2 py-2.5 text-stone-600 font-mono">
                      <div className="flex flex-col gap-1">
                        {c.phone && c.phone !== '-' && c.phone.toLowerCase() !== 'no phone' ? (
                          <div className="flex flex-wrap items-center gap-1">
                            {c.phone.split(/[/,]/).map((num: string, idx: number) => {
                              const cleanNum = num.trim();
                              if (!cleanNum) return null;
                              return (
                                <a
                                  key={idx}
                                  href={`tel:${cleanNum.replace(/[^0-9+]/g, '')}`}
                                  className="inline-flex items-center gap-1 px-1.5 py-0.5 bg-[#edf5ef] hover:bg-emerald-50 text-stone-800 hover:text-emerald-700 font-bold rounded-md border border-[#cde0d3] hover:border-emerald-300 text-[11px] transition cursor-pointer whitespace-nowrap"
                                  title={`Click to call ${c.name} (${cleanNum})`}
                                >
                                  <Phone className="w-2.5 h-2.5 text-emerald-600 shrink-0" />
                                  <span>{cleanNum}</span>
                                </a>
                              );
                            })}
                          </div>
                        ) : (
                          <span className="text-stone-400 italic text-[10px]">No phone</span>
                        )}
                        {(() => {
                          const rn = String(c.nomineeName || c.loan?.nomineeName || '').trim();
                          const nomLabel = rn && rn !== '-' ? rn : 'N';
                          const rawNomPhone = c.nomineePhone || c.loan?.nomineePhone || '';
                          return rawNomPhone && rawNomPhone !== '-' && rawNomPhone !== '-----' ? (
                            <div className="flex flex-wrap items-center gap-1">
                              {rawNomPhone.split(/[/,]/).map((num: string, idx: number) => {
                                const cleanNum = num.trim();
                                if (!cleanNum) return null;
                                return (
                                  <a
                                    key={idx}
                                    href={`tel:${cleanNum.replace(/[^0-9+]/g, '')}`}
                                    className="inline-flex items-center gap-1 px-1 py-0.5 hover:bg-emerald-50 text-stone-600 hover:text-emerald-700 font-medium rounded transition cursor-pointer text-[10px] whitespace-nowrap"
                                    title={`Click to call ${nomLabel === 'N' ? 'nominee' : nomLabel} (${cleanNum})`}
                                  >
                                    <span className="font-bold text-stone-500">{nomLabel}:</span>
                                    <span>{cleanNum}</span>
                                  </a>
                                );
                              })}
                            </div>
                          ) : (
                            <span className="text-[10px] text-stone-400">{nomLabel}: -</span>
                          );
                        })()}
                      </div>
                    </td>
                    <td className="px-2 py-2.5 text-stone-800 font-medium whitespace-normal break-words">{c.area || '-'}</td>
                    <td className="px-2 py-2.5 text-stone-800 whitespace-normal break-words">
                      {c.activeGroupId ? (
                        <div>
                          <Link
                            to={`/groups/${c.activeGroupId._id}`}
                            className="font-bold text-stone-900 hover:text-[#1f6337] dark:hover:text-[#ecc26a] block leading-snug transition"
                          >
                            {c.activeGroupId.name}
                          </Link>
                          <div className="flex items-center gap-1 flex-wrap mt-0.5">
                            {Number(c.activeGroupId.groupCode) >= 90000 && (
                              <span className="px-1 py-0.2 rounded text-[9px] font-black uppercase bg-indigo-100 text-indigo-800 dark:bg-indigo-900/50 dark:!text-indigo-200">
                                BL
                              </span>
                            )}
                            <span className="text-[10px] text-[#1f6337] dark:text-[#ecc26a] font-bold uppercase">
                              {c.activeGroupId.collectionDay}
                            </span>
                            {formatMonthlyScheduleLabel(c.activeGroupId) && (
                              <span className="text-[9px] font-bold text-indigo-700 dark:!text-indigo-300">
                                • {formatMonthlyScheduleLabel(c.activeGroupId)}
                              </span>
                            )}
                          </div>
                        </div>
                      ) : (
                        <span className="text-stone-400 italic text-[11px]">Unassigned</span>
                      )}
                    </td>
                    <td className="px-2 py-2.5 text-right">
                      {c.loan ? (
                        ['ACTIVE', 'OVERDUE', 'LIVE_OD', 'CLOSED_OD', 'BAD_DEBT'].includes(c.loan.status) ? (
                          <div className="space-y-0.5 flex flex-col items-end">
                            <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-bold border ${
                              c.loan.status === 'CLOSED_OD' || c.loan.status === 'OVERDUE'
                                ? 'bg-rose-100 text-rose-800 border-rose-300 dark:text-rose-300'
                                : c.loan.status === 'LIVE_OD'
                                ? 'bg-amber-100 text-amber-900 border-amber-300 dark:text-amber-300'
                                : c.loan.status === 'BAD_DEBT'
                                ? 'bg-purple-100 text-purple-900 border-purple-300 dark:text-purple-300'
                                : 'bg-emerald-100 text-emerald-800 border-emerald-300 dark:text-emerald-300'
                            }`}>
                              {c.loan.status === 'ACTIVE' ? (
                                <CheckCircle2 className="w-2.5 h-2.5 text-emerald-600" />
                              ) : (
                                <AlertCircle className={`w-2.5 h-2.5 ${
                                  c.loan.status === 'CLOSED_OD' || c.loan.status === 'OVERDUE' ? 'text-rose-600' :
                                  c.loan.status === 'BAD_DEBT' ? 'text-purple-700' : 'text-amber-700'
                                }`} />
                              )}
                              <span className={
                                c.loan.status === 'CLOSED_OD' || c.loan.status === 'OVERDUE' ? 'text-rose-800 dark:!text-rose-300' :
                                c.loan.status === 'LIVE_OD' ? 'text-amber-900 dark:!text-amber-300' :
                                c.loan.status === 'BAD_DEBT' ? 'text-purple-900 dark:!text-purple-300' :
                                'text-emerald-800 dark:!text-emerald-300'
                              }>
                                {c.loan.status === 'ACTIVE' ? 'ACTIVE LOAN' : formatLoanStatusLabel(c.loan.status)}
                              </span>
                            </span>
                            <div className="font-mono text-[10px] text-stone-700">
                              <span className="font-bold text-stone-900">₹{(c.loan.outstandingTotal ?? 0).toLocaleString('en-IN')}</span>
                              <span className="text-stone-400"> / ₹{((c.loan.totalPayable || c.loan.totalReceivable) ?? c.loan.principal ?? 0).toLocaleString('en-IN')}</span>
                            </div>
                          </div>
                        ) : c.loan.status === 'CLOSED' || c.loan.status === 'SETTLED' ? (
                          <div className="space-y-0.5 flex flex-col items-end">
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-stone-200 text-stone-800 border border-stone-300">
                              <ShieldCheck className="w-2.5 h-2.5 text-stone-600" />
                              <span className="text-stone-800 dark:!text-stone-100">{formatLoanStatusLabel(c.loan.status)}</span>
                            </span>
                            <p className="text-[10px] text-stone-500 font-medium">Eligible for Reloan</p>
                          </div>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-sky-100 text-sky-900 border border-sky-300">
                            <span className="text-sky-900 dark:!text-sky-200">{formatLoanStatusLabel(c.loan.status)}</span>
                          </span>
                        )
                      ) : (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-stone-100 text-stone-600 border border-stone-300">
                          <span className="text-stone-600 dark:!text-stone-300">NO ACTIVE LOAN</span>
                        </span>
                      )}
                    </td>
                    <td className="pl-2 pr-3 py-2.5 text-right">
                      <div className="flex items-center justify-end gap-1 flex-wrap">
                        <Link
                          to={`/customers/${c._id}`}
                          state={{ navContext: customerNavContext }}
                          onClick={() => saveEntityNavContext('customer', customerNavContext)}
                          className="inline-flex items-center gap-1 px-2 py-1 bg-[#edf5ef] hover:bg-[#dcebe0] text-[#164b29] font-bold rounded-lg text-[11px] border border-[#cde0d3] transition cursor-pointer"
                          title="View Profile & Loan History"
                        >
                          <span>Profile</span>
                          <ArrowUpRight className="w-3 h-3 text-amber-700" />
                        </Link>

                        {!isConsolidated && getPageCapabilities(user, 'customers', extractBranchId(c.branchId) || selectedBranchId).canEdit && (
                          <button
                            onClick={() => handleOpenEdit(c)}
                            className="inline-flex items-center gap-1 px-2 py-1 bg-amber-50 hover:bg-amber-100 text-amber-900 font-bold rounded-lg text-[11px] border border-amber-300 transition cursor-pointer"
                            title="Edit Customer Details (All Fields)"
                          >
                            <Edit3 className="w-3 h-3 text-amber-700" />
                            <span>Edit</span>
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              ) : isError ? (
                <tr>
                  <td colSpan={7} className="text-center py-12 text-rose-600 font-bold">
                    {(error as any)?.message || 'Failed to load customers. Please refresh or check your connection.'}
                  </td>
                </tr>
              ) : (
                <tr>
                  <td colSpan={7} className="text-center py-12 text-stone-400 font-medium">
                    No customers found matching filter.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Footer */}
        <div className="px-4 py-3 bg-[#f2f8f4] border-t border-[#cde0d3] flex flex-col sm:flex-row items-center justify-between gap-3 text-xs">
          <div className="text-stone-600 font-medium">
            Showing{' '}
            <span className="font-bold text-stone-900">
              {customers.length === 0
                ? 0
                : (pagination.page - 1) * (pageSize === 'ALL' ? counts.total : pageSize) + 1}
            </span>
            {' '}–{' '}
            <span className="font-bold text-stone-900">
              {customers.length === 0
                ? 0
                : Math.min(
                    (pagination.page - 1) * (pageSize === 'ALL' ? counts.total : pageSize) + customers.length,
                    counts.total
                  )}
            </span>
            {' '}of{' '}
            <span className="font-bold text-amber-900">{counts.total}</span> Registered Customers
          </div>

          <div className="flex items-center gap-1.5">
            <button
              onClick={() => handlePageChange(1)}
              disabled={pagination.page <= 1}
              className="p-1.5 rounded-lg border border-[#cde0d3] bg-white text-stone-700 hover:bg-stone-50 disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
              title="First Page"
            >
              <ChevronsLeft className="w-4 h-4" />
            </button>
            <button
              onClick={() => handlePageChange(pagination.page - 1)}
              disabled={pagination.page <= 1}
              className="p-1.5 rounded-lg border border-[#cde0d3] bg-white text-stone-700 hover:bg-stone-50 disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
              title="Previous Page"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>

            <div className="px-3 py-1 bg-white border border-[#cde0d3] rounded-lg font-bold text-stone-900 text-xs">
              Page {pagination.page} of {Math.max(1, pagination.pages || 1)}
            </div>

            <button
              onClick={() => handlePageChange(pagination.page + 1)}
              disabled={pagination.page >= (pagination.pages || 1)}
              className="p-1.5 rounded-lg border border-[#cde0d3] bg-white text-stone-700 hover:bg-stone-50 disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
              title="Next Page"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
            <button
              onClick={() => handlePageChange(pagination.pages || 1)}
              disabled={pagination.page >= (pagination.pages || 1)}
              className="p-1.5 rounded-lg border border-[#cde0d3] bg-white text-stone-700 hover:bg-stone-50 disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
              title="Last Page"
            >
              <ChevronsRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {/* New Customer Modal */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/70 p-4 overflow-y-auto">
          <div className="bg-[#ffffff] rounded-2xl max-w-md w-full p-6 space-y-4 shadow-2xl border border-emerald-900/30 my-8 max-h-[90vh] overflow-y-auto">
            <div className="border-b border-[#cde0d3] pb-3">
              <h3 className="text-base font-black text-stone-900 flex items-center gap-2">
                <Users className="w-5 h-5 text-amber-700" />
                <span>Register New Customer</span>
              </h3>
              <p className="text-xs text-stone-500 font-medium mt-0.5">
                Add a new verified customer to the branch registry.
              </p>
            </div>

            {formError && (
              <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 p-2.5 rounded-xl font-medium">
                {formError}
              </p>
            )}

            <form onSubmit={handleSubmit} className="space-y-3.5 text-xs">
              <div>
                <label className="block font-bold text-stone-800 mb-1">Full Name *</label>
                <input
                  type="text"
                  required
                  value={formData.name}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                  placeholder="e.g. KAVITHA.M"
                  className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-medium text-stone-900 focus:outline-none focus:border-emerald-600"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-stone-800 mb-1">Mobile Number</label>
                  <input
                    type="tel"
                    inputMode="numeric"
                    maxLength={10}
                    pattern="[0-9]{10}"
                    value={formData.phone}
                    onChange={(e) => {
                      const clean = sanitizePhoneInput(e.target.value);
                      setFormData({ ...formData, phone: clean });
                      checkDuplicateForNew('phone', clean);
                    }}
                    placeholder="10-digit number"
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-mono text-stone-900 focus:outline-none focus:border-emerald-600"
                  />
                </div>
                <div>
                  <label className="block font-bold text-stone-800 mb-1">Nominee Contact</label>
                  <input
                    type="tel"
                    inputMode="numeric"
                    maxLength={10}
                    pattern="[0-9]{10}"
                    value={formData.nomineePhone}
                    onChange={(e) => setFormData({ ...formData, nomineePhone: sanitizePhoneInput(e.target.value) })}
                    placeholder="10-digit mobile"
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-mono text-stone-900 focus:outline-none focus:border-emerald-600"
                  />
                </div>
              </div>

              <div>
                <label className="block font-bold text-stone-800 mb-1">Husband / Father Name</label>
                <div className="flex gap-2">
                  <select
                    value={formData.guardianRelation}
                    onChange={(e) => setFormData({ ...formData, guardianRelation: e.target.value })}
                    className="w-24 shrink-0 px-2 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900 focus:outline-none focus:border-emerald-600"
                  >
                    <option value="W/O">W/O</option>
                    <option value="D/O">D/O</option>
                    <option value="S/O">S/O</option>
                    <option value="C/O">C/O</option>
                  </select>
                  <input
                    type="text"
                    value={formData.spouseName}
                    onChange={(e) => setFormData({ ...formData, spouseName: e.target.value })}
                    placeholder="Spouse / Father Name"
                    className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-medium text-stone-900 focus:outline-none focus:border-emerald-600"
                  />
                </div>
              </div>

              {/* KYC Identification Inputs */}
              <div className="space-y-2 pt-1 border-t border-[#cde0d3]">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-stone-700 text-[11px]">Government KYC Credentials</span>
                  <AadhaarUidaiLinkButton aadhaar={formData.aadharNumber} phone={formData.phone} />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block font-bold text-stone-800 text-[10px] mb-0.5">Aadhaar Card # (12 Digits)</label>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={formData.aadharNumber}
                      onChange={(e) => {
                        const clean = sanitizeAadhaarInput(e.target.value);
                        setFormData({ ...formData, aadharNumber: clean });
                        checkDuplicateForNew('aadharNumber', clean);
                      }}
                      placeholder="12-digit Aadhaar"
                      className="w-full px-3 py-1.5 bg-white border border-[#cde0d3] rounded-xl font-mono text-stone-900 focus:outline-none focus:border-emerald-600"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-stone-800 text-[10px] mb-0.5">Smart Card # (12 Chars)</label>
                    <input
                      type="text"
                      maxLength={12}
                      value={formData.smartCardNumber}
                      onChange={(e) => {
                        const clean = sanitizeSmartCardInput(e.target.value);
                        setFormData({ ...formData, smartCardNumber: clean });
                        checkDuplicateForNew('smartCardNumber', clean);
                      }}
                      placeholder="12-char Smart Card"
                      className="w-full px-3 py-1.5 bg-white border border-[#cde0d3] rounded-xl font-mono text-stone-900 focus:outline-none focus:border-emerald-600 uppercase"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-stone-800 text-[10px] mb-0.5">Voter ID #</label>
                    <input
                      type="text"
                      value={formData.voterIdNumber}
                      onChange={(e) => {
                        setFormData({ ...formData, voterIdNumber: e.target.value.toUpperCase() });
                      }}
                      placeholder="e.g. TN/12/084/102948"
                      className="w-full px-3 py-1.5 bg-white border border-[#cde0d3] rounded-xl font-mono text-stone-900 focus:outline-none focus:border-emerald-600 uppercase"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-stone-800 text-[10px] mb-0.5">PAN Card # (10 Chars)</label>
                    <input
                      type="text"
                      maxLength={10}
                      value={formData.panNumber}
                      onChange={(e) => {
                        setFormData({ ...formData, panNumber: sanitizePanInput(e.target.value) });
                      }}
                      placeholder="10-char PAN (e.g. ABCDE1234F)"
                      className="w-full px-3 py-1.5 bg-white border border-[#cde0d3] rounded-xl font-mono text-stone-900 focus:outline-none focus:border-emerald-600 uppercase"
                    />
                  </div>
                </div>
              </div>

              {/* Real-time duplicate warning */}
              {duplicateWarning && (
                <div className="p-2.5 bg-rose-50 border-2 border-rose-400 rounded-xl text-rose-800 text-xs flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <div>
                    <p className="font-bold">
                      ⚠️ Duplicate Number! Already exists in system.
                    </p>
                    <p className="text-[11px] text-rose-700 mt-0.5">
                      Matched {duplicateWarning.field} (<strong>{duplicateWarning.value}</strong>) belonging to: <strong>{duplicateWarning.customer.name}</strong> ({duplicateWarning.customer.customerId ? formatShortCustomerId(duplicateWarning.customer.customerId) : ''} • Area: {duplicateWarning.customer.area || 'N/A'})
                    </p>
                  </div>
                </div>
              )}

              <div>
                <label className="block font-bold text-stone-800 mb-1">Operational Area / Village</label>
                <input
                  type="text"
                  value={formData.area}
                  onChange={(e) => setFormData({ ...formData, area: e.target.value })}
                  placeholder="e.g. PONNAYUR, SOMANDURAI, ANAIMALAI"
                  className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-medium text-stone-900 focus:outline-none focus:border-emerald-600"
                />
              </div>

              <div>
                <LocationInputField
                  label="Customer Location (Lat, Lng)"
                  value={formData.locationText}
                  onChange={(val) => setFormData({ ...formData, locationText: val })}
                />
              </div>

              <div>
                <label className="block font-bold text-stone-800 mb-1">Residential Address</label>
                <textarea
                  rows={2}
                  value={formData.address}
                  onChange={(e) => setFormData({ ...formData, address: e.target.value })}
                  placeholder="Street name, landmark..."
                  className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-medium text-stone-900 focus:outline-none focus:border-emerald-600"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#cde0d3]">
                <button
                  type="button"
                  onClick={() => {
                    setIsModalOpen(false);
                    setFormError('');
                    setDuplicateWarning(null);
                  }}
                  className="px-4 py-2 border border-[#cde0d3] rounded-xl font-bold text-stone-700 hover:bg-[#edf5ef] transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={createCustomerMutation.isPending}
                  className="px-4 py-2 bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] hover:from-emerald-600 hover:to-[#1f6337] text-white font-bold rounded-xl shadow-md shadow-emerald-950/20 transition cursor-pointer disabled:opacity-50"
                >
                  {createCustomerMutation.isPending ? 'Registering...' : 'Register Customer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Edit Customer Modal (Manager & Admin - All Fields) */}
      {editingCustomer && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/70 p-4 overflow-y-auto">
          <div className="bg-[#ffffff] rounded-2xl max-w-2xl w-full p-6 space-y-4 shadow-2xl border border-emerald-900/30 my-8 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-[#cde0d3] pb-3">
              <div>
                <h3 className="text-base font-black text-stone-900 flex items-center gap-2">
                  <Edit3 className="w-5 h-5 text-amber-700" />
                  <span>Edit Customer: {editingCustomer.name}</span>
                </h3>
                <p className="text-xs text-stone-500 font-medium mt-0.5">
                  Update customer records, nominee contact, KYC documents, and account status.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setEditingCustomer(null);
                  setEditDuplicateWarning(null);
                  setEditFormError('');
                }}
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
                      onChange={(e) => {
                        const clean = sanitizePhoneInput(e.target.value);
                        setEditFormData({ ...editFormData, phone: clean });
                        checkDuplicateForEdit('phone', clean);
                      }}
                      placeholder="10-digit number"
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
                  <AadhaarUidaiLinkButton aadhaar={editFormData.aadharNumber} phone={editFormData.phone || editingCustomer?.phone} />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block font-bold text-stone-800 mb-1">Smart Card (Ration Card) # (12 Chars)</label>
                    <input
                      type="text"
                      maxLength={12}
                      value={editFormData.smartCardNumber}
                      onChange={(e) => {
                        const clean = sanitizeSmartCardInput(e.target.value);
                        setEditFormData({ ...editFormData, smartCardNumber: clean });
                        checkDuplicateForEdit('smartCardNumber', clean);
                      }}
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
                      onChange={(e) => {
                        const clean = sanitizeAadhaarInput(e.target.value);
                        setEditFormData({ ...editFormData, aadharNumber: clean });
                        checkDuplicateForEdit('aadharNumber', clean);
                      }}
                      placeholder="12-digit Aadhaar"
                      className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-mono text-stone-900 focus:outline-none focus:border-emerald-600"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-stone-800 mb-1">Voter ID Card #</label>
                    <input
                      type="text"
                      value={editFormData.voterIdNumber}
                      onChange={(e) => {
                        setEditFormData({ ...editFormData, voterIdNumber: e.target.value.toUpperCase() });
                      }}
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
                      onChange={(e) => {
                        setEditFormData({ ...editFormData, panNumber: sanitizePanInput(e.target.value) });
                      }}
                      placeholder="10-char PAN (e.g. ABCDE1234F)"
                      className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-mono uppercase text-stone-900 focus:outline-none focus:border-emerald-600"
                    />
                  </div>
                </div>

                {/* Edit real-time duplicate warning */}
                {editDuplicateWarning && (
                  <div className="p-2.5 bg-rose-50 border-2 border-rose-400 rounded-xl text-rose-800 text-xs flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                    <div>
                      <p className="font-bold">
                        ⚠️ Duplicate KYC Detected! Number already registered.
                      </p>
                      <p className="text-[11px] text-rose-700 mt-0.5">
                        Matched {editDuplicateWarning.field} (<strong>{editDuplicateWarning.value}</strong>) belonging to: <strong>{editDuplicateWarning.customer.name}</strong> ({editDuplicateWarning.customer.customerId ? formatShortCustomerId(editDuplicateWarning.customer.customerId) : ''} • Area: {editDuplicateWarning.customer.area || 'N/A'})
                      </p>
                    </div>
                  </div>
                )}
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
                  onClick={() => setEditingCustomer(null)}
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

      {/* Duplicate Customer Merge Modal (Requires full DELETE permission on 'customers') */}
      {isMergeModalOpen && (() => {
        const selectedSource = mergeSourceCustomer || mergeSourceCandidates.find((c: any) => c._id === mergeSourceId);
        const selectedTarget = mergeTargetCustomer || mergeTargetCandidates.find((c: any) => c._id === mergeTargetId);
        const sourceMatches = mergeSourceCandidates.filter((c: any) => c._id !== mergeTargetId);
        const targetMatches = mergeTargetCandidates.filter((c: any) => c._id !== mergeSourceId);
        const crossBranchSelected =
          selectedSource &&
          selectedTarget &&
          extractBranchId(selectedSource.branchId) !== extractBranchId(selectedTarget.branchId);

        const closeMergeModal = () => {
          setIsMergeModalOpen(false);
          setMergeSourceSearch('');
          setMergeTargetSearch('');
          setShowMergeSourceList(false);
          setShowMergeTargetList(false);
        };

        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/70 p-4">
            <div className="bg-[#ffffff] rounded-2xl max-w-lg w-full max-h-[92vh] overflow-y-auto p-6 space-y-4 shadow-2xl border border-emerald-900/30 text-xs">
              <div className="flex items-center justify-between border-b border-[#cde0d3] pb-3">
                <div>
                  <h3 className="text-base font-black text-stone-900 flex items-center gap-2">
                    <GitMerge className="w-5 h-5 text-amber-700" />
                    <span>Duplicate Customer Merge</span>
                  </h3>
                  <p className="text-xs text-stone-500 font-medium mt-0.5">
                    Search by name, CUS ID, phone, area, or Aadhaar to consolidate a duplicate customer into a primary profile.
                  </p>
                </div>
                <button onClick={closeMergeModal} className="p-1 text-stone-400 hover:text-stone-700 cursor-pointer">
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="space-y-3">
                <div className="relative">
                  <label className="block font-bold text-stone-800 mb-1">
                    1. Duplicate Customer to Merge (Source — will be removed) *
                  </label>
                  {selectedSource ? (
                    <div className="flex items-center justify-between gap-2 px-3 py-2 bg-rose-50 border border-rose-300 rounded-xl">
                      <div className="min-w-0">
                        <p className="font-black text-rose-950 truncate">
                          {selectedSource.name} <span className="font-mono font-bold text-rose-700" title={selectedSource.customerId}>({formatShortCustomerId(selectedSource.customerId)})</span>
                        </p>
                        <p className="text-[11px] text-rose-800 truncate">
                          {selectedSource.phone || 'No phone'} • {selectedSource.area || 'No Area'} • {selectedSource.loans?.length || 0} loan(s) • {selectedSource.branchId?.code || selectedSource.branchId?.name || ''}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setMergeSourceId('');
                          setMergeSourceCustomer(null);
                          setMergeSourceSearch('');
                          setShowMergeSourceList(true);
                        }}
                        className="p-1 rounded-lg text-rose-700 hover:bg-rose-100 cursor-pointer shrink-0"
                        title="Clear selected source customer"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  ) : (
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-stone-400 absolute left-3 top-2.5 pointer-events-none" />
                      <input
                        type="text"
                        value={mergeSourceSearch}
                        onFocus={() => {
                          setShowMergeSourceList(true);
                          setShowMergeTargetList(false);
                        }}
                        onChange={(e) => {
                          setMergeSourceSearch(e.target.value);
                          setShowMergeSourceList(true);
                        }}
                        placeholder="Search duplicate customer (name, CUS ID, phone, area)..."
                        className="w-full pl-8 pr-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-semibold text-stone-900 focus:outline-none focus:border-emerald-600"
                      />
                      {showMergeSourceList && (
                        <div className="mt-1 max-h-48 overflow-y-auto bg-white border border-[#cde0d3] rounded-xl shadow-lg divide-y divide-stone-100 z-20 relative">
                          {isMergeSourceFetching && sourceMatches.length === 0 ? (
                            <div className="px-3 py-2.5 text-stone-400 italic">Searching customers...</div>
                          ) : sourceMatches.length === 0 ? (
                            <div className="px-3 py-2.5 text-stone-400 italic">No matching customers found.</div>
                          ) : (
                            sourceMatches.map((c: any) => (
                              <button
                                key={c._id}
                                type="button"
                                onClick={() => {
                                  setMergeSourceId(c._id);
                                  setMergeSourceCustomer(c);
                                  setMergeSourceSearch('');
                                  setShowMergeSourceList(false);
                                }}
                                className="w-full text-left px-3 py-2 hover:bg-amber-50 transition cursor-pointer flex items-center justify-between gap-2"
                              >
                                <div className="min-w-0">
                                  <span className="font-bold text-stone-900 block truncate">
                                    {c.name} <span className="font-mono text-amber-800" title={c.customerId}>({formatShortCustomerId(c.customerId)})</span>
                                  </span>
                                  <span className="text-[10px] text-stone-500 block truncate">
                                    {c.phone || 'no phone'} • {c.area || 'No Area'} • {c.loans?.length || 0} loan(s)
                                  </span>
                                </div>
                                {c.branchId?.code && (
                                  <span className="px-1.5 py-0.5 rounded bg-stone-100 text-stone-700 font-mono text-[10px] font-bold shrink-0">
                                    {c.branchId.code}
                                  </span>
                                )}
                              </button>
                            ))
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                <div className="relative">
                  <label className="block font-bold text-stone-800 mb-1">
                    2. Primary Customer Profile to Keep (Target — will inherit all loans) *
                  </label>
                  {selectedTarget ? (
                    <div className="flex items-center justify-between gap-2 px-3 py-2 bg-emerald-50 border border-emerald-300 rounded-xl">
                      <div className="min-w-0">
                        <p className="font-black text-emerald-950 truncate">
                          {selectedTarget.name} <span className="font-mono font-bold text-emerald-700" title={selectedTarget.customerId}>({formatShortCustomerId(selectedTarget.customerId)})</span>
                        </p>
                        <p className="text-[11px] text-emerald-800 truncate">
                          {selectedTarget.phone || 'No phone'} • {selectedTarget.area || 'No Area'} • {selectedTarget.loans?.length || 0} loan(s) • {selectedTarget.branchId?.code || selectedTarget.branchId?.name || ''}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setMergeTargetId('');
                          setMergeTargetCustomer(null);
                          setMergeTargetSearch('');
                          setShowMergeTargetList(true);
                        }}
                        className="p-1 rounded-lg text-emerald-700 hover:bg-emerald-100 cursor-pointer shrink-0"
                        title="Clear selected target customer"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  ) : (
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-stone-400 absolute left-3 top-2.5 pointer-events-none" />
                      <input
                        type="text"
                        value={mergeTargetSearch}
                        onFocus={() => {
                          setShowMergeTargetList(true);
                          setShowMergeSourceList(false);
                        }}
                        onChange={(e) => {
                          setMergeTargetSearch(e.target.value);
                          setShowMergeTargetList(true);
                        }}
                        placeholder="Search primary customer to keep (name, CUS ID, phone, area)..."
                        className="w-full pl-8 pr-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-semibold text-stone-900 focus:outline-none focus:border-emerald-600"
                      />
                      {showMergeTargetList && (
                        <div className="mt-1 max-h-48 overflow-y-auto bg-white border border-[#cde0d3] rounded-xl shadow-lg divide-y divide-stone-100 z-20 relative">
                          {isMergeTargetFetching && targetMatches.length === 0 ? (
                            <div className="px-3 py-2.5 text-stone-400 italic">Searching customers...</div>
                          ) : targetMatches.length === 0 ? (
                            <div className="px-3 py-2.5 text-stone-400 italic">No matching customers found.</div>
                          ) : (
                            targetMatches.map((c: any) => (
                              <button
                                key={c._id}
                                type="button"
                                onClick={() => {
                                  setMergeTargetId(c._id);
                                  setMergeTargetCustomer(c);
                                  setMergeTargetSearch('');
                                  setShowMergeTargetList(false);
                                }}
                                className="w-full text-left px-3 py-2 hover:bg-emerald-50 transition cursor-pointer flex items-center justify-between gap-2"
                              >
                                <div className="min-w-0">
                                  <span className="font-bold text-stone-900 block truncate">
                                    {c.name} <span className="font-mono text-emerald-800" title={c.customerId}>({formatShortCustomerId(c.customerId)})</span>
                                  </span>
                                  <span className="text-[10px] text-stone-500 block truncate">
                                    {c.phone || 'no phone'} • {c.area || 'No Area'} • {c.loans?.length || 0} loan(s)
                                  </span>
                                </div>
                                {c.branchId?.code && (
                                  <span className="px-1.5 py-0.5 rounded bg-stone-100 text-stone-700 font-mono text-[10px] font-bold shrink-0">
                                    {c.branchId.code}
                                  </span>
                                )}
                              </button>
                            ))
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {crossBranchSelected && (
                  <div className="p-2.5 bg-rose-50 border border-rose-300 rounded-xl text-rose-800 font-bold">
                    Cannot merge customers from different branches. Please select both customers from the same branch.
                  </div>
                )}

                <div className="p-3 bg-amber-50 rounded-xl border border-amber-200 text-stone-700 space-y-1">
                  <p className="font-bold text-amber-900 flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-700" />
                    <span>Merge Behavior:</span>
                  </p>
                  <p>• All past and active loans, installments, payments &amp; missing KYC fields transfer safely to the target profile.</p>
                  <p>• Loan cycles are chronologically sequenced by disbursed date (Cycle 1, Cycle 2, etc.).</p>
                  <p>• The source customer ID will be permanently removed after consolidation.</p>
                </div>

                <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#cde0d3]">
                  <button
                    type="button"
                    onClick={closeMergeModal}
                    className="px-4 py-2 border border-[#cde0d3] rounded-xl font-bold text-stone-700 hover:bg-[#edf5ef] cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={mergeCustMutation.isPending || !mergeSourceId || !mergeTargetId || mergeSourceId === mergeTargetId || Boolean(crossBranchSelected)}
                    onClick={async () => {
                      const srcName = selectedSource?.name || 'Source Customer';
                      const srcCode = selectedSource?.customerId ? formatShortCustomerId(selectedSource.customerId) : mergeSourceId;
                      const tgtName = selectedTarget?.name || 'Target Customer';
                      const tgtCode = selectedTarget?.customerId ? formatShortCustomerId(selectedTarget.customerId) : mergeTargetId;
                      const ok = await uiConfirm({
                        title: 'Permanently Merge Duplicate Customer?',
                        subtitle: `${srcName} (${srcCode}) → ${tgtName} (${tgtCode})`,
                        message: `Are you sure you want to merge ${srcName} (${srcCode}) into ${tgtName} (${tgtCode})?`,
                        details: 'All loans, installments, payments & KYC fields transfer to the primary profile and the duplicate customer ID will be permanently deleted.',
                        tone: 'danger',
                        confirmLabel: 'Yes, Merge & Delete Duplicate'
                      });
                      if (!ok) return;
                      mergeCustMutation.mutate({
                        sourceCustomerId: mergeSourceId,
                        targetCustomerId: mergeTargetId
                      });
                    }}
                    className="px-5 py-2 bg-[#163322] hover:bg-black text-amber-300 font-bold rounded-xl shadow-xs disabled:opacity-50 cursor-pointer"
                  >
                    {mergeCustMutation.isPending ? 'Merging...' : 'Confirm & Consolidate Profiles'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}
      <CustomerLocationModal
        customer={locationModalCustomer}
        onClose={() => setLocationModalCustomer(null)}
      />
    </div>
  );
};
