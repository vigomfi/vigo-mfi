import React, { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { useDebounce } from '../hooks/useDebounce';
import { useProgressiveRender } from '../utils/useProgressiveRender';
import { getRestoredNavFilters, saveLoanNavContext, toLoanNavItems, LoanNavContext } from '../utils/loanNavQueue';
import {
  sanitizePhoneInput,
  validateOptionalPhone10,
  validateRequiredPhone10,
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
import { LocationInputField } from '../components/CustomerLocationModal';
import { formatLocationText, parseLocationInput, buildGoogleMapsUrl } from '../utils/location';
import { 
  HandCoins, 
  Plus, 
  Search, 
  CheckCircle2, 
  ArrowUpRight, 
  Calculator,
  ShieldCheck,
  UserCheck,
  FileCheck2,
  AlertCircle,
  AlertTriangle,
  CreditCard,
  User,
  Check,
  X,
  FileText,
  Calendar,
  Layers,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  IndianRupee,
  Phone,
  ArrowRightLeft,
  ArrowUpDown,
  CheckSquare,
  Edit3,
  Users,
  ChevronDown,
  ChevronUp,
  ArrowUp,
  ArrowDown,
  Eye,
  EyeOff,
  MapPin
} from 'lucide-react';
import { api } from '../services/api';
import { useAuth, useBranch } from '../context/appContexts';
import { usePagePermission } from '../hooks/usePagePermission';
import { extractBranchId, getPageCapabilities } from '../utils/permissions';
import { LoanProductPreset, WeekAmortization, AmortizationSlab } from '../types';
import { getIstDateString } from '../utils/dateUtils';
import { SortableTh } from '../components/SortableTh';
import { ShowFilterBar } from '../components/ShowFilterBar';
import { sortRowsByKey, SortDirection, SortState } from '../utils/tableSort';
import { getLoanMonthlyScheduleLabel, isMonthlyLoan } from '../utils/scheduleLabel';
import { formatLoanStatusLabel } from '../utils/loanStatusLabel';
import {
  formatShortCustomerId,
  formatShortGroupCode,
  formatShortLoanNumber,
  formatProductTierName,
  matchesCustomerIdSearch,
  matchesGroupCodeSearch,
  validateShortOrCanonicalCustomerId,
  validateShortOrCanonicalGroupCode,
  validateShortOrCanonicalLoanNumber
} from '../utils/loanNumber';
import { GlassTableSkeleton } from '../components/GlassTableSkeleton';
import { DateInputWithArrows } from '../components/DateInputWithArrows';
import { MemoFreeze } from '../components/MemoFreeze';
import { useScopedState } from '../hooks/useScopedState';
import { uiAlert, uiConfirm } from '../utils/uiConfirm';
import { numInputValue, parseNumInput } from '../utils/numberInput';

const EMPTY_STRING_ARRAY: string[] = [];

const getDayOrdinal = (d: number) => {
  const n = Math.floor(Number(d) || 0);
  if (n % 10 === 1 && n !== 11) return `${n}st`;
  if (n % 10 === 2 && n !== 12) return `${n}nd`;
  if (n % 10 === 3 && n !== 13) return `${n}rd`;
  return `${n}th`;
};

const WEEKDAY_INDEX_MAP: Record<string, number> = {
  SUNDAY: 0, MONDAY: 1, TUESDAY: 2, WEDNESDAY: 3, THURSDAY: 4, FRIDAY: 5, SATURDAY: 6
};

const computeFirstInstallmentDateDetails = (params: {
  loanDate: string;
  frequency: 'WEEKLY' | 'MONTHLY' | string;
  collectionDay: string;
  monthlyScheduleType?: 'DATE_OF_MONTH' | 'DAY_OF_WEEK_PATTERN';
  monthlyDayOfMonth?: number;
  monthlyWeekOrdinal?: number;
  monthlyWeekday?: string;
}): { dateStr: string; adjustedFromSunday: boolean; nominalSundayStr?: string } => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(params.loanDate || ''))) {
    return { dateStr: '', adjustedFromSunday: false };
  }
  const base = new Date(`${params.loanDate}T12:00:00Z`);
  if (isNaN(base.getTime())) {
    return { dateStr: '', adjustedFromSunday: false };
  }

  const effectiveFreq = params.collectionDay === 'MONTHLY' ? 'MONTHLY' : (params.frequency || 'WEEKLY');
  if (effectiveFreq === 'WEEKLY') {
    const targetIdx = WEEKDAY_INDEX_MAP[String(params.collectionDay || 'MONDAY').toUpperCase().trim()];
    let daysToAdd = 7;
    if (targetIdx !== undefined) {
      daysToAdd = (targetIdx - base.getUTCDay() + 7) % 7;
      if (daysToAdd === 0) daysToAdd = 7;
    }
    const d = new Date(base);
    d.setUTCDate(d.getUTCDate() + daysToAdd);
    return { dateStr: d.toISOString().split('T')[0], adjustedFromSunday: false };
  }

  const nextMonthIdx = base.getUTCMonth() + 1;
  const targetYear = base.getUTCFullYear() + Math.floor(nextMonthIdx / 12);
  const targetMonth = ((nextMonthIdx % 12) + 12) % 12;

  let monthlyDate: Date;
  if (params.monthlyScheduleType === 'DAY_OF_WEEK_PATTERN') {
    const dayIdx = WEEKDAY_INDEX_MAP[String(params.monthlyWeekday || 'FRIDAY').toUpperCase().trim()] ?? 5;
    const firstOfMonth = new Date(Date.UTC(targetYear, targetMonth, 1, 12, 0, 0));
    let offset = dayIdx - firstOfMonth.getUTCDay();
    if (offset < 0) offset += 7;
    let targetDay = 1 + offset + (((params.monthlyWeekOrdinal || 2) - 1) * 7);
    const daysInMonth = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
    if (targetDay > daysInMonth) targetDay -= 7;
    monthlyDate = new Date(Date.UTC(targetYear, targetMonth, targetDay, 12, 0, 0));
  } else {
    const daysInMonth = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
    const clampedDay = Math.min(daysInMonth, Math.max(1, Number(params.monthlyDayOfMonth) || 5));
    monthlyDate = new Date(Date.UTC(targetYear, targetMonth, clampedDay, 12, 0, 0));
  }

  // Monthly installments landing on Sunday move to the previous day (Saturday)
  if (monthlyDate.getUTCDay() === 0) {
    const nominalSundayStr = monthlyDate.toISOString().split('T')[0];
    monthlyDate.setUTCDate(monthlyDate.getUTCDate() - 1);
    return {
      dateStr: monthlyDate.toISOString().split('T')[0],
      adjustedFromSunday: true,
      nominalSundayStr
    };
  }

  return {
    dateStr: monthlyDate.toISOString().split('T')[0],
    adjustedFromSunday: false
  };
};

const computeFirstInstallmentDateStr = (params: Parameters<typeof computeFirstInstallmentDateDetails>[0]): string =>
  computeFirstInstallmentDateDetails(params).dateStr;

function expandSlabsToSchedule(slabs: AmortizationSlab[]): WeekAmortization[] {
  const schedule: WeekAmortization[] = [];
  for (const slab of slabs) {
    for (let w = slab.fromWeek; w <= slab.toWeek; w++) {
      schedule.push({
        week: w,
        principal: slab.principal,
        interest: slab.interest,
        savings: slab.savings,
        total: slab.total
      });
    }
  }
  return schedule;
}

const GlassLoanTableSkeleton: React.FC<{ columnsCount: number; hasLeadingCheckbox?: boolean }> = ({
  columnsCount,
  hasLeadingCheckbox = false
}) => (
  <GlassTableSkeleton
    rows={6}
    columns={columnsCount}
    density="compact"
    hasLeadingCheckbox={hasLeadingCheckbox}
    hasActionColumn={true}
  />
);

export const Loans: React.FC = () => {
  const { user, isAdmin: isMainAdmin, isBranchAdmin, isManager } = useAuth();
  const { selectedBranchId, selectedBranch, branches, isReadOnlyBranch } = useBranch();
  const { canCreate, canEdit } = usePagePermission('loans');
  const queryClient = useQueryClient();
  const location = useLocation();
  const initialNavFilters = getRestoredNavFilters('loan', location.state);
  const [searchParams, setSearchParams] = useSearchParams();
  const urlDate = searchParams.get('date');
  const [dateState, setDateState] = useState<{ syncedUrl: string | null; value: string }>(() => ({
    syncedUrl: urlDate,
    value: urlDate || initialNavFilters?.dateFilter || ''
  }));
  const dateFilter = urlDate && dateState.syncedUrl !== urlDate ? urlDate : dateState.value;
  const setDateFilter = (nextDate: string) => setDateState({ syncedUrl: urlDate, value: nextDate });

  const isStaff = user?.role === 'COLLECTION_STAFF';
  const isManagerOrAdmin = isMainAdmin || isBranchAdmin || isManager;
  const canMutate = canEdit;

  // Edit Loan Modal States (Manager & Admin - All Fields)
  const [editingLoan, setEditingLoan] = useState<any | null>(null);
  const [savingsSort, setSavingsSort] = useState<SortState<'loanNumber' | 'customerName' | 'groupName' | 'closedDate' | 'principal' | 'savingsAmount' | 'staffName'> | null>(null);
  const toggleSavingsSort = (
    key: 'loanNumber' | 'customerName' | 'groupName' | 'closedDate' | 'principal' | 'savingsAmount' | 'staffName',
    defaultDir: SortDirection = 'asc'
  ) => {
    setSavingsSort(prev =>
      prev && prev.key === key
        ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' }
        : { key, dir: defaultDir }
    );
  };
  const [editLoanForm, setEditLoanForm] = useState({
    loanNumber: '',
    customerId: '',
    productType: '',
    cycle: 1,
    principal: 0,
    interestAmount: 0,
    docCharges: 0,
    savingsAmount: 0,
    totalPayable: 0,
    outstandingTotal: 0,
    totalPaid: 0,
    tenureWeeks: 0,
    status: 'ACTIVE',
    collectionDay: 'MONDAY',
    assignedStaffName: '',
    customerName: '',
    customerPhone: '',
    guardianRelation: '',
    spouseName: '',
    nomineeName: '',
    nomineePhone: '',
    repaymentFrequency: 'WEEKLY',
    notes: ''
  });
  const [editLoanError, setEditLoanError] = useState('');

  const [statusFilter, setStatusFilter] = useState<string>(() => String(initialNavFilters?.statusFilter ?? 'ALL'));
  const [showClosed, setShowClosed] = useState<boolean>(() => Boolean(initialNavFilters?.showClosed));
  const [showSavingsPending, setShowSavingsPending] = useState<boolean>(() => Boolean(initialNavFilters?.showSavingsPending));
  const [returnSavingsLoan, setReturnSavingsLoan] = useState<any | null>(null);
  const [returnMethod, setReturnMethod] = useState<'CASH' | 'BANK_TRANSFER'>('CASH');
  const [returnCaId, setReturnCaId] = useState('');
  const [returnDate, setReturnDate] = useState<string>(() => getIstDateString());
  const [returnRemarks, setReturnRemarks] = useState('');
  const [search, setSearch] = useState<string>(() => String(initialNavFilters?.search ?? ''));
  const debouncedSearch = useDebounce(search, 300);
  const [isApplyModalOpen, setIsApplyModalOpen] = useState(() =>
    Boolean(searchParams.get('action') === 'new' || searchParams.get('enquiryId') || searchParams.get('customerId'))
  );

  // Verification modal states (for Collection Staff or Manager)
  const [verifyingLoan, setVerifyingLoan] = useState<any | null>(null);
  const [verificationForm, setVerificationForm] = useState({
    smartCardNumber: '',
    aadharNumber: '',
    voterIdNumber: '',
    panNumber: '',
    remarks: ''
  });
  const [verificationError, setVerificationError] = useState('');

  // Manager Review / Approval modal state
  const [reviewLoan, setReviewLoan] = useState<any | null>(null);
  const [approvalRemarks, setApprovalRemarks] = useState('');

  // Day Filter & Show Filters
  const [selectedDayFilter, setSelectedDayFilter] = useState<string>(() => String(initialNavFilters?.selectedDayFilter ?? 'ALL'));
  const [staffFilter, setStaffFilter] = useState<string>(() => String(initialNavFilters?.staffFilter ?? 'ALL'));
  const [sortBy, setSortBy] = useState<string>(() => String(initialNavFilters?.sortBy ?? 'newest'));
  const [hasExplicitSort, setHasExplicitSort] = useState<boolean>(() => Boolean(initialNavFilters?.hasExplicitSort));

  // Multi-select & Bulk Transfer + Pagination States
  const [pageSize, setPageSize] = useState<number | 'ALL'>(() => initialNavFilters?.pageSize ?? 50);
  const [selectionMode, setSelectionMode] = useState<'CUSTOMER' | 'GROUP'>(() => initialNavFilters?.selectionMode ?? 'CUSTOMER');
  const loanPageScope = `${selectedBranchId}|${selectedDayFilter}|${statusFilter}|${staffFilter}|${debouncedSearch}|${dateFilter}|${String(showClosed)}|${String(showSavingsPending)}|${selectionMode}|${String(pageSize)}`;
  const [selectedLoanIds, setSelectedLoanIds] = useScopedState<string[]>(EMPTY_STRING_ARRAY, loanPageScope);
  const [currentPage, setCurrentPage] = useScopedState<number>(Number(initialNavFilters?.currentPage) || 1, loanPageScope);
  const [isTransferModalOpen, setIsTransferModalOpen] = useState(false);
  const [transferTargetLoanIds, setTransferTargetLoanIds] = useState<string[]>([]);
  const [transferStaffId, setTransferStaffId] = useState('');
  const [transferType, setTransferType] = useState<'PERMANENT' | 'TEMPORARY'>('PERMANENT');
  const [transferRemarks, setTransferRemarks] = useState('');
  const [expandedGroupIds, setExpandedGroupIds] = useState<string[]>([]);
  const [subGroupSort, setSubGroupSort] = useState<SortState | null>(null);
  const [modalPaySort, setModalPaySort] = useState<SortState | null>(null);

  const toggleSubGroupSort = (key: string, defaultDir: SortDirection = 'asc') => {
    setSubGroupSort((prev) =>
      prev && prev.key === key ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: defaultDir }
    );
  };
  const toggleModalPaySort = (key: string, defaultDir: SortDirection = 'asc') => {
    setModalPaySort((prev) =>
      prev && prev.key === key ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: defaultDir }
    );
  };

  // Repayment Collections Quick Modal State
  const [viewingLoanCollectionsId, setViewingLoanCollectionsId] = useState<string | null>(null);

  const { data: modalLoanData, isLoading: isModalLoanLoading } = useQuery({
    queryKey: ['loanCollectionsModal', viewingLoanCollectionsId],
    queryFn: () => api.getLoan(viewingLoanCollectionsId!),
    enabled: !!viewingLoanCollectionsId
  });

  // Slabs schedule state for loan creation
  const [slabs, setSlabs] = useState<AmortizationSlab[]>([]);
  const [customerSearchTerm, setCustomerSearchTerm] = useState('');
  const [isCustomerSearchOpen, setIsCustomerSearchOpen] = useState(false);
  const [groupSearchTerm, setGroupSearchTerm] = useState('');
  const [isGroupSearchOpen, setIsGroupSearchOpen] = useState(false);
  const [selectedGroupId, setSelectedGroupId] = useState('');

  const [customerPriorLoansCount, setCustomerPriorLoansCount] = useState<number | null>(null);

  // Manager Formal Loan Creation Form State
  const [rawManagerLoanForm, setRawManagerLoanForm] = useState(() => {
    const enquiryId = searchParams.get('enquiryId') || '';
    const name = searchParams.get('name') || '';
    const place = searchParams.get('place') || '';
    const phone = searchParams.get('phone') || '';
    const amount = searchParams.get('amount');
    const smartCard = searchParams.get('smartCard') || '';
    const aadhar = searchParams.get('aadhar') || '';
    const voterId = searchParams.get('voterId') || '';
    const pan = searchParams.get('pan') || '';
    const spouse = searchParams.get('spouse') || '';
    const nominee = searchParams.get('nominee') || '';
    const nomineeRel = searchParams.get('nomineeRel') || 'Spouse';
    return {
      customerId: '',
      customCustomerId: '',
      customerName: name,
      customerPhone: phone,
      guardianRelation: (searchParams.get('guardianRelation') || 'W/O') as '' | 'W/O' | 'D/O' | 'S/O' | 'C/O',
      spouseName: spouse,
      area: place,
      location: '',
      nomineeName: nominee,
      nomineeRelationship: nomineeRel,
      nomineePhone: '',
      smartCardNumber: smartCard,
      aadharNumber: aadhar,
      voterIdNumber: voterId,
      panNumber: pan,
      groupNo: '',
      groupName: '',
      collectionDay: 'MONDAY',
      loanNumber: '',
      cycle: 1,
      loanCategory: 'REGULAR' as 'REGULAR' | 'SPECIAL',
      frequency: 'WEEKLY' as 'WEEKLY' | 'MONTHLY',
      monthlyScheduleType: 'DATE_OF_MONTH' as 'DATE_OF_MONTH' | 'DAY_OF_WEEK_PATTERN',
      monthlyDayOfMonth: 5,
      monthlyWeekOrdinal: 2,
      monthlyWeekday: 'FRIDAY',
      year: new Date().getFullYear(),
      month: new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', month: 'long' }),
      loanDate: getIstDateString(),
      firstInstallmentDate: '',
      selectedPresetCode: '',
      loanAmount: amount ? parseFloat(amount) || 0 : 0,
      interest: 0,
      documentCharge: 0,
      savingsAmount: 0,
      noOfWeeks: 0,
      weeksAmountSplit: [] as WeekAmortization[],
      enquiryId
    };
  });

  const [kycDuplicateWarning, setKycDuplicateWarning] = useState<{
    field: string;
    value: string;
    customer: any;
  } | null>(null);

  const [selectedNoReloanWarning, setSelectedNoReloanWarning] = useState<{
    reason: string;
    byName: string;
  } | null>(null);
  const [isFirstDueDateManual, setIsFirstDueDateManual] = useState(false);
  const [manualSundayAdjustedNotice, setManualSundayAdjustedNotice] = useState<{ from: string; to: string } | null>(null);

  const isServerPaginated = !showSavingsPending && selectionMode === 'CUSTOMER' && pageSize !== 'ALL';

  const loansQueryParams = React.useMemo(() => ({
    branchId: selectedBranchId,
    status: !showSavingsPending && statusFilter !== 'ALL' ? statusFilter : undefined,
    assignedStaffId: staffFilter !== 'ALL' ? staffFilter : undefined,
    collectionDay: selectedDayFilter !== 'ALL' ? selectedDayFilter : undefined,
    date: dateFilter || undefined,
    search: debouncedSearch || undefined,
    sortBy,
    excludeClosed: !showSavingsPending && statusFilter === 'ALL' && !showClosed ? 'true' : undefined,
    closedFirst: !showSavingsPending && statusFilter === 'ALL' && showClosed && !hasExplicitSort ? 'true' : undefined,
    savingsPending: showSavingsPending ? 'true' : undefined,
    includeCounts: 'true',
    compact: 'true',
    limit: pageSize
  }), [selectedBranchId, showSavingsPending, statusFilter, staffFilter, selectedDayFilter, dateFilter, debouncedSearch, sortBy, showClosed, hasExplicitSort, pageSize]);

  // Queries
  const { data: loansData, isLoading, dataUpdatedAt: loansDataUpdatedAt } = useQuery({
    queryKey: [
      'loans',
      selectedBranchId,
      statusFilter,
      staffFilter,
      selectedDayFilter,
      debouncedSearch,
      dateFilter,
      showClosed,
      showSavingsPending,
      selectionMode,
      sortBy,
      hasExplicitSort,
      isServerPaginated ? currentPage : 1,
      isServerPaginated ? pageSize : 'ALL',
      user?.role,
      user?._id
    ],
    queryFn: () => api.getLoans({
      ...loansQueryParams,
      page: isServerPaginated ? currentPage : 1,
      limit: isServerPaginated ? pageSize : 'ALL'
    }),
    placeholderData: (previousData) => previousData,
    staleTime: 5 * 60 * 1000
  });

  const { data: customersData } = useQuery({
    queryKey: ['customersList', selectedBranchId],
    queryFn: () => api.getCustomers({ branchId: selectedBranchId, limit: 10000, compact: 'true' }),
    enabled: isApplyModalOpen,
    staleTime: 5 * 60 * 1000
  });

  const { data: groupsData } = useQuery({
    queryKey: ['groupsList', selectedBranchId],
    queryFn: () => api.getGroups({ branchId: selectedBranchId }),
    enabled: isApplyModalOpen,
    staleTime: 5 * 60 * 1000
  });

  const { data: staffUsersData } = useQuery({
    queryKey: ['staffUsersList', selectedBranchId],
    queryFn: () => api.getUsers({ role: 'COLLECTION_STAFF', branchId: selectedBranchId }),
    staleTime: 5 * 60 * 1000
  });

  const { data: presetsData } = useQuery({
    queryKey: ['loanPresets'],
    queryFn: () => api.getLoanPresets(),
    staleTime: 10 * 60 * 1000
  });

  const rawLoans = React.useMemo(() => loansData?.loans || [], [loansData?.loans]);
  const customers = React.useMemo(() => customersData?.customers || [], [customersData?.customers]);
  const groups = React.useMemo(() => groupsData?.groups || [], [groupsData?.groups]);
  const staffUsers = (staffUsersData?.users || []).filter((u: any) => u.active !== false && u.status !== 'INACTIVE');
  const presets: LoanProductPreset[] = presetsData?.presets || [];

  const urlCustomerId = searchParams.get('customerId');
  const [dismissedUrlCustomer, setDismissedUrlCustomer] = useState(false);
  const autoUrlCustomer =
    !dismissedUrlCustomer && isApplyModalOpen && urlCustomerId && !rawManagerLoanForm.customerId && customers.length > 0
      ? customers.find((c: any) => String(c._id) === urlCustomerId || c.customerId === urlCustomerId) || null
      : null;

  const { data: autoCustomerLoansData } = useQuery({
    queryKey: ['autoUrlCustomerLoans', selectedBranchId, autoUrlCustomer?._id],
    queryFn: () => api.getLoans({ branchId: selectedBranchId, customerId: autoUrlCustomer._id, limit: 100 }),
    enabled: Boolean(autoUrlCustomer?._id),
    staleTime: 5 * 60 * 1000
  });

  const managerLoanForm = React.useMemo(() => {
    if (!autoUrlCustomer) return rawManagerLoanForm;
    const localMatches = rawLoans.filter((l: any) => String(l.customerId?._id || l.customerId) === String(autoUrlCustomer._id));
    const allCustLoans = autoCustomerLoansData?.loans || localMatches;
    const maxCycle = allCustLoans.reduce((m: number, l: any) => Math.max(m, Number(l.cycle || 0)), 0);
    const nextCycle = allCustLoans.length > 0 ? Math.max(allCustLoans.length + 1, maxCycle + 1) : 1;
    return {
      ...rawManagerLoanForm,
      customerId: autoUrlCustomer._id,
      customCustomerId: formatShortCustomerId(autoUrlCustomer.customerId),
      cycle: nextCycle,
      customerName: autoUrlCustomer.name,
      customerPhone: autoUrlCustomer.phone || '',
      guardianRelation: autoUrlCustomer.guardianRelation || '',
      spouseName: autoUrlCustomer.spouseName || '',
      area: autoUrlCustomer.area || rawManagerLoanForm.area,
      location: formatLocationText(autoUrlCustomer.location) || rawManagerLoanForm.location,
      nomineeName: autoUrlCustomer.nomineeName || '',
      nomineeRelationship: autoUrlCustomer.nomineeRelationship || 'Spouse',
      nomineePhone: autoUrlCustomer.nomineePhone || '',
      smartCardNumber: autoUrlCustomer.smartCardNumber || '',
      aadharNumber: autoUrlCustomer.aadharNumber || '',
      voterIdNumber: autoUrlCustomer.voterIdNumber || '',
      panNumber: autoUrlCustomer.panNumber || ''
    };
  }, [autoUrlCustomer, autoCustomerLoansData, rawLoans, rawManagerLoanForm]);

  const setManagerLoanForm: React.Dispatch<React.SetStateAction<typeof rawManagerLoanForm>> = (updater) => {
    setRawManagerLoanForm((prev) => {
      const base = autoUrlCustomer && !prev.customerId ? managerLoanForm : prev;
      return typeof updater === 'function' ? updater(base) : updater;
    });
  };

  const effectivePriorLoansCount = customerPriorLoansCount ?? (
    autoUrlCustomer
      ? (autoCustomerLoansData?.loans?.length ?? rawLoans.filter((l: any) => String(l.customerId?._id || l.customerId) === String(autoUrlCustomer._id)).length)
      : null
  );
  const effectiveNoReloanWarning = selectedNoReloanWarning ?? (
    autoUrlCustomer?.noReloan
      ? { reason: autoUrlCustomer.noReloanReason || '', byName: autoUrlCustomer.noReloanByName || '' }
      : null
  );

  // Filtered and Sorted Loans: Closed loans ALWAYS at bottom
  const visibleLoans = React.useMemo(() => {
    let list = [...rawLoans];

    if (selectedDayFilter !== 'ALL') {
      list = list.filter((l: any) => {
        const d = (l.groupId?.collectionDay || l.collectionDay || '').toUpperCase();
        if (selectedDayFilter === 'MONTHLY') {
          return d === 'MONTHLY' || String(l.repaymentFrequency || '').toUpperCase() === 'MONTHLY';
        }
        return d === selectedDayFilter;
      });
    }

    if (!showClosed && statusFilter === 'ALL') {
      list = list.filter((l: any) => l.status !== 'CLOSED' && l.status !== 'SETTLED');
    }

    if (dateFilter) {
      list = list.filter((l: any) => {
        const d = getIstDateString(l.disbursedDate || l.loanDate || l.createdAt);
        return d === dateFilter;
      });
    }

    return list.sort((a: any, b: any) => {
      if (!hasExplicitSort) {
        const isClosedA = a.status === 'CLOSED' || a.status === 'SETTLED';
        const isClosedB = b.status === 'CLOSED' || b.status === 'SETTLED';
        if (showClosed) {
          if (isClosedA && !isClosedB) return -1; // Closed at top
          if (!isClosedA && isClosedB) return 1;  // Live below
        } else {
          if (isClosedA && !isClosedB) return 1;
          if (!isClosedA && isClosedB) return -1;
        }
      }

      switch (sortBy) {
        case 'oldest':
          return new Date(a.loanDate || a.createdAt).getTime() - new Date(b.loanDate || b.createdAt).getTime();
        case 'loanNumber_asc':
          return formatShortLoanNumber(a.loanNumber || '').localeCompare(formatShortLoanNumber(b.loanNumber || ''), undefined, { numeric: true });
        case 'loanNumber_desc':
          return formatShortLoanNumber(b.loanNumber || '').localeCompare(formatShortLoanNumber(a.loanNumber || ''), undefined, { numeric: true });
        case 'name_asc':
          return (a.customerId?.name || a.customerName || '').localeCompare(b.customerId?.name || b.customerName || '');
        case 'name_desc':
          return (b.customerId?.name || b.customerName || '').localeCompare(a.customerId?.name || a.customerName || '');
        case 'route_asc': {
          const dayOrder: Record<string, number> = { MONDAY: 1, TUESDAY: 2, WEDNESDAY: 3, THURSDAY: 4, FRIDAY: 5, SATURDAY: 6, SUNDAY: 7, MONTHLY: 8 };
          const dayA = dayOrder[(a.groupId?.collectionDay || a.collectionDay || '').toUpperCase()] || 99;
          const dayB = dayOrder[(b.groupId?.collectionDay || b.collectionDay || '').toUpperCase()] || 99;
          if (dayA !== dayB) return dayA - dayB;
          return (a.groupId?.name || a.groupName || '').localeCompare(b.groupId?.name || b.groupName || '', undefined, { numeric: true });
        }
        case 'route_desc': {
          const dayOrder: Record<string, number> = { MONDAY: 1, TUESDAY: 2, WEDNESDAY: 3, THURSDAY: 4, FRIDAY: 5, SATURDAY: 6, SUNDAY: 7, MONTHLY: 8 };
          const dayA = dayOrder[(a.groupId?.collectionDay || a.collectionDay || '').toUpperCase()] || 99;
          const dayB = dayOrder[(b.groupId?.collectionDay || b.collectionDay || '').toUpperCase()] || 99;
          if (dayA !== dayB) return dayB - dayA;
          return (b.groupId?.name || b.groupName || '').localeCompare(a.groupId?.name || a.groupName || '', undefined, { numeric: true });
        }
        case 'staff_asc': {
          const staffA = a.assignedStaffId?.name || a.assignedStaffName || a.collectorName || a.groupId?.staffName || '';
          const staffB = b.assignedStaffId?.name || b.assignedStaffName || b.collectorName || b.groupId?.staffName || '';
          return staffA.localeCompare(staffB);
        }
        case 'staff_desc': {
          const staffA = a.assignedStaffId?.name || a.assignedStaffName || a.collectorName || a.groupId?.staffName || '';
          const staffB = b.assignedStaffId?.name || b.assignedStaffName || b.collectorName || b.groupId?.staffName || '';
          return staffB.localeCompare(staffA);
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
        case 'overdue_desc':
          return (b.overdueAmount || 0) - (a.overdueAmount || 0);
        case 'overdue_asc':
          return (a.overdueAmount || 0) - (b.overdueAmount || 0);
        case 'paid_desc':
          return (b.totalPaid || 0) - (a.totalPaid || 0);
        case 'paid_asc':
          return (a.totalPaid || 0) - (b.totalPaid || 0);
        case 'closedDate_desc':
          return new Date(b.lastPaymentDate || b.closedDate || 0).getTime() - new Date(a.lastPaymentDate || a.closedDate || 0).getTime();
        case 'closedDate_asc':
          return new Date(a.lastPaymentDate || a.closedDate || 0).getTime() - new Date(b.lastPaymentDate || b.closedDate || 0).getTime();
        case 'status_asc':
          return (a.status || '').localeCompare(b.status || '');
        case 'status_desc':
          return (b.status || '').localeCompare(a.status || '');
        case 'newest':
        default:
          return new Date(b.loanDate || b.createdAt).getTime() - new Date(a.loanDate || a.createdAt).getTime();
      }
    });
  }, [rawLoans, selectedDayFilter, sortBy, showClosed, statusFilter, dateFilter, hasExplicitSort]);

  const returnSavingsMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: any }) => api.returnSavings(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['loans'] });
      queryClient.invalidateQueries({ queryKey: ['loan'] });
      queryClient.invalidateQueries({ queryKey: ['dashboardMetrics'] });
      queryClient.invalidateQueries({ queryKey: ['cashbook'] });
      queryClient.invalidateQueries({ queryKey: ['dailyLedger'] });
      queryClient.invalidateQueries({ queryKey: ['denominations'] });
      queryClient.invalidateQueries({ queryKey: ['branches'] });
      queryClient.invalidateQueries({ queryKey: ['auditLogs'] });
      setReturnSavingsLoan(null);
      setReturnRemarks('');
    },
    onError: (err: any) => {
      uiAlert(err?.message || 'Failed to return savings');
    }
  });

  const allSavingsPendingLoans = React.useMemo(() => {
    return (loansData?.loans || []).filter(
      (l: any) => (l.status === 'CLOSED' || l.status === 'SETTLED') && l.savingsReturned === false && Number(l.savingsAmount || 0) > 0
    );
  }, [loansData?.loans]);

  const filteredSavingsPendingLoans = React.useMemo(() => {
    let list = [...allSavingsPendingLoans];
    if (selectedDayFilter !== 'ALL') {
      list = list.filter((l: any) => {
        const d = (l.groupId?.collectionDay || l.collectionDay || '').toUpperCase();
        if (selectedDayFilter === 'MONTHLY') return d === 'MONTHLY' || l.repaymentFrequency === 'MONTHLY';
        return d === selectedDayFilter;
      });
    }
    return savingsSort
      ? sortRowsByKey(list, savingsSort, {
          loanNumber: (l: any) => formatShortLoanNumber(l.loanNumber),
          customerName: (l: any) => l.customerId?.name || l.customerName || '',
          groupName: (l: any) => `${l.groupId?.name || l.groupName || ''} ${l.groupId?.collectionDay || l.collectionDay || ''}`,
          closedDate: (l: any) => (l.closedDate ? new Date(l.closedDate).getTime() : 0),
          principal: (l: any) => Number(l.principal || 0),
          savingsAmount: (l: any) => Number(l.savingsAmount || 0),
          staffName: (l: any) => l.assignedStaffName || l.groupId?.staffName || 'Staff'
        })
      : list;
  }, [allSavingsPendingLoans, selectedDayFilter, savingsSort]);

  const handleToggleSort = (ascKey: string, descKey: string) => {
    setHasExplicitSort(true);
    setSortBy(prev => prev === ascKey ? descKey : ascKey);
    setCurrentPage(1);
  };

  const loans = visibleLoans;
  const savingsPendingBadgeCount = Number(loansData?.counts?.savingsPendingCount ?? allSavingsPendingLoans.length);
  const closedLoansBadgeCount = Number(
    loansData?.counts?.closedCount ??
    (loansData?.loans || []).filter((l: any) => l.status === 'CLOSED' || l.status === 'SETTLED').length
  );

  // Pagination calculations for Customer-Wise Table
  const totalLoansCount = isServerPaginated
    ? Number(loansData?.pagination?.total ?? loans.length)
    : loans.length;
  const totalLoanPages = pageSize === 'ALL'
    ? 1
    : isServerPaginated
      ? Math.max(1, Number(loansData?.pagination?.pages ?? Math.ceil(totalLoansCount / Number(pageSize))))
      : Math.max(1, Math.ceil(totalLoansCount / Number(pageSize)));
  const safeCurrentPage = Math.min(currentPage, totalLoanPages);
  const startLoanIndex = pageSize === 'ALL' ? 0 : (safeCurrentPage - 1) * Number(pageSize);
  const endLoanIndex = pageSize === 'ALL'
    ? totalLoansCount
    : isServerPaginated
      ? Math.min(startLoanIndex + loans.length, totalLoansCount)
      : Math.min(startLoanIndex + Number(pageSize), totalLoansCount);

  const pagedLoans = React.useMemo(() => {
    if (pageSize === 'ALL' || isServerPaginated) return loans;
    return loans.slice(startLoanIndex, endLoanIndex);
  }, [loans, startLoanIndex, endLoanIndex, pageSize, isServerPaginated]);

  const visibleLoanCount = useProgressiveRender(pagedLoans.length, 15, 25, Boolean(debouncedSearch.trim()));
  const renderedLoans = React.useMemo(
    () => pagedLoans.slice(0, visibleLoanCount),
    [pagedLoans, visibleLoanCount]
  );

  const loanReturnFilters = React.useMemo(() => ({
    statusFilter,
    showClosed,
    showSavingsPending,
    search,
    dateFilter,
    selectedDayFilter,
    staffFilter,
    sortBy,
    hasExplicitSort,
    pageSize,
    selectionMode,
    currentPage: safeCurrentPage
  }), [statusFilter, showClosed, showSavingsPending, search, dateFilter, selectedDayFilter, staffFilter, sortBy, hasExplicitSort, pageSize, selectionMode, safeCurrentPage]);

  const customerNavContext: LoanNavContext = React.useMemo(() => ({
    items: toLoanNavItems(pagedLoans),
    page: isServerPaginated ? safeCurrentPage : 1,
    totalPages: totalLoanPages,
    total: totalLoansCount,
    queryParams: isServerPaginated ? loansQueryParams : null,
    returnFilters: loanReturnFilters
  }), [pagedLoans, isServerPaginated, safeCurrentPage, totalLoanPages, totalLoansCount, loansQueryParams, loanReturnFilters]);

  const savingsNavContext: LoanNavContext = React.useMemo(() => {
    const items = toLoanNavItems(filteredSavingsPendingLoans);
    return { items, page: 1, totalPages: 1, total: items.length, queryParams: null, returnFilters: loanReturnFilters };
  }, [filteredSavingsPendingLoans, loanReturnFilters]);

  const allVisibleNavContext: LoanNavContext = React.useMemo(() => {
    const items = toLoanNavItems(visibleLoans);
    return { items, page: 1, totalPages: 1, total: items.length, queryParams: null, returnFilters: loanReturnFilters };
  }, [visibleLoans, loanReturnFilters]);


  // Grouped loans representation for Group-Wise Selection & Bulk Transfer
  const groupedLoans = React.useMemo(() => {
    const map = new Map<string, {
      groupId: string;
      groupCode: number | string;
      groupName: string;
      collectionDay: string;
      monthlyBadge: string | null;
      area: string;
      staffName: string;
      loans: any[];
      totalPrincipal: number;
      totalOutstanding: number;
    }>();

    for (const l of loans) {
      const gId = l.groupId?._id ? String(l.groupId._id) : (l.groupId ? String(l.groupId) : 'unassigned-group');
      const gCode = l.groupId?.groupCode ?? l.groupNo ?? '-';
      const gName = l.groupId?.name || l.groupName || 'Unassigned Group';
      const gDay = (l.groupId?.collectionDay || l.collectionDay || '-').toUpperCase();
      const gMonthlyBadge = getLoanMonthlyScheduleLabel(l);
      const gArea = l.groupId?.area || l.area || '-';
      const gStaff = l.assignedStaffId?.name || l.assignedStaffName || 'Branch Manager';

      if (!map.has(gId)) {
        map.set(gId, {
          groupId: gId,
          groupCode: gCode,
          groupName: gName,
          collectionDay: gDay,
          monthlyBadge: gMonthlyBadge,
          area: gArea,
          staffName: gStaff,
          loans: [],
          totalPrincipal: 0,
          totalOutstanding: 0
        });
      }

      const item = map.get(gId)!;
      item.loans.push(l);
      item.totalPrincipal += (l.principal || 0);
      item.totalOutstanding += (l.outstandingTotal || 0);
    }

    return Array.from(map.values());
  }, [loans]);

  const [grpSortKey, setGrpSortKey] = useState<string>('groupCode');
  const [grpSortDir, setGrpSortDir] = useState<'asc' | 'desc'>('asc');

  const handleToggleGrpSort = (key: string) => {
    if (grpSortKey === key) {
      setGrpSortDir(prev => prev === 'asc' ? 'desc' : 'asc');
    } else {
      setGrpSortKey(key);
      setGrpSortDir('asc');
    }
  };

  const sortedGroupedLoans = React.useMemo(() => {
    const list = [...groupedLoans];
    list.sort((a: any, b: any) => {
      let comp = 0;
      if (grpSortKey === 'groupCode') {
        const numA = parseInt(String(a.groupCode).replace(/\D/g, '')) || 0;
        const numB = parseInt(String(b.groupCode).replace(/\D/g, '')) || 0;
        if (numA !== numB) comp = numA - numB;
        else comp = String(a.groupName).localeCompare(String(b.groupName), undefined, { numeric: true });
      } else if (grpSortKey === 'collectionDay') {
        comp = String(a.collectionDay).localeCompare(String(b.collectionDay));
      } else if (grpSortKey === 'area') {
        comp = String(a.area).localeCompare(String(b.area));
      } else if (grpSortKey === 'staffName') {
        comp = String(a.staffName).localeCompare(String(b.staffName));
      } else if (grpSortKey === 'activeLoans') {
        comp = a.loans.length - b.loans.length;
      } else if (grpSortKey === 'totalPrincipal') {
        comp = a.totalPrincipal - b.totalPrincipal;
      } else if (grpSortKey === 'totalOutstanding') {
        comp = a.totalOutstanding - b.totalOutstanding;
      }
      return grpSortDir === 'asc' ? comp : -comp;
    });
    return list;
  }, [groupedLoans, grpSortKey, grpSortDir]);

  const isGroupFullySelected = (grp: any) => grp.loans.length > 0 && grp.loans.every((l: any) => selectedLoanIds.includes(l._id));
  const isGroupPartiallySelected = (grp: any) => grp.loans.some((l: any) => selectedLoanIds.includes(l._id)) && !isGroupFullySelected(grp);

  const handleToggleGroupSelect = (grp: any) => {
    const grpLoanIds = grp.loans.map((l: any) => l._id);
    const allSelected = grpLoanIds.every((id: string) => selectedLoanIds.includes(id));
    if (allSelected) {
      setSelectedLoanIds(prev => prev.filter(id => !grpLoanIds.includes(id)));
    } else {
      setSelectedLoanIds(prev => Array.from(new Set([...prev, ...grpLoanIds])));
    }
  };

  const handleToggleAllGroups = () => {
    const allVisibleLoanIds = loans.map((l: any) => l._id);
    const allSelected = allVisibleLoanIds.length > 0 && allVisibleLoanIds.every(id => selectedLoanIds.includes(id));
    if (allSelected) {
      setSelectedLoanIds([]);
    } else {
      setSelectedLoanIds(allVisibleLoanIds);
    }
  };

  // Distinct groups selected count
  const selectedGroupCount = React.useMemo(() => {
    const grpIds = new Set<string>();
    for (const grp of groupedLoans) {
      if (grp.loans.some((l: any) => selectedLoanIds.includes(l._id))) {
        grpIds.add(grp.groupId);
      }
    }
    return grpIds.size;
  }, [groupedLoans, selectedLoanIds]);

  // Next sequential Customer ID (calculated from max in existing database)
  const nextCustomerId = React.useMemo(() => {
    let maxNum = 0;
    if (customers && customers.length > 0) {
      for (const c of customers) {
        if (c.customerId) {
          const matches = c.customerId.match(/\d+/g);
          if (matches && matches.length > 0) {
            const num = parseInt(matches[matches.length - 1], 10);
            if (!isNaN(num) && num > maxNum) {
              maxNum = num;
            }
          }
        }
      }
    }
    const nextVal = maxNum + 1;
    return `CUST-${String(nextVal).padStart(4, '0')}`;
  }, [customers]);

  // Next sequential Group No (skip synthetic 90000+ BL placeholder codes)
  const nextGroupNo = React.useMemo(() => {
    let maxCode = 0;
    if (groups && groups.length > 0) {
      for (const g of groups) {
        const code = typeof g.groupCode === 'number' ? g.groupCode : parseInt(String(g.groupCode).replace(/\D/g, ''), 10);
        if (!isNaN(code) && code > 0 && code < 90000 && code > maxCode) {
          maxCode = code;
        }
      }
    }
    return maxCode > 0 ? maxCode + 1 : 1;
  }, [groups]);

  // Filtered customers for search bar
  const filteredCustomers = React.useMemo(() => {
    if (!customerSearchTerm.trim()) return [];
    const term = customerSearchTerm.toLowerCase().trim();
    return customers.filter((c: any) =>
      (c.name && c.name.toLowerCase().includes(term)) ||
      matchesCustomerIdSearch(c.customerId, term) ||
      (c.phone && c.phone.includes(term)) ||
      (c.area && c.area.toLowerCase().includes(term))
    ).slice(0, 10);
  }, [customers, customerSearchTerm]);

  // Filtered groups for search bar
  const filteredGroups = React.useMemo(() => {
    if (!groupSearchTerm.trim()) return groups.slice(0, 10);
    const term = groupSearchTerm.toLowerCase().trim();
    return groups.filter((g: any) =>
      matchesGroupCodeSearch(g.groupCode, term) ||
      (g.name && g.name.toLowerCase().includes(term)) ||
      (g.area && g.area.toLowerCase().includes(term)) ||
      (g.collectionDay && g.collectionDay.toLowerCase().includes(term))
    ).slice(0, 10);
  }, [groups, groupSearchTerm]);

  // Derived auto-numbered defaults until user selects existing customer/group or edits manually
  const effectiveCustomCustomerId = managerLoanForm.customerId
    ? managerLoanForm.customCustomerId
    : (managerLoanForm.customCustomerId || nextCustomerId);
  const effectiveGroupNo = selectedGroupId
    ? managerLoanForm.groupNo
    : (managerLoanForm.groupNo || formatShortGroupCode(nextGroupNo));
  const effectiveGroupName = selectedGroupId
    ? managerLoanForm.groupName
    : (managerLoanForm.groupName || `GROUP - ${nextGroupNo}`);

  const autoFirstInstallmentDetails = React.useMemo(
    () => computeFirstInstallmentDateDetails(managerLoanForm),
    [
      managerLoanForm.loanDate,
      managerLoanForm.frequency,
      managerLoanForm.collectionDay,
      managerLoanForm.monthlyScheduleType,
      managerLoanForm.monthlyDayOfMonth,
      managerLoanForm.monthlyWeekOrdinal,
      managerLoanForm.monthlyWeekday
    ]
  );
  const autoFirstInstallmentDate = autoFirstInstallmentDetails.dateStr;
  void computeFirstInstallmentDateStr;
  const effectiveFirstInstallmentDate =
    isFirstDueDateManual && managerLoanForm.firstInstallmentDate
      ? managerLoanForm.firstInstallmentDate
      : autoFirstInstallmentDate;

  // Keep preset unselected by default until user picks a loan tier or Custom

  const handleCustomerSelect = (customerOrId: any) => {
    setDismissedUrlCustomer(true);
    setKycDuplicateWarning(null);
    const cust = typeof customerOrId === 'object' && customerOrId !== null
      ? customerOrId
      : customers.find((c: any) => c._id === customerOrId);

    if (cust) {
      setSelectedNoReloanWarning(
        cust.noReloan
          ? { reason: cust.noReloanReason || '', byName: cust.noReloanByName || '' }
          : null
      );
      const localMatches = rawLoans.filter((l: any) => String(l.customerId?._id || l.customerId) === String(cust._id));
      const localMaxCycle = localMatches.reduce((m: number, l: any) => Math.max(m, Number(l.cycle || 0)), 0);
      const localSuggested = localMatches.length > 0 ? Math.max(localMatches.length + 1, localMaxCycle + 1) : 1;
      setCustomerPriorLoansCount(localMatches.length);
      setManagerLoanForm(prev => ({
        ...prev,
        customerId: cust._id,
        customCustomerId: formatShortCustomerId(cust.customerId),
        cycle: localSuggested,
        customerName: cust.name,
        customerPhone: cust.phone || '',
        guardianRelation: cust.guardianRelation || '',
        spouseName: cust.spouseName || '',
        area: cust.area || prev.area,
        location: formatLocationText(cust.location),
        nomineeName: cust.nomineeName || '',
        nomineeRelationship: cust.nomineeRelationship || 'Spouse',
        nomineePhone: cust.nomineePhone || '',
        smartCardNumber: cust.smartCardNumber || '',
        aadharNumber: cust.aadharNumber || '',
        voterIdNumber: cust.voterIdNumber || '',
        panNumber: cust.panNumber || ''
      }));
      setCustomerSearchTerm('');
      setIsCustomerSearchOpen(false);

      api.getLoans({ branchId: selectedBranchId, customerId: cust._id, limit: 100 })
        .then((res: any) => {
          const allCustLoans = res?.loans || [];
          const maxCycle = allCustLoans.reduce((m: number, l: any) => Math.max(m, Number(l.cycle || 0)), 0);
          const nextCycle = allCustLoans.length > 0 ? Math.max(allCustLoans.length + 1, maxCycle + 1) : 1;
          setCustomerPriorLoansCount(allCustLoans.length);
          setManagerLoanForm(prev => (
            prev.customerId === cust._id ? { ...prev, cycle: nextCycle } : prev
          ));
        })
        .catch(() => {});
    }
  };

  const handleOpenNewLoanModal = () => {
    setDismissedUrlCustomer(true);
    setSlabs([]);
    setSelectedGroupId('');
    setGroupSearchTerm('');
    setIsGroupSearchOpen(false);
    setCustomerPriorLoansCount(null);
    setKycDuplicateWarning(null);
    setSelectedNoReloanWarning(null);
    setIsFirstDueDateManual(false);
    setManualSundayAdjustedNotice(null);
    const todayIst = getIstDateString();
    const todayDateObj = new Date(`${todayIst}T12:00:00Z`);
    setManagerLoanForm(prev => ({
      ...prev,
      customerId: '',
      customCustomerId: '',
      customerName: '',
      customerPhone: '',
      guardianRelation: 'W/O',
      spouseName: '',
      area: '',
      location: '',
      nomineeName: '',
      nomineeRelationship: 'Spouse',
      nomineePhone: '',
      smartCardNumber: '',
      aadharNumber: '',
      voterIdNumber: '',
      panNumber: '',
      groupNo: '',
      groupName: '',
      collectionDay: 'MONDAY',
      loanNumber: '',
      cycle: 1,
      selectedPresetCode: '',
      loanCategory: 'REGULAR',
      frequency: 'WEEKLY',
      monthlyScheduleType: 'DATE_OF_MONTH',
      monthlyDayOfMonth: 5,
      monthlyWeekOrdinal: 2,
      monthlyWeekday: 'FRIDAY',
      year: todayDateObj.getUTCFullYear(),
      month: todayDateObj.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', month: 'long' }),
      loanDate: todayIst,
      firstInstallmentDate: '',
      loanAmount: 0,
      interest: 0,
      documentCharge: 0,
      savingsAmount: 0,
      noOfWeeks: 0,
      weeksAmountSplit: [],
      enquiryId: ''
    }));
    setCustomerSearchTerm('');
    setIsCustomerSearchOpen(false);
    setIsApplyModalOpen(true);
  };

  const handleSelectPreset = (presetCode: string) => {
    if (presetCode === 'CUSTOM') {
      setManagerLoanForm(prev => ({
        ...prev,
        selectedPresetCode: 'CUSTOM',
        loanCategory: 'REGULAR'
      }));
      return;
    }
    const p = presets.find(item => item.code === presetCode);
    if (!p) return;
    const pSlabs = p.slabs && p.slabs.length > 0 ? p.slabs.map(s => ({ ...s })) : [];
    setSlabs(pSlabs);
    const pSchedule = expandSlabsToSchedule(pSlabs);
    setManagerLoanForm(prev => ({
      ...prev,
      selectedPresetCode: presetCode,
      loanCategory: p.category || 'REGULAR',
      frequency: p.frequency,
      collectionDay: p.frequency === 'MONTHLY' ? 'MONTHLY' : (prev.collectionDay === 'MONTHLY' ? 'MONDAY' : prev.collectionDay),
      loanAmount: p.principal,
      interest: p.interestAmount,
      documentCharge: p.docCharges,
      savingsAmount: p.savingsAmount,
      noOfWeeks: p.tenureWeeks,
      weeksAmountSplit: pSchedule
    }));
  };

  const handleFrequencyChange = (newFreq: 'WEEKLY' | 'MONTHLY') => {
    const currentPresetFreq = presets.find((p) => p.code === managerLoanForm.selectedPresetCode)?.frequency;
    const shouldResetPreset =
      Boolean(managerLoanForm.selectedPresetCode && managerLoanForm.selectedPresetCode !== 'CUSTOM' && currentPresetFreq !== newFreq) ||
      (managerLoanForm.frequency !== newFreq && managerLoanForm.selectedPresetCode !== 'CUSTOM');
    if (shouldResetPreset) {
      setSlabs([]);
    }
    setManagerLoanForm(prev => ({
      ...prev,
      frequency: newFreq,
      collectionDay: newFreq === 'MONTHLY' ? 'MONTHLY' : (prev.collectionDay === 'MONTHLY' ? 'MONDAY' : prev.collectionDay),
      ...(shouldResetPreset ? {
        selectedPresetCode: '',
        loanAmount: 0,
        interest: 0,
        documentCharge: 0,
        savingsAmount: 0,
        noOfWeeks: 0,
        weeksAmountSplit: []
      } : {})
    }));
  };

  const checkDuplicateKYC = (field: string, val: string) => {
    if (!val || val.trim().length < 3) {
      setKycDuplicateWarning(null);
      return;
    }
    const cleanVal = val.trim();
    api.checkCustomerDuplicate({ [field]: cleanVal })
      .then((res: any) => {
        if (res?.exists && res?.customer) {
          setKycDuplicateWarning({
            field: res.matchedField,
            value: res.matchedValue || cleanVal,
            customer: res.customer
          });
        } else {
          setKycDuplicateWarning(prev => (prev?.value === cleanVal ? null : prev));
        }
      })
      .catch(() => {});
  };

  const handleSlabChange = (index: number, field: keyof AmortizationSlab, value: number) => {
    setSlabs(prevSlabs => {
      const newSlabs = prevSlabs.map((s, i) => {
        if (i !== index) return s;
        const updated = { ...s, [field]: value };
        if (field === 'principal' || field === 'interest' || field === 'savings') {
          updated.total = (field === 'principal' ? value : updated.principal) +
                          (field === 'interest' ? value : updated.interest) +
                          (field === 'savings' ? value : updated.savings);
        }
        return updated;
      });

      const expanded = expandSlabsToSchedule(newSlabs);
      const totalPrincipal = newSlabs.reduce((sum, s) => sum + (s.principal * Math.max(1, s.toWeek - s.fromWeek + 1)), 0);
      const totalInterest = newSlabs.reduce((sum, s) => sum + (s.interest * Math.max(1, s.toWeek - s.fromWeek + 1)), 0);
      const totalSavings = newSlabs.reduce((sum, s) => sum + (s.savings * Math.max(1, s.toWeek - s.fromWeek + 1)), 0);
      const totalWeeks = newSlabs.reduce((sum, s) => sum + Math.max(1, s.toWeek - s.fromWeek + 1), 0);

      setManagerLoanForm(prev => ({
        ...prev,
        selectedPresetCode: 'CUSTOM',
        noOfWeeks: totalWeeks,
        loanAmount: totalPrincipal,
        interest: totalInterest,
        savingsAmount: totalSavings,
        weeksAmountSplit: expanded
      }));

      return newSlabs;
    });
  };

  const handleAddSlab = () => {
    setSlabs(prevSlabs => {
      const lastSlab = prevSlabs[prevSlabs.length - 1];
      const fromWeek = lastSlab ? lastSlab.toWeek + 1 : 1;
      const toWeek = fromWeek + 9;
      const newSlab: AmortizationSlab = {
        fromWeek,
        toWeek,
        principal: 600,
        interest: 50,
        savings: 50,
        total: 700
      };
      const updated = [...prevSlabs, newSlab];
      const expanded = expandSlabsToSchedule(updated);
      const totalPrincipal = updated.reduce((sum, s) => sum + (s.principal * Math.max(1, s.toWeek - s.fromWeek + 1)), 0);
      const totalInterest = updated.reduce((sum, s) => sum + (s.interest * Math.max(1, s.toWeek - s.fromWeek + 1)), 0);
      const totalSavings = updated.reduce((sum, s) => sum + (s.savings * Math.max(1, s.toWeek - s.fromWeek + 1)), 0);
      const totalWeeks = updated.reduce((sum, s) => sum + Math.max(1, s.toWeek - s.fromWeek + 1), 0);

      setManagerLoanForm(prev => ({
        ...prev,
        selectedPresetCode: 'CUSTOM',
        noOfWeeks: totalWeeks,
        loanAmount: totalPrincipal,
        interest: totalInterest,
        savingsAmount: totalSavings,
        weeksAmountSplit: expanded
      }));
      return updated;
    });
  };

  const handleRemoveSlab = (index: number) => {
    setSlabs(prevSlabs => {
      if (prevSlabs.length <= 1) return prevSlabs;
      const updated = prevSlabs.filter((_, i) => i !== index);
      const expanded = expandSlabsToSchedule(updated);
      const totalPrincipal = updated.reduce((sum, s) => sum + (s.principal * Math.max(1, s.toWeek - s.fromWeek + 1)), 0);
      const totalInterest = updated.reduce((sum, s) => sum + (s.interest * Math.max(1, s.toWeek - s.fromWeek + 1)), 0);
      const totalSavings = updated.reduce((sum, s) => sum + (s.savings * Math.max(1, s.toWeek - s.fromWeek + 1)), 0);
      const totalWeeks = updated.reduce((sum, s) => sum + Math.max(1, s.toWeek - s.fromWeek + 1), 0);

      setManagerLoanForm(prev => ({
        ...prev,
        selectedPresetCode: 'CUSTOM',
        noOfWeeks: totalWeeks,
        loanAmount: totalPrincipal,
        interest: totalInterest,
        savingsAmount: totalSavings,
        weeksAmountSplit: expanded
      }));
      return updated;
    });
  };

  const handleClearSelectedCustomer = () => {
    setDismissedUrlCustomer(true);
    setCustomerPriorLoansCount(null);
    setSelectedNoReloanWarning(null);
    setManagerLoanForm(prev => ({
      ...prev,
      customerId: '',
      customCustomerId: '',
      cycle: 1,
      customerName: '',
      customerPhone: '',
      guardianRelation: 'W/O',
      spouseName: '',
      nomineeName: '',
      nomineePhone: '',
      smartCardNumber: '',
      aadharNumber: '',
      voterIdNumber: '',
      panNumber: ''
    }));
    setCustomerSearchTerm('');
    setIsCustomerSearchOpen(false);
  };

  const handleGroupSelect = (grpId: string) => {
    const grp = groups.find((g: any) => g._id === grpId);
    if (grp) {
      setSelectedGroupId(grp._id);
      const grpDay = grp.collectionDay || managerLoanForm.collectionDay;
      const isGrpMonthly = grpDay === 'MONTHLY';
      const nextFreq = isGrpMonthly ? 'MONTHLY' : 'WEEKLY';
      const currentPresetFreq = presets.find((p) => p.code === managerLoanForm.selectedPresetCode)?.frequency;
      const shouldResetPreset = Boolean(managerLoanForm.selectedPresetCode && currentPresetFreq && currentPresetFreq !== nextFreq);
      if (shouldResetPreset) {
        setSlabs([]);
      }
      setManagerLoanForm(prev => ({
        ...prev,
        groupNo: formatShortGroupCode(grp.groupCode) || formatShortGroupCode(grp.name.replace(/[^0-9]/g, '')),
        groupName: grp.name,
        collectionDay: grpDay,
        frequency: nextFreq,
        monthlyScheduleType: grp.monthlyScheduleType || prev.monthlyScheduleType,
        monthlyDayOfMonth: grp.monthlyDayOfMonth || prev.monthlyDayOfMonth,
        monthlyWeekOrdinal: grp.monthlyWeekOrdinal || prev.monthlyWeekOrdinal,
        monthlyWeekday: grp.monthlyWeekday || prev.monthlyWeekday,
        area: grp.area || prev.area,
        ...(shouldResetPreset ? {
          selectedPresetCode: '',
          loanAmount: 0,
          interest: 0,
          documentCharge: 0,
          savingsAmount: 0,
          noOfWeeks: 0,
          weeksAmountSplit: []
        } : {})
      }));
      setGroupSearchTerm('');
      setIsGroupSearchOpen(false);
    }
  };

  const handleClearSelectedGroup = () => {
    setSelectedGroupId('');
    setManagerLoanForm(prev => ({
      ...prev,
      groupNo: '',
      groupName: '',
      collectionDay: 'MONDAY',
      frequency: 'WEEKLY'
    }));
    setGroupSearchTerm('');
    setIsGroupSearchOpen(false);
  };

  // Manager Formal Loan Creation Mutation
  const createManagerLoanMutation = useMutation({
    mutationFn: (payload: any) => api.createManagerLoan(payload),
    onSuccess: (res: any) => {
      queryClient.invalidateQueries({ queryKey: ['loans'] });
      queryClient.invalidateQueries({ queryKey: ['customer'] });
      queryClient.invalidateQueries({ queryKey: ['customers'] });
      queryClient.invalidateQueries({ queryKey: ['customersList'] });
      queryClient.invalidateQueries({ queryKey: ['groups'] });
      queryClient.invalidateQueries({ queryKey: ['groupsList'] });
      queryClient.invalidateQueries({ queryKey: ['enquiries'] });
      queryClient.invalidateQueries({ queryKey: ['dashboardMetrics'] });
      setIsApplyModalOpen(false);
      uiAlert(res?.message || 'Loan created successfully and entered into the ledger!');
    },
    onError: (err: any) => {
      uiAlert(err.message || 'Failed to create loan');
    }
  });

  const syncSingleSlabFromForm = (loanAmount: number, interest: number, savingsAmount: number, noOfWeeks: number) => {
    setManagerLoanForm(prev => (prev.selectedPresetCode && prev.selectedPresetCode !== 'CUSTOM' ? { ...prev, selectedPresetCode: 'CUSTOM' } : prev));
    if (noOfWeeks <= 0) return;
    setSlabs(() => {
      if (noOfWeeks <= 1) {
        return [{
          fromWeek: 1,
          toWeek: 1,
          principal: loanAmount,
          interest,
          savings: savingsAmount,
          total: loanAmount + interest + savingsAmount
        }];
      }
      const pWk = Math.floor(loanAmount / noOfWeeks);
      const iWk = Math.floor(interest / noOfWeeks);
      const sWk = Math.floor(savingsAmount / noOfWeeks);
      const pLast = loanAmount - pWk * (noOfWeeks - 1);
      const iLast = interest - iWk * (noOfWeeks - 1);
      const sLast = savingsAmount - sWk * (noOfWeeks - 1);
      if (pLast === pWk && iLast === iWk && sLast === sWk) {
        return [{
          fromWeek: 1,
          toWeek: noOfWeeks,
          principal: pWk,
          interest: iWk,
          savings: sWk,
          total: pWk + iWk + sWk
        }];
      }
      return [
        {
          fromWeek: 1,
          toWeek: noOfWeeks - 1,
          principal: pWk,
          interest: iWk,
          savings: sWk,
          total: pWk + iWk + sWk
        },
        {
          fromWeek: noOfWeeks,
          toWeek: noOfWeeks,
          principal: pLast,
          interest: iLast,
          savings: sLast,
          total: pLast + iLast + sLast
        }
      ];
    });
  };

  const handleManagerLoanSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedBranchId || selectedBranchId === 'ALL' || isReadOnlyBranch) {
      uiAlert('Please select a specific active branch in the top header before creating a loan.');
      return;
    }
    const custErr = validateRequiredPhone10(managerLoanForm.customerPhone, 'Customer Phone No');
    const nomErr = validateRequiredPhone10(managerLoanForm.nomineePhone, 'Nominee Phone No');
    const missing: string[] = [];
    if (!String(managerLoanForm.customerName || '').trim()) missing.push('Customer Name');
    if (custErr) missing.push('Customer Phone No (exact 10 digits)');
    if (!String(managerLoanForm.area || '').trim()) missing.push('Area / Place');
    if (!String(managerLoanForm.nomineeName || '').trim()) missing.push('Nominee Name');
    if (nomErr) missing.push('Nominee Phone No (exact 10 digits)');
    if (!String(managerLoanForm.aadharNumber || '').trim()) missing.push('Aadhaar Number');
    if (!String(effectiveGroupNo || '').trim()) missing.push('Group No');
    if (!String(effectiveGroupName || '').trim()) missing.push('Group Name');
    if (!String(managerLoanForm.loanDate || '').trim()) missing.push('Loan Date');
    if (!String(effectiveFirstInstallmentDate || '').trim()) missing.push('First Installment Date');
    if (!(Number(managerLoanForm.loanAmount) > 0)) missing.push('Loan Amount');
    if (Number(managerLoanForm.documentCharge) < 0 || !Number.isFinite(Number(managerLoanForm.documentCharge || 0))) {
      uiAlert('Document Charges cannot be negative.');
      return;
    }
    if (!(Number(managerLoanForm.noOfWeeks) > 0)) missing.push('No of Weeks / Months');
    if (!(Number(managerLoanForm.cycle) >= 1)) missing.push('Loan Cycle (≥ 1)');
    if (slabs.length === 0) missing.push('Loan Tier / Amortization Schedule');

    if (missing.length > 0) {
      uiAlert(`Please fill all mandatory fields:\n• ${missing.join('\n• ')}`);
      return;
    }
    const aadharErr = validateAadhaar12(managerLoanForm.aadharNumber, { required: true });
    if (aadharErr) {
      uiAlert(aadharErr);
      return;
    }
    const linkedCust = managerLoanForm.customerId
      ? customers.find((c: any) => String(c._id) === String(managerLoanForm.customerId))
      : null;
    const scErr = validateSmartCard12(managerLoanForm.smartCardNumber, {
      untouchedLegacyValue: linkedCust?.smartCardNumber
    });
    if (scErr) {
      uiAlert(scErr);
      return;
    }
    const panErr = validatePan10(managerLoanForm.panNumber, {
      untouchedLegacyValue: linkedCust?.panNumber
    });
    if (panErr) {
      uiAlert(panErr);
      return;
    }
    if (effectiveFirstInstallmentDate < managerLoanForm.loanDate) {
      uiAlert('First Installment Date cannot be earlier than Loan Date.');
      return;
    }
    const invalidSlab = slabs.find((s) => s.fromWeek < 1 || s.toWeek < s.fromWeek || s.principal < 0 || s.interest < 0 || s.savings < 0);
    if (invalidSlab) {
      uiAlert('Invalid amortization slab range or negative installment amount.');
      return;
    }
    const expandedSchedule = expandSlabsToSchedule(slabs);
    if (expandedSchedule.length !== Number(managerLoanForm.noOfWeeks)) {
      uiAlert(`Amortization schedule covers ${expandedSchedule.length} period(s), which must match No of Weeks / Months (${managerLoanForm.noOfWeeks}).`);
      return;
    }
    const schedTotal = expandedSchedule.reduce((s, row) => s + Number(row.total || 0), 0);
    const formTotal =
      (Number(managerLoanForm.loanAmount) || 0) +
      (Number(managerLoanForm.interest) || 0) +
      (Number(managerLoanForm.savingsAmount) || 0);
    if (Math.abs(schedTotal - formTotal) > 1) {
      uiAlert(`Amortization schedule total (₹${schedTotal.toLocaleString('en-IN')}) must match Principal + Interest + Savings (₹${formTotal.toLocaleString('en-IN')}).`);
      return;
    }
    const trimmedCustomCustId = String(effectiveCustomCustomerId || '').trim();
    if (trimmedCustomCustId) {
      const cidCheck = validateShortOrCanonicalCustomerId(trimmedCustomCustId);
      if (!cidCheck.ok) {
        uiAlert(cidCheck.message);
        return;
      }
    }
    const parsedLoc = managerLoanForm.location.trim()
      ? parseLocationInput(managerLoanForm.location)
      : undefined;
    if (managerLoanForm.location.trim() && !parsedLoc) {
      uiAlert('Invalid Customer Location coordinates. Enter format "lat, lng" (e.g. 10.6589, 77.0087) or paste a Google Maps link.');
      return;
    }
    const grpCodeCheck = validateShortOrCanonicalGroupCode(effectiveGroupNo);
    if (!grpCodeCheck.ok) {
      uiAlert(grpCodeCheck.message);
      return;
    }
    const { location: _omitLoc, ...restForm } = managerLoanForm;
    createManagerLoanMutation.mutate({
      ...restForm,
      ...(parsedLoc ? { location: parsedLoc } : {}),
      firstInstallmentDate: effectiveFirstInstallmentDate,
      customCustomerId: effectiveCustomCustomerId,
      groupNo: String(grpCodeCheck.groupCode),
      groupName: effectiveGroupName,
      groupId: selectedGroupId || undefined,
      weeksAmountSplit: expandedSchedule,
      branchId: selectedBranchId
    });
  };

  const verifyLoanMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: any }) => api.verifyLoan(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['loans'] });
      setVerifyingLoan(null);
      setVerificationForm({ smartCardNumber: '', aadharNumber: '', voterIdNumber: '', panNumber: '', remarks: '' });
      setVerificationError('');
    },
    onError: (err: any) => {
      setVerificationError(err.message || 'Failed to submit verification');
    }
  });

  const bulkTransferMutation = useMutation({
    mutationFn: (payload: { loanIds: string[]; staffId: string; transferType: 'PERMANENT' | 'TEMPORARY'; remarks?: string }) =>
      api.transferLoanBulk(payload),
    onSuccess: (res: any) => {
      queryClient.invalidateQueries({ queryKey: ['loans'] });
      queryClient.invalidateQueries({ queryKey: ['dailySheet'] });
      queryClient.invalidateQueries({ queryKey: ['weeklySheet'] });
      queryClient.invalidateQueries({ queryKey: ['staffCollections'] });
      queryClient.invalidateQueries({ queryKey: ['groups'] });
      setIsTransferModalOpen(false);
      setSelectedLoanIds([]);
      setTransferTargetLoanIds([]);
      setTransferRemarks('');
      uiAlert(res?.message || 'Loans successfully transferred!');
    },
    onError: (err: any) => {
      uiAlert(err?.message || 'Failed to transfer loans');
    }
  });

  const approveLoanMutation = useMutation({
    mutationFn: ({ id, remarks }: { id: string; remarks: string }) => api.approveLoan(id, remarks),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['loans'] });
      setReviewLoan(null);
      setApprovalRemarks('');
    }
  });

  const rejectLoanMutation = useMutation({
    mutationFn: ({ id, remarks }: { id: string; remarks: string }) => api.rejectLoan(id, remarks),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['loans'] });
      setReviewLoan(null);
      setApprovalRemarks('');
    }
  });

  const updateLoanMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: any }) => api.updateLoan(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['loans'] });
      queryClient.invalidateQueries({ queryKey: ['loan'] });
      queryClient.invalidateQueries({ queryKey: ['customer'] });
      queryClient.invalidateQueries({ queryKey: ['customers'] });
      queryClient.invalidateQueries({ queryKey: ['groups'] });
      queryClient.invalidateQueries({ queryKey: ['collections'] });
      queryClient.invalidateQueries({ queryKey: ['dashboardMetrics'] });
      setEditingLoan(null);
      setEditLoanError('');
    },
    onError: (err: any) => {
      setEditLoanError(err.message || 'Failed to update loan');
    }
  });

  const handleOpenEditLoan = (l: any) => {
    setEditingLoan(l);
    setEditLoanForm({
      loanNumber: formatShortLoanNumber(l.loanNumber || ''),
      customerId: l.customerId?.customerId || (typeof l.customerId === 'string' ? l.customerId : ''),
      productType: l.productType || '',
      cycle: l.cycle || 1,
      principal: l.principal || 0,
      interestAmount: l.interestAmount || 0,
      docCharges: l.docCharges || 0,
      savingsAmount: l.savingsAmount || 0,
      totalPayable: l.totalPayable || 0,
      outstandingTotal: l.outstandingTotal !== undefined ? l.outstandingTotal : ((l.totalPayable || 0) - (l.totalPaid || 0)),
      totalPaid: l.totalPaid || 0,
      tenureWeeks: l.tenureWeeks || 0,
      status: l.status || 'ACTIVE',
      collectionDay: l.collectionDay || l.groupId?.collectionDay || 'MONDAY',
      assignedStaffName: l.assignedStaffName || l.assignedStaffId?.name || '',
      customerName: l.customerName || l.customerId?.name || '',
      customerPhone: l.customerPhone || l.customerId?.phone || '',
      guardianRelation: l.guardianRelation || l.customerId?.guardianRelation || '',
      spouseName: l.spouseName || l.customerId?.spouseName || '',
      nomineeName: l.nomineeName || l.customerId?.nomineeName || '',
      nomineePhone: l.nomineePhone || l.customerId?.nomineePhone || '',
      repaymentFrequency: l.repaymentFrequency || 'WEEKLY',
      notes: l.notes || ''
    });
    setEditLoanError('');
  };

  const handleEditLoanSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const lnCheck = validateShortOrCanonicalLoanNumber(editLoanForm.loanNumber);
    if (!lnCheck.ok) {
      setEditLoanError(lnCheck.message);
      return;
    }
    if (!String(editLoanForm.customerName || '').trim()) {
      setEditLoanError('Customer Full Name cannot be blank.');
      return;
    }
    if (!Number.isFinite(Number(editLoanForm.cycle)) || Number(editLoanForm.cycle) < 1) {
      setEditLoanError('Loan Cycle must be at least 1.');
      return;
    }
    const custPhErr = validateOptionalPhone10(
      editLoanForm.customerPhone,
      'Customer Primary Phone',
      editingLoan?.customerPhone || editingLoan?.customerId?.phone || ''
    );
    if (custPhErr) {
      setEditLoanError(custPhErr);
      return;
    }
    const nomPhErr = validateOptionalPhone10(
      editLoanForm.nomineePhone,
      'Nominee Phone',
      editingLoan?.nomineePhone || editingLoan?.customerId?.nomineePhone || ''
    );
    if (nomPhErr) {
      setEditLoanError(nomPhErr);
      return;
    }
    updateLoanMutation.mutate({
      id: editingLoan._id,
      data: editLoanForm
    });
  };

  const handleVerificationSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!verificationForm.smartCardNumber || !verificationForm.aadharNumber || !verificationForm.voterIdNumber || !verificationForm.panNumber) {
      setVerificationError('All 4 identification documents are strictly required: Smart Card No, Aadhaar No, Voter ID No, and PAN No.');
      return;
    }
    const scErr = validateSmartCard12(verificationForm.smartCardNumber, { required: true });
    if (scErr) {
      setVerificationError(scErr);
      return;
    }
    const aadharErr = validateAadhaar12(verificationForm.aadharNumber, { required: true });
    if (aadharErr) {
      setVerificationError(aadharErr);
      return;
    }
    const voterErr = validateVoterId(verificationForm.voterIdNumber, { required: true });
    if (voterErr) {
      setVerificationError(voterErr);
      return;
    }
    const panErr = validatePan10(verificationForm.panNumber, { required: true });
    if (panErr) {
      setVerificationError(panErr);
      return;
    }
    verifyLoanMutation.mutate({
      id: verifyingLoan._id,
      data: verificationForm
    });
  };

  const filterTabs = ['ALL', 'ACTIVE', 'LIVE_OD', 'CLOSED_OD', 'BAD_DEBT', 'CLOSED', 'SETTLED'];
  const isOverdueTab = statusFilter === 'LIVE_OD' || statusFilter === 'CLOSED_OD' || statusFilter === 'OVERDUE';
  const isPendingTab = statusFilter === 'LIVE_OD';
  const isPaidTab = statusFilter === 'SETTLED' || statusFilter === 'CLOSED';
  const hasExtraColumn = isOverdueTab || isPaidTab;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-2xl font-black text-stone-900 tracking-tight">
            {isStaff ? 'My Assigned Loans & Field Verifications' : 'Loan Portfolio & Applications'}
          </h2>
          <p className="text-xs text-stone-500 font-medium mt-0.5">
            {isStaff
              ? 'Create new loan applications, perform customer KYC field verification, and submit for manager sanction'
              : 'Review applications, assign verification staff, inspect customer KYC documentation, and authorize disbursements'}
          </p>
        </div>

        {/* Action Buttons: Savings Pending Return + Closed Loans Toggle + New Loan Application */}
        <div className="flex items-center gap-2 flex-nowrap overflow-x-auto shrink-0 pb-0.5 lg:pb-0">
          {!isStaff && (
            <button
              type="button"
              onClick={() => setShowSavingsPending(prev => !prev)}
              className={`px-3 py-2 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer shadow-xs border shrink-0 whitespace-nowrap ${
                showSavingsPending
                  ? 'bg-[#1f6337] text-white border-emerald-700'
                  : 'bg-white text-stone-700 border-[#cde0d3] hover:bg-[#edf5ef]'
              }`}
              title="View closed/settled loans where customer savings have not yet been returned"
            >
              <HandCoins className={`w-3.5 h-3.5 ${showSavingsPending ? 'text-amber-300' : 'text-emerald-700'}`} />
              <span>Savings Pending Return</span>
              <span className={`text-[10px] px-1.5 py-0.2 rounded-full font-black ${
                showSavingsPending
                  ? 'bg-amber-400 text-stone-950'
                  : savingsPendingBadgeCount > 0
                    ? 'bg-rose-100 text-rose-800 border border-rose-300'
                    : 'bg-[#dcebe0] text-stone-700'
              }`}>
                {savingsPendingBadgeCount}
              </span>
            </button>
          )}

          {!isStaff && (
            <button
              type="button"
              onClick={() => { setShowSavingsPending(false); setHasExplicitSort(false); setShowClosed(prev => !prev); }}
              className={`px-3 py-2 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer shadow-xs border shrink-0 whitespace-nowrap ${
                showClosed
                  ? 'bg-[#1f6337] text-white border-emerald-800/60'
                  : 'bg-white text-stone-700 border-[#cde0d3] hover:bg-[#edf5ef]'
              }`}
              title={showClosed ? "Hide closed loans (Closed shown at top)" : "Show closed loans (Closed currently hidden)"}
            >
              {showClosed ? <Eye className="w-3.5 h-3.5 text-amber-400" /> : <EyeOff className="w-3.5 h-3.5 text-stone-500" />}
              <span>{showClosed ? 'Closed Loans (Shown)' : 'Closed Loans (Hidden)'}</span>
              <span className={`text-[10px] px-1.5 py-0.2 rounded-full font-black ${
                showClosed ? 'bg-amber-400 text-stone-950 dark:!text-[#0c2215]' : 'bg-[#dcebe0] text-stone-700 dark:!text-emerald-100'
              }`}>
                {closedLoansBadgeCount}
              </span>
            </button>
          )}

          {/* New Loan Application Button - Requires DELETE permission (create comes under DELETE) */}
          {canCreate && (
            <button
              onClick={handleOpenNewLoanModal}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] hover:from-emerald-600 hover:to-[#1f6337] text-white rounded-xl text-xs font-bold shadow-md shadow-emerald-950/20 transition cursor-pointer shrink-0 whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              <span>New Loan Application</span>
            </button>
          )}
        </div>
      </div>

      {/* Filter Tabs & Search */}
      <div className="space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
            {filterTabs.map((st) => (
              <button
                key={st}
                onClick={() => setStatusFilter(st)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition whitespace-nowrap cursor-pointer ${
                  statusFilter === st
                    ? 'bg-[#1f6337] text-white border border-emerald-800/60 shadow-xs'
                    : 'bg-white border border-[#cde0d3] text-stone-600 hover:bg-[#edf5ef]'
                }`}
              >
                {st === 'PENDING_VERIFICATION' ? 'Pending KYC Verification' :
                 st === 'VERIFIED' ? 'KYC Verified' :
                 st === 'SETTLED' ? 'SETTLED / PAID' : formatLoanStatusLabel(st)}
              </button>
            ))}
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 shrink-0">
            {/* Page Size Selector (to left of search bar) */}
            <div className="flex items-center gap-1.5 shrink-0 self-end sm:self-center">
              <span className="text-[11px] text-stone-500 font-bold uppercase tracking-wider">Per Page:</span>
              {([50, 100, 200, 'ALL'] as (number | 'ALL')[]).map((size) => (
                <button
                  key={size}
                  type="button"
                  onClick={() => { setPageSize(size); setCurrentPage(1); }}
                  className={`px-2.5 py-1 text-xs font-bold rounded-lg transition cursor-pointer ${
                    pageSize === size
                      ? 'bg-[#1f6337] text-white shadow-xs'
                      : 'bg-white text-stone-700 border border-[#cde0d3] hover:bg-stone-100'
                  }`}
                >
                  {size === 'ALL' ? `All (${totalLoansCount})` : size}
                </button>
              ))}
            </div>

            <div className="relative min-w-[220px]">
              <Search className="w-4 h-4 text-stone-400 absolute left-3 top-2.5" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search account #, customer, group..."
                className="w-full pl-9 pr-3 py-2 bg-white border border-[#cde0d3] rounded-xl text-xs font-medium text-stone-800 focus:outline-none focus:border-emerald-600 shadow-xs"
              />
            </div>
          </div>
        </div>

        {/* Day-Wise Route Filters & Controls */}
        <div className="bg-[#edf5ef] dark:bg-[#112419] p-2.5 rounded-2xl border border-[#cde0d3] dark:border-emerald-900/40 space-y-2">
          {/* Line 1: All Route Day Buttons in Same Div */}
          <div className="flex items-center gap-1.5 flex-wrap">
            {['ALL', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'MONTHLY'].map((df) => (
              <button
                key={df}
                type="button"
                onClick={() => setSelectedDayFilter(df)}
                className={`px-2.5 py-1 rounded-xl text-xs font-bold transition cursor-pointer whitespace-nowrap ${
                  selectedDayFilter === df
                    ? 'bg-[#1f6337] text-white border border-emerald-800/60 shadow-xs'
                    : 'bg-white dark:bg-[#173122] border border-[#cde0d3] dark:border-emerald-900/40 text-stone-700 dark:text-stone-300 hover:bg-[#edf5ef]'
                }`}
              >
                {df === 'ALL' ? 'All Days' : df}
              </button>
            ))}
          </div>

          {/* Line 2: Customer-Wise / Group-Wise + Show Controls (Assigned Staff & Status) in Same Div */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-[#cde0d3]/60 dark:border-emerald-900/30">
            {isManagerOrAdmin && (
              <div className="flex items-center bg-[#dcebe0] dark:bg-[#173122] p-1 rounded-xl border border-[#cde0d3] dark:border-emerald-900/40 shadow-xs shrink-0">
                <button
                  type="button"
                  onClick={() => setSelectionMode('CUSTOMER')}
                  className={`flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-bold transition cursor-pointer ${
                    selectionMode === 'CUSTOMER'
                      ? 'bg-[#1f6337] text-white shadow-xs'
                      : 'text-stone-700 dark:text-stone-300 hover:text-stone-900'
                  }`}
                  title="Customer-wise loan view and selection"
                >
                  <User className="w-3.5 h-3.5" />
                  <span>Customer-Wise</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSelectionMode('GROUP')}
                  className={`flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-bold transition cursor-pointer ${
                    selectionMode === 'GROUP'
                      ? 'bg-[#1f6337] text-white shadow-xs'
                      : 'text-stone-700 dark:text-stone-300 hover:text-stone-900'
                  }`}
                  title="Group-wise view and selection for transfer"
                >
                  <Users className="w-3.5 h-3.5" />
                  <span>Group-Wise</span>
                </button>
              </div>
            )}

            <ShowFilterBar
              staffList={staffUsersData?.users || []}
              staffValue={staffFilter}
              onStaffChange={setStaffFilter}
              statusValue={statusFilter}
              onStatusChange={setStatusFilter}
              statusOptions={[
                { value: 'ALL', label: 'All Statuses' },
                { value: 'ACTIVE', label: 'ACTIVE' },
                { value: 'LIVE_OD', label: 'PENDING' },
                { value: 'CLOSED_OD', label: 'OVERDUE' },
                { value: 'BAD_DEBT', label: 'BAD DEBTS' },
                { value: 'CLOSED', label: 'CLOSED' },
                { value: 'SETTLED', label: 'SETTLED / PAID' },
                { value: 'SUBMITTED', label: 'SUBMITTED' },
                { value: 'PENDING_VERIFICATION', label: 'PENDING KYC' },
                { value: 'VERIFIED', label: 'KYC VERIFIED' },
                { value: 'APPROVED', label: 'APPROVED' },
                { value: 'REJECTED', label: 'REJECTED' }
              ]}
              className="shrink-0"
            />
          </div>
        </div>
      </div>

      {/* Date Filter Indicator */}
      {dateFilter && (
        <div className="flex items-center justify-between p-3 rounded-2xl bg-amber-50/80 dark:bg-[#173122] border border-amber-200 dark:border-emerald-800/60 text-xs">
          <div className="flex items-center gap-2">
            <Calendar className="w-4 h-4 text-amber-600" />
            <span className="font-bold text-[#164b29] dark:text-amber-200">
              Filtering Disbursements for Date: {dateFilter}
            </span>
            <span className="text-amber-700 dark:text-stone-300 font-medium">
              ({loans.length} loan{loans.length === 1 ? '' : 's'})
            </span>
          </div>
          <button
            onClick={() => {
              setDateFilter('');
              const newParams = new URLSearchParams(searchParams);
              newParams.delete('date');
              setSearchParams(newParams);
            }}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-[#112419] border border-stone-200 dark:border-stone-700 text-stone-700 dark:text-stone-300 hover:text-stone-950 font-semibold cursor-pointer transition text-[11px]"
          >
            <X className="w-3.5 h-3.5" />
            <span>Show All Loans</span>
          </button>
        </div>
      )}

      {/* Savings Not Returned View (#18) */}
      {showSavingsPending && (
        <div className="bg-[#ffffff] rounded-2xl border border-[#cde0d3] shadow-xs overflow-hidden">
          <div className="px-4 py-3 bg-[#edf5ef] border-b border-[#cde0d3] flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-black text-stone-900 flex items-center gap-2">
                <HandCoins className="w-4 h-4 text-[#1f6337]" />
                <span>Savings Not Returned — Closed &amp; Settled Loans ({filteredSavingsPendingLoans.length})</span>
              </h3>
              <p className="text-[11px] text-stone-600 mt-0.5">
                Total Savings Held: <strong className="text-rose-800">₹{filteredSavingsPendingLoans.reduce((s: number, l: any) => s + Number(l.savingsAmount || 0), 0).toLocaleString('en-IN')}</strong>
                {' '}• Click Return Savings once cash/bank refund is handed to customer.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowSavingsPending(false)}
              className="px-3 py-1.5 rounded-xl bg-white border border-[#cde0d3] text-xs font-bold text-stone-700 hover:bg-[#edf5ef] cursor-pointer"
            >
              Back to Loans List
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#f2f8f4] text-[#164b29] font-bold uppercase tracking-wider border-b border-[#cde0d3]">
                <tr>
                  <SortableTh label="Loan Account" sortKey="loanNumber" sortState={savingsSort} onSort={toggleSavingsSort} className="!px-3 !py-2.5" />
                  <SortableTh label={<>Customer &amp; Phone</>} sortKey="customerName" sortState={savingsSort} onSort={toggleSavingsSort} className="!px-3 !py-2.5" />
                  <SortableTh label="Group / Route" sortKey="groupName" sortState={savingsSort} onSort={toggleSavingsSort} className="!px-3 !py-2.5" />
                  <SortableTh label="Closed Date" sortKey="closedDate" sortState={savingsSort} onSort={toggleSavingsSort} defaultDir="desc" className="!px-3 !py-2.5" />
                  <SortableTh label="Principal / Paid" sortKey="principal" sortState={savingsSort} onSort={toggleSavingsSort} align="right" defaultDir="desc" className="!px-3 !py-2.5" />
                  <SortableTh label="Savings Held (₹)" sortKey="savingsAmount" sortState={savingsSort} onSort={toggleSavingsSort} align="right" defaultDir="desc" className="!px-3 !py-2.5" />
                  <SortableTh label="Assigned Staff" sortKey="staffName" sortState={savingsSort} onSort={toggleSavingsSort} className="!px-3 !py-2.5" />
                  <th className="px-3 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#dcebe0]">
                {filteredSavingsPendingLoans.length > 0 ? filteredSavingsPendingLoans.map((l: any) => (
                  <tr key={l._id} className="hover:bg-[#edf5ef] transition font-medium">
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <Link
                        to={`/loans/${l._id}`}
                        state={{ navContext: savingsNavContext }}
                        onClick={() => saveLoanNavContext(savingsNavContext)}
                        className="font-mono font-bold text-[#164b29] hover:underline block"
                      >
                        {formatShortLoanNumber(l.loanNumber)}
                      </Link>
                      <span className="px-1.5 py-0.5 rounded text-[9px] font-black bg-stone-100 text-stone-700 border border-stone-200 uppercase">
                        {l.status}
                      </span>
                    </td>
                    <td className="px-3 py-2.5">
                      <span className="font-bold text-stone-900 block">{l.customerId?.name || l.customerName}</span>
                      <span className="font-mono text-[11px] text-stone-600">{l.customerId?.phone || l.customerPhone || '-'}</span>
                    </td>
                    <td className="px-3 py-2.5">
                      <span className="font-semibold text-stone-900 block">{l.groupId?.name || l.groupName}</span>
                      <span className="text-[10px] font-bold uppercase text-amber-800">{l.groupId?.collectionDay || l.collectionDay}</span>
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap font-mono text-stone-700">
                      {l.closedDate ? new Date(l.closedDate).toLocaleDateString('en-IN') : '-'}
                    </td>
                    <td className="px-3 py-2.5 text-right whitespace-nowrap font-mono">
                      <span className="block text-stone-800 font-bold">₹{Number(l.principal || 0).toLocaleString('en-IN')}</span>
                      <span className="text-[10px] text-emerald-700">Paid: ₹{Number(l.totalPaid || 0).toLocaleString('en-IN')}</span>
                    </td>
                    <td className="px-3 py-2.5 text-right whitespace-nowrap">
                      <span className="font-mono font-black text-sm text-rose-800 bg-rose-50 px-2 py-0.5 rounded-lg border border-rose-200">
                        ₹{Number(l.savingsAmount || 0).toLocaleString('en-IN')}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-stone-700 font-semibold">
                      {l.assignedStaffName || l.groupId?.staffName || 'Staff'}
                    </td>
                    <td className="px-3 py-2.5 text-right whitespace-nowrap">
                      {canMutate ? (
                        <button
                          type="button"
                          onClick={() => {
                            setReturnSavingsLoan(l);
                            setReturnMethod('CASH');
                            setReturnCaId('');
                            setReturnDate(getIstDateString());
                            setReturnRemarks('');
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-xs cursor-pointer transition"
                        >
                          <HandCoins className="w-3.5 h-3.5" />
                          <span>Return Savings</span>
                        </button>
                      ) : (
                        <span className="text-[10px] text-stone-400 font-semibold">Pending Return</span>
                      )}
                    </td>
                  </tr>
                )) : (
                  <tr>
                    <td colSpan={8} className="text-center py-10 text-stone-400 font-medium">
                      No closed loans currently have unreturned customer savings.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Customer-Wise Loans Table */}
      <MemoFreeze
        frozen={Boolean(isApplyModalOpen || editingLoan || verifyingLoan || reviewLoan || isTransferModalOpen || viewingLoanCollectionsId || returnSavingsLoan)}
        version={loansDataUpdatedAt || 0}
      >
      {!showSavingsPending && selectionMode === 'CUSTOMER' && (
      <div className="bg-[#ffffff] rounded-2xl border border-[#cde0d3] shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#edf5ef] text-[#164b29] font-bold uppercase tracking-wider border-b border-[#cde0d3]">
              <tr>
                {canMutate && (
                  <th className="px-2 py-2.5 w-8 text-center border-b border-[#cde0d3] dark:border-[#244733]">
                    <input
                      type="checkbox"
                      checked={loans.length > 0 && selectedLoanIds.length === loans.length}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setSelectedLoanIds(loans.map((l: any) => l._id));
                        } else {
                          setSelectedLoanIds([]);
                        }
                      }}
                      className="w-4 h-4 rounded text-amber-600 focus:ring-emerald-500 cursor-pointer accent-amber-600"
                      title="Select All Visible Loans"
                    />
                  </th>
                )}
                
                <th className="px-2.5 py-2.5 cursor-pointer select-none border-b border-[#cde0d3] dark:border-[#244733] whitespace-nowrap" onClick={() => handleToggleSort('loanNumber_asc', 'loanNumber_desc')}>
                  <div className="flex items-center gap-1">
                    <span>Loan Account</span>
                    {sortBy === 'loanNumber_asc' ? (
                      <ArrowUp className="w-3 h-3 text-amber-700" />
                    ) : sortBy === 'loanNumber_desc' ? (
                      <ArrowDown className="w-3 h-3 text-amber-700" />
                    ) : (
                      <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                    )}
                  </div>
                </th>
                <th className="px-2.5 py-2.5 cursor-pointer select-none border-b border-[#cde0d3] dark:border-[#244733] whitespace-nowrap" onClick={() => handleToggleSort('name_asc', 'name_desc')}>
                  <div className="flex items-center gap-1">
                    <span>Customer</span>
                    {sortBy === 'name_asc' ? (
                      <ArrowUp className="w-3 h-3 text-amber-700" />
                    ) : sortBy === 'name_desc' ? (
                      <ArrowDown className="w-3 h-3 text-amber-700" />
                    ) : (
                      <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                    )}
                  </div>
                </th>
                <th className="px-2.5 py-2.5 cursor-pointer select-none border-b border-[#cde0d3] dark:border-[#244733] whitespace-nowrap" onClick={() => handleToggleSort('route_asc', 'route_desc')}>
                  <div className="flex items-center gap-1">
                    <span>Group / Route</span>
                    {sortBy === 'route_asc' ? (
                      <ArrowUp className="w-3 h-3 text-amber-700" />
                    ) : sortBy === 'route_desc' ? (
                      <ArrowDown className="w-3 h-3 text-amber-700" />
                    ) : (
                      <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                    )}
                  </div>
                </th>
                <th className="px-2 py-2.5 cursor-pointer select-none border-b border-[#cde0d3] dark:border-[#244733] whitespace-nowrap" onClick={() => handleToggleSort('amount_asc', 'amount_desc')}>
                  <div className="flex items-center gap-1">
                    <span>Principal</span>
                    {sortBy === 'amount_asc' ? (
                      <ArrowUp className="w-3 h-3 text-amber-700" />
                    ) : sortBy === 'amount_desc' ? (
                      <ArrowDown className="w-3 h-3 text-amber-700" />
                    ) : (
                      <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                    )}
                  </div>
                </th>
                <th className="px-2 py-2.5 cursor-pointer select-none border-b border-[#cde0d3] dark:border-[#244733] whitespace-nowrap" onClick={() => handleToggleSort('total_asc', 'total_desc')}>
                  <div className="flex items-center gap-1">
                    <span>Contractual</span>
                    {sortBy === 'total_asc' ? (
                      <ArrowUp className="w-3 h-3 text-amber-700" />
                    ) : sortBy === 'total_desc' ? (
                      <ArrowDown className="w-3 h-3 text-amber-700" />
                    ) : (
                      <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                    )}
                  </div>
                </th>
                {isOverdueTab && (
                  <th
                    className="px-2.5 py-2.5 cursor-pointer select-none text-rose-950 font-black border-b border-[#cde0d3] dark:border-[#244733] whitespace-nowrap"
                    onClick={() => handleToggleSort('overdue_desc', 'overdue_asc')}
                  >
                    <div className="flex items-center gap-1">
                      <span>{isPendingTab ? 'Pending' : 'Overdue'}</span>
                      {sortBy === 'overdue_asc' ? (
                        <ArrowUp className="w-3 h-3 text-rose-700" />
                      ) : sortBy === 'overdue_desc' ? (
                        <ArrowDown className="w-3 h-3 text-rose-700" />
                      ) : (
                        <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                      )}
                    </div>
                  </th>
                )}
                {isPaidTab && (
                  <th
                    className="px-2.5 py-2.5 cursor-pointer select-none text-emerald-950 font-black border-b border-[#cde0d3] dark:border-[#244733] whitespace-nowrap"
                    onClick={() => handleToggleSort('closedDate_desc', 'closedDate_asc')}
                  >
                    <div className="flex items-center gap-1">
                      <span>Closed Date</span>
                      {sortBy === 'closedDate_asc' ? (
                        <ArrowUp className="w-3 h-3 text-emerald-700" />
                      ) : sortBy === 'closedDate_desc' ? (
                        <ArrowDown className="w-3 h-3 text-emerald-700" />
                      ) : (
                        <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                      )}
                    </div>
                  </th>
                )}
                <th className="px-2.5 py-2.5 cursor-pointer select-none border-b border-[#cde0d3] dark:border-[#244733] whitespace-nowrap" onClick={() => handleToggleSort('staff_asc', 'staff_desc')}>
                  <div className="flex items-center gap-1">
                    <span>Assigned Staff</span>
                    {sortBy === 'staff_asc' ? (
                      <ArrowUp className="w-3 h-3 text-amber-700" />
                    ) : sortBy === 'staff_desc' ? (
                      <ArrowDown className="w-3 h-3 text-amber-700" />
                    ) : (
                      <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                    )}
                  </div>
                </th>
                <th className="px-2.5 py-2.5 cursor-pointer select-none border-b border-[#cde0d3] dark:border-[#244733] whitespace-nowrap" onClick={() => handleToggleSort('status_asc', 'status_desc')}>
                  <div className="flex items-center gap-1">
                    <span>Status</span>
                    {sortBy === 'status_asc' ? (
                      <ArrowUp className="w-3 h-3 text-amber-700" />
                    ) : sortBy === 'status_desc' ? (
                      <ArrowDown className="w-3 h-3 text-amber-700" />
                    ) : (
                      <ArrowUpDown className="w-3 h-3 opacity-30 hover:opacity-100" />
                    )}
                  </div>
                </th>
                <th className="px-2.5 py-2.5 text-right border-b border-[#cde0d3] dark:border-[#244733] whitespace-nowrap">Actions</th>
              </tr>
            </thead>
            <tbody>
              {isLoading ? (
                <GlassLoanTableSkeleton
                  columnsCount={(canMutate ? 9 : 8) + (hasExtraColumn ? 1 : 0)}
                  hasLeadingCheckbox={canMutate}
                />
              ) : renderedLoans.length > 0 ? (
                renderedLoans.map((l: any) => {
                  return (
                    <tr key={l._id} className="hover:bg-[#f2f8f4] transition">
                      {/* Row Checkbox (Manager & Admin) */}
                      {canMutate && (
                        <td className="px-2 py-2.5 text-center">
                          <input
                            type="checkbox"
                            checked={selectedLoanIds.includes(l._id)}
                            onChange={(e) => {
                              if (e.target.checked) {
                                setSelectedLoanIds(prev => [...prev, l._id]);
                              } else {
                                setSelectedLoanIds(prev => prev.filter(id => id !== l._id));
                              }
                            }}
                            className="w-4 h-4 rounded text-amber-600 focus:ring-emerald-500 cursor-pointer accent-amber-600"
                          />
                        </td>
                      )}

                      {/* Loan Account */}
                      <td className="px-2.5 py-2.5 whitespace-nowrap">
                        <span
                          title={l.loanNumber}
                          className="font-mono font-bold text-stone-800 dark:text-stone-200 block text-xs"
                        >
                          {formatShortLoanNumber(l.loanNumber)}
                        </span>
                        <span className="text-[10px] text-stone-500 font-semibold uppercase">{formatProductTierName(l.productType, l.principal, l.tenureWeeks, presets, l.interestAmount)}</span>
                      </td>

                      {/* Customer */}
                      <td className="px-2.5 py-2.5">
                        <div className="font-bold text-stone-900 dark:text-stone-100 text-xs leading-tight whitespace-nowrap">
                          {l.customerId?.name || l.customerName}
                        </div>
                        <div className="flex items-center gap-1 mt-0.5 leading-tight whitespace-nowrap">
                          {l.customerId?.customerId && (
                            <span className="inline-flex items-center px-1.5 py-0.2 rounded text-[9px] font-mono font-bold bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-300 border border-amber-300 dark:border-amber-800" title={l.customerId.customerId}>
                              {formatShortCustomerId(l.customerId.customerId)}
                            </span>
                          )}
                          {l.cycle && (
                            <span className="inline-flex items-center px-1 py-0.2 rounded text-[9px] font-bold bg-stone-100 dark:bg-stone-800 text-stone-700 dark:text-stone-300 border border-stone-200 dark:border-stone-700">
                              C{l.cycle}
                            </span>
                          )}
                        </div>
                        {l.customerId?.phone && l.customerId.phone !== '-' && (
                          <div className="mt-0.5 leading-tight whitespace-nowrap">
                            <a
                              href={`tel:${l.customerId.phone.replace(/[^0-9+]/g, '')}`}
                              className="inline-flex items-center gap-1 text-[10px] font-mono text-emerald-800 dark:text-emerald-400 hover:text-emerald-950 font-bold hover:underline cursor-pointer"
                              title={`Click to call ${l.customerId.name} (${l.customerId.phone})`}
                            >
                              <Phone className="w-2.5 h-2.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                              <span>{l.customerId.phone}</span>
                            </a>
                          </div>
                        )}
                      </td>

                      {/* Group / Route */}
                      <td className="px-2.5 py-2.5 min-w-[140px]">
                        <div className="text-xs font-bold text-[#164b29] dark:text-amber-200 leading-snug whitespace-normal break-words" title={l.groupId?.name || l.groupName || 'Unassigned Group'}>
                          {l.groupId?.name || l.groupName || 'Unassigned Group'}
                        </div>
                        <div className="mt-0.5 flex items-center gap-1 flex-wrap">
                          <span className="inline-flex items-center px-1.5 py-0.2 rounded text-[9px] font-extrabold uppercase bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-300 border border-amber-300 dark:border-amber-800">
                            {l.groupId?.collectionDay || l.collectionDay || 'NO ROUTE'}
                          </span>
                          {getLoanMonthlyScheduleLabel(l) && (
                            <span className="inline-flex items-center px-1.5 py-0.2 rounded text-[9px] font-extrabold uppercase bg-indigo-100 dark:bg-indigo-950/60 text-indigo-800 dark:text-indigo-300 border border-indigo-300 dark:border-indigo-700">
                              {getLoanMonthlyScheduleLabel(l)}
                            </span>
                          )}
                        </div>
                      </td>

                      {/* Principal */}
                      <td className="px-2 py-2.5 whitespace-nowrap">
                        <span className="font-bold text-stone-900 text-xs">₹{l.principal?.toLocaleString('en-IN')}</span>
                        <span className="text-[10px] text-stone-500 block">{l.tenureWeeks}{isMonthlyLoan(l) ? 'M' : 'W'}</span>
                      </td>

                      {/* Total Contractual */}
                      <td className="px-2 py-2.5 whitespace-nowrap">
                        <span className="font-bold text-amber-900 text-xs">₹{l.totalPayable?.toLocaleString('en-IN')}</span>
                        <span className="text-[10px] text-emerald-700 block font-semibold">
                          Paid: ₹{(l.totalPaid || 0).toLocaleString('en-IN')}
                        </span>
                      </td>

                      {/* Overdue Amount Column */}
                      {isOverdueTab && (
                        <td className="px-2.5 py-2.5 whitespace-nowrap">
                          <span className="font-bold text-rose-700 text-xs">
                            ₹{(l.overdueAmount ?? l.outstandingTotal ?? Math.max(0, (l.totalPayable || 0) - (l.totalPaid || 0))).toLocaleString('en-IN')}
                          </span>
                          <span className="text-[10px] text-stone-500 block">
                            {l.overdueWeeks ? `${l.overdueWeeks}${isMonthlyLoan(l) ? 'm' : 'w'} ${isPendingTab ? 'pending' : 'overdue'}` : 'Pending Due'}
                          </span>
                        </td>
                      )}

                      {/* Closed Date Column */}
                      {isPaidTab && (
                        <td className="px-2.5 py-2.5 whitespace-nowrap">
                          {(() => {
                            const closedDt = l.lastPaymentDate || l.closedDate;
                            return (
                              <>
                                <span className="font-bold text-emerald-800 dark:text-emerald-300 text-xs font-mono">
                                  {closedDt
                                    ? new Date(closedDt).toLocaleDateString('en-IN', {
                                        day: '2-digit',
                                        month: '2-digit',
                                        year: 'numeric',
                                        timeZone: 'Asia/Kolkata'
                                      })
                                    : '—'}
                                </span>
                                <span className="text-[10px] text-emerald-600 dark:text-emerald-400 block">
                                  {l.status === 'SETTLED' ? 'Settled' : 'Closed'}
                                </span>
                              </>
                            );
                          })()}
                        </td>
                      )}

                      {/* Assigned Staff */}
                      <td className="px-2.5 py-2.5">
                        {l.assignedStaffId?.name || l.assignedStaffName ? (
                          <div className="space-y-0.5">
                            <div className="flex items-center gap-1">
                              <UserCheck className="w-3 h-3 text-amber-700 shrink-0" />
                              <span className="font-bold text-stone-800 text-xs whitespace-normal break-words" title={l.assignedStaffId?.name || l.assignedStaffName}>
                                {l.assignedStaffId?.name || l.assignedStaffName}
                              </span>
                            </div>
                            {l.isTemporaryTransfer && (
                              <span className="inline-block px-1.5 py-0.2 rounded text-[8px] font-extrabold bg-amber-100 text-amber-900 border border-amber-300 uppercase">
                                1-Time
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="text-[10px] text-stone-400 italic">Branch Manager</span>
                        )}
                        {canMutate && (
                          <button
                            onClick={() => {
                              setTransferTargetLoanIds([l._id]);
                              setTransferStaffId(l.assignedStaffId?._id || l.assignedStaffId || 'MANAGER');
                              setTransferType(l.transferType || 'PERMANENT');
                              setTransferRemarks(l.transferRemarks || '');
                              setIsTransferModalOpen(true);
                            }}
                            className="text-[10px] font-bold text-amber-800 hover:text-[#164b29] underline mt-0.5 cursor-pointer flex items-center gap-1"
                          >
                            <ArrowRightLeft className="w-2.5 h-2.5" />
                            <span>Transfer</span>
                          </button>
                        )}
                      </td>

                      {/* Status */}
                      <td className="px-2.5 py-2.5 whitespace-nowrap">
                        <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          l.status === 'ACTIVE' ? 'bg-emerald-100 text-emerald-800 border border-emerald-300' :
                          l.status === 'BAD_DEBT' ? 'bg-purple-100 text-purple-900 border border-purple-300 font-bold' :
                          l.status === 'CLOSED' || l.status === 'SETTLED' ? 'bg-stone-200 text-stone-800 border border-stone-300' :
                          l.status === 'CLOSED_OD' ? 'bg-rose-100 text-rose-800 border border-rose-300' :
                          l.status === 'LIVE_OD' ? 'bg-amber-100 text-amber-900 border border-amber-300' :
                          'bg-amber-100 text-amber-800 border border-amber-300'
                        }`}>
                          {formatLoanStatusLabel(l.status)}
                        </span>
                      </td>

                      {/* Actions */}
                      <td className="px-2.5 py-2.5 text-right whitespace-nowrap">
                        <div className="flex items-center justify-end gap-2">
                          {/* Field KYC Verification Button (for SUBMITTED / PENDING_VERIFICATION) */}
                          {getPageCapabilities(user, 'loans', extractBranchId(l.branchId) || selectedBranchId).canEdit &&
                            (l.status === 'SUBMITTED' || l.status === 'PENDING_VERIFICATION') && (
                            <button
                              onClick={() => {
                                setVerifyingLoan(l);
                                setVerificationForm({
                                  smartCardNumber: l.customerId?.smartCardNumber || l.verification?.smartCardNumber || '',
                                  aadharNumber: l.customerId?.aadharNumber || l.verification?.aadharNumber || '',
                                  voterIdNumber: l.customerId?.voterIdNumber || l.verification?.voterIdNumber || '',
                                  panNumber: l.customerId?.panNumber || l.verification?.panNumber || '',
                                  remarks: l.verification?.remarks || ''
                                });
                                setVerificationError('');
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-amber-700 hover:bg-amber-600 text-white font-bold rounded-lg text-xs shadow-xs transition cursor-pointer"
                            >
                              <ShieldCheck className="w-3.5 h-3.5" />
                              <span>Verify</span>
                            </button>
                          )}

                          {/* Manager Review / Approve Button (requires EDIT) */}
                          {getPageCapabilities(user, 'loans', extractBranchId(l.branchId) || selectedBranchId).canEdit &&
                            (l.status === 'SUBMITTED' || l.status === 'PENDING_VERIFICATION' || l.status === 'VERIFIED') && (
                            <button
                              onClick={() => setReviewLoan(l)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-emerald-700 hover:bg-emerald-600 text-white font-bold rounded-lg text-xs shadow-xs transition cursor-pointer"
                            >
                              <ShieldCheck className="w-3.5 h-3.5" />
                              <span>Decide</span>
                            </button>
                          )}

                          <Link
                            to={`/loans/${l._id}`}
                            state={{ navContext: customerNavContext }}
                            onClick={() => saveLoanNavContext(customerNavContext)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-[#edf5ef] hover:bg-[#dcebe0] text-[#164b29] font-bold rounded-lg text-xs border border-[#cde0d3] transition cursor-pointer"
                            title="View Loan Details & Ledger"
                          >
                            <span>Details</span>
                            <ArrowUpRight className="w-3.5 h-3.5 text-amber-700" />
                          </Link>

                          {getPageCapabilities(user, 'loans', extractBranchId(l.branchId) || selectedBranchId).canEdit && (
                            <button
                              onClick={() => handleOpenEditLoan(l)}
                              className="inline-flex items-center gap-1 px-2 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-900 font-bold rounded-lg text-xs border border-amber-300 transition cursor-pointer"
                              title="Edit Loan (All Fields)"
                            >
                              <Edit3 className="w-3.5 h-3.5 text-amber-700" />
                              <span>Edit</span>
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={(canMutate ? 9 : 8) + (hasExtraColumn ? 1 : 0)} className="text-center py-12 text-stone-400 font-medium">
                    {isStaff
                      ? 'No field loan verifications currently assigned to you.'
                      : 'No loan applications found matching this filter.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Footer (matching Customers.tsx) */}
        <div className="px-4 py-3 bg-[#f2f8f4] border-t border-[#cde0d3] flex flex-col sm:flex-row items-center justify-between gap-3 text-xs">
          <div className="text-stone-600 font-medium">
            Showing{' '}
            <span className="font-bold text-stone-900">
              {totalLoansCount === 0 ? 0 : startLoanIndex + 1}
            </span>
            {' '}–{' '}
            <span className="font-bold text-stone-900">
              {endLoanIndex}
            </span>
            {' '}of{' '}
            <span className="font-bold text-amber-900">{totalLoansCount}</span> loans
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setCurrentPage(1)}
              disabled={safeCurrentPage <= 1}
              className="p-1.5 rounded-lg border border-[#cde0d3] bg-white text-stone-700 hover:bg-stone-50 disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
              title="First Page"
            >
              <ChevronsLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setCurrentPage(p => Math.max(1, Math.min(totalLoanPages, p) - 1))}
              disabled={safeCurrentPage <= 1}
              className="p-1.5 rounded-lg border border-[#cde0d3] bg-white text-stone-700 hover:bg-stone-50 disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
              title="Previous Page"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>

            <div className="px-3 py-1 bg-white border border-[#cde0d3] rounded-lg font-bold text-stone-900 text-xs">
              Page {safeCurrentPage} of {Math.max(1, totalLoanPages)}
            </div>

            <button
              type="button"
              onClick={() => setCurrentPage(p => Math.min(totalLoanPages, Math.min(totalLoanPages, p) + 1))}
              disabled={safeCurrentPage >= totalLoanPages}
              className="p-1.5 rounded-lg border border-[#cde0d3] bg-white text-stone-700 hover:bg-stone-50 disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
              title="Next Page"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setCurrentPage(totalLoanPages)}
              disabled={safeCurrentPage >= totalLoanPages}
              className="p-1.5 rounded-lg border border-[#cde0d3] bg-white text-stone-700 hover:bg-stone-50 disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
              title="Last Page"
            >
              <ChevronsRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
      )}

      {/* Group-Wise Selection Table (Manager & Admin) */}
      {!showSavingsPending && selectionMode === 'GROUP' && (
        <div className="bg-[#ffffff] rounded-2xl border border-[#cde0d3] shadow-xs overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#edf5ef] text-[#164b29] font-bold uppercase tracking-wider border-b border-[#cde0d3]">
                <tr>
                  {canMutate && (
                    <th className="px-3 py-3 w-9 text-center">
                      <input
                        type="checkbox"
                        checked={loans.length > 0 && selectedLoanIds.length === loans.length}
                        onChange={handleToggleAllGroups}
                        className="w-4 h-4 rounded text-amber-600 focus:ring-emerald-500 cursor-pointer accent-amber-600"
                        title="Select All Visible Groups & Loans"
                      />
                    </th>
                  )}
                  <th className="px-4 py-3 cursor-pointer select-none" onClick={() => handleToggleGrpSort('groupCode')}>
                    <div className="flex items-center gap-1.5 hover:text-[#1f6337] transition">
                      <span>Group Code & Name</span>
                      {grpSortKey === 'groupCode' ? (
                        grpSortDir === 'asc' ? <ArrowUp className="w-3.5 h-3.5 text-amber-600" /> : <ArrowDown className="w-3.5 h-3.5 text-amber-600" />
                      ) : (
                        <ArrowUpDown className="w-3.5 h-3.5 text-stone-400 opacity-60" />
                      )}
                    </div>
                  </th>
                  <th className="px-4 py-3 cursor-pointer select-none" onClick={() => handleToggleGrpSort('collectionDay')}>
                    <div className="flex items-center gap-1.5 hover:text-[#1f6337] transition">
                      <span>Route Day</span>
                      {grpSortKey === 'collectionDay' ? (
                        grpSortDir === 'asc' ? <ArrowUp className="w-3.5 h-3.5 text-amber-600" /> : <ArrowDown className="w-3.5 h-3.5 text-amber-600" />
                      ) : (
                        <ArrowUpDown className="w-3.5 h-3.5 text-stone-400 opacity-60" />
                      )}
                    </div>
                  </th>
                  <th className="px-4 py-3 cursor-pointer select-none" onClick={() => handleToggleGrpSort('area')}>
                    <div className="flex items-center gap-1.5 hover:text-[#1f6337] transition">
                      <span>Area</span>
                      {grpSortKey === 'area' ? (
                        grpSortDir === 'asc' ? <ArrowUp className="w-3.5 h-3.5 text-amber-600" /> : <ArrowDown className="w-3.5 h-3.5 text-amber-600" />
                      ) : (
                        <ArrowUpDown className="w-3.5 h-3.5 text-stone-400 opacity-60" />
                      )}
                    </div>
                  </th>
                  <th className="px-4 py-3 cursor-pointer select-none" onClick={() => handleToggleGrpSort('staffName')}>
                    <div className="flex items-center gap-1.5 hover:text-[#1f6337] transition">
                      <span>Assigned Staff</span>
                      {grpSortKey === 'staffName' ? (
                        grpSortDir === 'asc' ? <ArrowUp className="w-3.5 h-3.5 text-amber-600" /> : <ArrowDown className="w-3.5 h-3.5 text-amber-600" />
                      ) : (
                        <ArrowUpDown className="w-3.5 h-3.5 text-stone-400 opacity-60" />
                      )}
                    </div>
                  </th>
                  <th className="px-4 py-3 cursor-pointer select-none" onClick={() => handleToggleGrpSort('activeLoans')}>
                    <div className="flex items-center gap-1.5 hover:text-[#1f6337] transition">
                      <span>Active Loans</span>
                      {grpSortKey === 'activeLoans' ? (
                        grpSortDir === 'asc' ? <ArrowUp className="w-3.5 h-3.5 text-amber-600" /> : <ArrowDown className="w-3.5 h-3.5 text-amber-600" />
                      ) : (
                        <ArrowUpDown className="w-3.5 h-3.5 text-stone-400 opacity-60" />
                      )}
                    </div>
                  </th>
                  <th className="px-4 py-3 cursor-pointer select-none" onClick={() => handleToggleGrpSort('totalPrincipal')}>
                    <div className="flex items-center gap-1.5 hover:text-[#1f6337] transition">
                      <span>Total Portfolio</span>
                      {grpSortKey === 'totalPrincipal' ? (
                        grpSortDir === 'asc' ? <ArrowUp className="w-3.5 h-3.5 text-amber-600" /> : <ArrowDown className="w-3.5 h-3.5 text-amber-600" />
                      ) : (
                        <ArrowUpDown className="w-3.5 h-3.5 text-stone-400 opacity-60" />
                      )}
                    </div>
                  </th>
                  <th className="px-4 py-3 cursor-pointer select-none" onClick={() => handleToggleGrpSort('totalOutstanding')}>
                    <div className="flex items-center gap-1.5 hover:text-[#1f6337] transition">
                      <span>Balance Outstanding</span>
                      {grpSortKey === 'totalOutstanding' ? (
                        grpSortDir === 'asc' ? <ArrowUp className="w-3.5 h-3.5 text-amber-600" /> : <ArrowDown className="w-3.5 h-3.5 text-amber-600" />
                      ) : (
                        <ArrowUpDown className="w-3.5 h-3.5 text-stone-400 opacity-60" />
                      )}
                    </div>
                  </th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {isLoading ? (
                  <GlassTableSkeleton
                    rows={5}
                    columns={canMutate ? 9 : 8}
                    hasLeadingCheckbox={canMutate}
                    hasActionColumn={true}
                  />
                ) : sortedGroupedLoans.length > 0 ? (
                  sortedGroupedLoans.map((grp: any) => {
                    const isFullySel = isGroupFullySelected(grp);
                    const isPartSel = isGroupPartiallySelected(grp);
                    const isExpanded = expandedGroupIds.includes(grp.groupId);

                    return (
                      <React.Fragment key={grp.groupId}>
                        <tr className="hover:bg-[#f2f8f4] transition">
                          {/* Group Checkbox */}
                          {canMutate && (
                            <td className="px-3 py-3.5 text-center">
                              <input
                                type="checkbox"
                                checked={isFullySel}
                                ref={(el) => {
                                  if (el) el.indeterminate = isPartSel;
                                }}
                                onChange={() => handleToggleGroupSelect(grp)}
                                className="w-4 h-4 rounded text-amber-600 focus:ring-emerald-500 cursor-pointer accent-amber-600"
                              />
                            </td>
                          )}

                          {/* Group Code & Name */}
                          <td className="px-4 py-3.5">
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => {
                                  setExpandedGroupIds(prev =>
                                    prev.includes(grp.groupId)
                                      ? prev.filter(id => id !== grp.groupId)
                                      : [...prev, grp.groupId]
                                  );
                                }}
                                className="p-1 hover:bg-[#dcebe0] rounded-lg transition text-stone-600 cursor-pointer"
                                title={isExpanded ? 'Hide members' : 'View members'}
                              >
                                {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                              </button>
                              <div>
                                <span className="font-bold text-stone-900 block">{grp.groupName}</span>
                                <span className="font-mono text-[10px] text-stone-500 font-semibold">
                                  {formatShortGroupCode(grp.groupCode) || grp.groupCode}
                                </span>
                              </div>
                            </div>
                          </td>

                          {/* Route Day */}
                          <td className="px-4 py-3.5">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="px-2.5 py-0.5 rounded-lg text-[10px] font-black uppercase bg-[#1f6337] text-white border border-emerald-800/60 shadow-2xs">
                                {grp.collectionDay || '-'}
                              </span>
                              {grp.monthlyBadge && (
                                <span className="px-2 py-0.5 rounded-lg text-[10px] font-bold uppercase bg-indigo-100 text-indigo-800 border border-indigo-300">
                                  {grp.monthlyBadge}
                                </span>
                              )}
                            </div>
                          </td>

                          {/* Area */}
                          <td className="px-4 py-3.5 font-medium text-stone-700">
                            {grp.area || '-'}
                          </td>

                          {/* Assigned Staff */}
                          <td className="px-4 py-3.5 font-bold text-[#164b29]">
                            {grp.staffName}
                          </td>

                          {/* Active Loans */}
                          <td className="px-4 py-3.5">
                            <span className="font-bold text-stone-900">{grp.loans.length} Customers</span>
                          </td>

                          {/* Portfolio Total */}
                          <td className="px-4 py-3.5 font-bold text-stone-900">
                            ₹{grp.totalPrincipal.toLocaleString('en-IN')}
                          </td>

                          {/* Balance Outstanding */}
                          <td className="px-4 py-3.5 font-bold text-rose-700">
                            ₹{grp.totalOutstanding.toLocaleString('en-IN')}
                          </td>

                          {/* Actions */}
                          <td className="px-4 py-3.5 text-right">
                            {canMutate && (
                              <button
                                type="button"
                                onClick={() => {
                                  const gLoanIds = grp.loans.map((l: any) => l._id);
                                  setTransferTargetLoanIds(gLoanIds);
                                  setTransferStaffId('MANAGER');
                                  setTransferType('PERMANENT');
                                  setTransferRemarks(`Transfer for ${grp.groupName}`);
                                  setIsTransferModalOpen(true);
                                }}
                                className="inline-flex items-center gap-1 px-3 py-1.5 bg-[#edf5ef] hover:bg-[#dcebe0] text-[#164b29] font-bold rounded-xl border border-[#cde0d3] text-xs shadow-2xs transition cursor-pointer"
                              >
                                <ArrowRightLeft className="w-3.5 h-3.5 text-amber-700" />
                                <span>Transfer Group</span>
                              </button>
                            )}
                          </td>
                        </tr>

                        {/* Expanded Group Members Rows */}
                        {isExpanded && (
                          <tr>
                            <td colSpan={canMutate ? 9 : 8} className="p-0 bg-[#f6faf7]">
                              <div className="p-3 pl-4 md:pl-12 border-y border-[#cde0d3] overflow-x-auto">
                                <table className="w-full min-w-[680px] text-left text-xs bg-white rounded-xl border border-[#cde0d3] overflow-hidden">
                                  <thead className="bg-[#edf5ef] text-[#164b29] font-bold uppercase tracking-wider text-[10px]">
                                    <tr>
                                      {canMutate && <th className="px-3 py-2 w-9 text-center">Select</th>}
                                      <SortableTh label="Loan Account" sortKey="loanNumber" sortState={subGroupSort} onSort={toggleSubGroupSort} className="px-3 py-2" />
                                      <SortableTh label="Customer Name" sortKey="customerName" sortState={subGroupSort} onSort={toggleSubGroupSort} className="px-3 py-2" />
                                      <SortableTh label="Phone" sortKey="phone" sortState={subGroupSort} onSort={toggleSubGroupSort} className="px-3 py-2" />
                                      <SortableTh label="Principal" sortKey="principal" sortState={subGroupSort} onSort={toggleSubGroupSort} className="px-3 py-2" defaultDir="desc" />
                                      <SortableTh label="Outstanding" sortKey="outstandingTotal" sortState={subGroupSort} onSort={toggleSubGroupSort} className="px-3 py-2" defaultDir="desc" />
                                      <SortableTh label="Status" sortKey="status" sortState={subGroupSort} onSort={toggleSubGroupSort} className="px-3 py-2" />
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {sortRowsByKey(grp.loans, subGroupSort, {
                                      loanNumber: (ml: any) => formatShortLoanNumber(ml.loanNumber || ''),
                                      customerName: (ml: any) => ml.customerId?.name || ml.customerName || '',
                                      phone: (ml: any) => ml.customerId?.phone || ml.customerPhone || '',
                                      principal: (ml: any) => Number(ml.principal || 0),
                                      outstandingTotal: (ml: any) => Number(ml.outstandingTotal || 0),
                                      status: (ml: any) => ml.status || ''
                                    }).map((ml: any) => (
                                      <tr key={ml._id} className="hover:bg-[#edf5ef] transition">
                                        {canMutate && (
                                          <td className="px-3 py-2 text-center">
                                            <input
                                              type="checkbox"
                                              checked={selectedLoanIds.includes(ml._id)}
                                              onChange={(e) => {
                                                if (e.target.checked) {
                                                  setSelectedLoanIds(prev => [...prev, ml._id]);
                                                } else {
                                                  setSelectedLoanIds(prev => prev.filter(id => id !== ml._id));
                                                }
                                              }}
                                              className="w-3.5 h-3.5 rounded text-amber-600 focus:ring-emerald-500 cursor-pointer accent-amber-600"
                                            />
                                          </td>
                                        )}
                                        <td className="px-3 py-2 whitespace-nowrap">
                                          <span
                                            title={ml.loanNumber}
                                            className="font-mono font-bold text-stone-800 dark:text-stone-200 block text-xs"
                                          >
                                            {formatShortLoanNumber(ml.loanNumber)}
                                          </span>
                                        </td>
                                        <td className="px-3 py-2">
                                          <div className="flex items-center gap-1.5 flex-wrap">
                                            <span className="font-bold text-stone-900">{ml.customerId?.name || ml.customerName}</span>
                                            {ml.customerId?.customerId && (
                                              <span className="inline-flex items-center px-1.5 py-0.2 rounded text-[9px] font-mono font-bold bg-amber-100 text-amber-900 border border-amber-300" title={ml.customerId.customerId}>
                                                {formatShortCustomerId(ml.customerId.customerId)}
                                              </span>
                                            )}
                                            {ml.cycle && (
                                              <span className="inline-flex items-center px-1.5 py-0.2 rounded text-[9px] font-bold bg-stone-100 text-stone-700 border border-stone-200">
                                                Cycle {ml.cycle}
                                              </span>
                                            )}
                                          </div>
                                        </td>
                                        <td className="px-3 py-2 font-mono text-stone-600">
                                          {ml.customerId?.phone || '-'}
                                        </td>
                                        <td className="px-3 py-2 font-bold text-stone-900">
                                          ₹{ml.principal?.toLocaleString('en-IN')}
                                        </td>
                                        <td className="px-3 py-2 font-bold text-rose-700">
                                          ₹{ml.outstandingTotal?.toLocaleString('en-IN')}
                                        </td>
                                        <td className="px-3 py-2">
                                          <span className={`px-2 py-0.5 rounded-full text-[9px] font-bold border ${
                                            ml.status === 'ACTIVE' ? 'bg-emerald-100 text-emerald-800 border-emerald-300' :
                                            ml.status === 'CLOSED_OD' || ml.status === 'OVERDUE' ? 'bg-rose-100 text-rose-800 border-rose-300' :
                                            ml.status === 'LIVE_OD' ? 'bg-amber-100 text-amber-900 border-amber-300' :
                                            ml.status === 'BAD_DEBT' ? 'bg-purple-100 text-purple-900 border-purple-300' :
                                            'bg-stone-200 text-stone-700 border-stone-300'
                                          }`}>
                                            {formatLoanStatusLabel(ml.status)}
                                          </span>
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })
                ) : (
                  <tr>
                    <td colSpan={canMutate ? 9 : 8} className="text-center py-12 text-stone-400 font-medium">
                      No groups found matching this filter.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* Group-Wise Summary Footer */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 bg-[#edf5ef] border-t border-[#cde0d3] text-xs">
            <div className="text-stone-600 font-medium">
              Showing <span className="font-bold text-stone-900">{sortedGroupedLoans.length}</span> active groups across{' '}
              <span className="font-bold text-stone-900">{totalLoansCount}</span> loans
            </div>
          </div>
        </div>
      )}
      </MemoFreeze>

      {/* Field Verification Modal (Collection Staff / Manager) */}
      {verifyingLoan && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/70 p-4">
          <div className="bg-[#ffffff] rounded-2xl max-w-xl w-full p-6 space-y-4 shadow-2xl border border-emerald-900/30 max-h-[95vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-[#cde0d3] pb-3">
              <div>
                <h3 className="text-base font-black text-stone-900 flex items-center gap-2">
                  <FileCheck2 className="w-5 h-5 text-amber-700" />
                  <span>Customer Field KYC Verification</span>
                </h3>
                <p className="text-xs text-stone-500 font-medium mt-0.5">
                  Capture all 4 mandatory ID proofs during on-site visit for credit verification
                </p>
              </div>
              <button
                onClick={() => setVerifyingLoan(null)}
                className="text-stone-400 hover:text-stone-700 text-xl font-bold p-1 cursor-pointer"
              >
                &times;
              </button>
            </div>

            {/* Customer Snapshot */}
            <div className="bg-[#edf5ef] p-3.5 rounded-xl border border-[#cde0d3] flex items-center justify-between text-xs">
              <div>
                <p className="font-bold text-stone-900">{verifyingLoan.customerId?.name}</p>
                <p className="text-[11px] text-stone-600 font-medium">
                  {verifyingLoan.groupId?.name} • <span title={verifyingLoan.loanNumber}>{formatShortLoanNumber(verifyingLoan.loanNumber)}</span>
                </p>
                <p className="text-[11px] text-stone-500">{verifyingLoan.customerId?.area || 'Tamil Nadu'}</p>
              </div>
              <div className="text-right">
                <p className="text-[10px] text-stone-500 font-bold uppercase">Requested Loan</p>
                <p className="font-black text-amber-900 text-base">₹{verifyingLoan.principal?.toLocaleString('en-IN')}</p>
              </div>
            </div>

            {verificationError && (
              <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-rose-800 text-xs font-semibold flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{verificationError}</span>
              </div>
            )}

            <form onSubmit={handleVerificationSubmit} className="space-y-3.5 text-xs">
              <div className="flex items-center justify-between gap-2 border-b border-[#dcebe0] pb-1.5">
                <span className="text-[11px] font-bold text-[#164b29] uppercase tracking-wider">
                  KYC Verification Credentials (Smart Card, Aadhaar, Voter ID, PAN)
                </span>
                <AadhaarUidaiLinkButton
                  aadhaar={verificationForm.aadharNumber}
                  phone={verifyingLoan?.customerPhone || verifyingLoan?.customerId?.phone}
                />
              </div>

              {/* Smart Card Number */}
              <div>
                <label className="block font-bold text-stone-800 mb-1">
                  1. Smart Card Number (12 Chars) <span className="text-rose-600">*</span>
                </label>
                <input
                  type="text"
                  required
                  maxLength={12}
                  placeholder="12-character Smart Card"
                  value={verificationForm.smartCardNumber}
                  onChange={(e) => setVerificationForm({ ...verificationForm, smartCardNumber: sanitizeSmartCardInput(e.target.value) })}
                  className="w-full px-3.5 py-2.5 bg-white border border-[#cde0d3] rounded-xl font-mono font-bold uppercase text-stone-900 focus:outline-none focus:border-emerald-600 shadow-xs"
                />
              </div>

              {/* Aadhaar Number */}
              <div>
                <label className="block font-bold text-stone-800 mb-1">
                  2. Aadhaar Number (12 Digits) <span className="text-rose-600">*</span>
                </label>
                <input
                  type="text"
                  required
                  inputMode="numeric"
                  placeholder="12-digit Aadhaar"
                  value={verificationForm.aadharNumber}
                  onChange={(e) => setVerificationForm({ ...verificationForm, aadharNumber: sanitizeAadhaarInput(e.target.value) })}
                  className="w-full px-3.5 py-2.5 bg-white border border-[#cde0d3] rounded-xl font-mono font-bold text-stone-900 focus:outline-none focus:border-emerald-600 shadow-xs"
                />
              </div>

              {/* Voter ID Number */}
              <div>
                <label className="block font-bold text-stone-800 mb-1">
                  3. Voter ID Number (EPIC No.) <span className="text-rose-600">*</span>
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. TN/12/345/678901 or WXZ1234567"
                  value={verificationForm.voterIdNumber}
                  onChange={(e) => setVerificationForm({ ...verificationForm, voterIdNumber: e.target.value.toUpperCase() })}
                  className="w-full px-3.5 py-2.5 bg-white border border-[#cde0d3] rounded-xl font-mono font-bold uppercase text-stone-900 focus:outline-none focus:border-emerald-600 shadow-xs"
                />
              </div>

              {/* PAN Number */}
              <div>
                <label className="block font-bold text-stone-800 mb-1">
                  4. PAN Number (10 Chars) <span className="text-rose-600">*</span>
                </label>
                <input
                  type="text"
                  required
                  maxLength={10}
                  placeholder="10-char PAN (e.g. ABCDE1234F)"
                  value={verificationForm.panNumber}
                  onChange={(e) => setVerificationForm({ ...verificationForm, panNumber: sanitizePanInput(e.target.value) })}
                  className="w-full px-3.5 py-2.5 bg-white border border-[#cde0d3] rounded-xl font-mono font-bold text-stone-900 uppercase focus:outline-none focus:border-emerald-600 shadow-xs"
                />
              </div>

              {/* Verification Remarks */}
              <div>
                <label className="block font-bold text-stone-800 mb-1">
                  Field Verification Remarks & On-site Observations <span className="text-rose-600">*</span>
                </label>
                <textarea
                  rows={3}
                  required
                  placeholder="e.g. House physically inspected, business verified running in market, neighbor confirmed residence for 5 years, good credit standing."
                  value={verificationForm.remarks}
                  onChange={(e) => setVerificationForm({ ...verificationForm, remarks: e.target.value })}
                  className="w-full px-3.5 py-2.5 bg-white border border-[#cde0d3] rounded-xl text-stone-800 font-medium focus:outline-none focus:border-emerald-600 shadow-xs"
                />
              </div>

              <div className="flex items-center justify-end gap-3 pt-3 border-t border-[#cde0d3]">
                <button
                  type="button"
                  onClick={() => setVerifyingLoan(null)}
                  className="px-4 py-2.5 border border-[#cde0d3] rounded-xl text-stone-700 font-bold hover:bg-[#edf5ef] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={verifyLoanMutation.isPending}
                  className="px-5 py-2.5 bg-gradient-to-r from-[#1f6337] to-[#2d7d46] hover:from-emerald-600 hover:to-[#1f6337] text-white font-bold rounded-xl shadow-md transition cursor-pointer disabled:opacity-50"
                >
                  {verifyLoanMutation.isPending ? 'Submitting Verification...' : 'Submit Verification to Manager'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Manager Review / Decision Modal */}
      {reviewLoan && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/70 p-4">
          <div className="bg-[#ffffff] rounded-2xl max-w-xl w-full p-6 space-y-4 shadow-2xl border border-emerald-900/30 max-h-[95vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-[#cde0d3] pb-3">
              <div>
                <h3 className="text-base font-black text-stone-900 flex items-center gap-2">
                  <ShieldCheck className="w-5 h-5 text-emerald-700" />
                  <span>Manager Loan Approval Review</span>
                </h3>
                <p className="text-xs text-stone-500 font-medium mt-0.5">
                  Inspect submitted field KYC verification details and make final credit sanction decision
                </p>
              </div>
              <button
                onClick={() => setReviewLoan(null)}
                className="text-stone-400 hover:text-stone-700 text-xl font-bold p-1 cursor-pointer"
              >
                &times;
              </button>
            </div>

            {/* Customer & Loan Snapshot */}
            <div className="grid grid-cols-2 gap-3 bg-[#edf5ef] p-3.5 rounded-xl border border-[#cde0d3] text-xs">
              <div>
                <p className="text-stone-500 text-[10px] font-bold uppercase">Customer</p>
                <p className="font-bold text-stone-900 text-sm">{reviewLoan.customerId?.name}</p>
                <p className="text-stone-600 font-mono">{reviewLoan.customerId?.phone}</p>
                <p className="text-amber-800 font-semibold mt-1">{reviewLoan.groupId?.name}</p>
              </div>
              <div className="text-right">
                <p className="text-stone-500 text-[10px] font-bold uppercase">Sanction Amount</p>
                <p className="font-black text-amber-900 text-lg">₹{reviewLoan.principal?.toLocaleString('en-IN')}</p>
                <p className="text-stone-600 font-bold">Total Due: ₹{reviewLoan.totalPayable?.toLocaleString('en-IN')}</p>
                <p className="text-stone-500 text-[10px]">{reviewLoan.tenureWeeks} {isMonthlyLoan(reviewLoan) ? 'Months Monthly' : 'Weeks Weekly'} Schedule</p>
              </div>
            </div>

            {/* Submitted Field KYC Documents */}
            {(() => {
              const rCust = typeof reviewLoan.customerId === 'object' ? reviewLoan.customerId : null;
              const smartCardVal = reviewLoan.verification?.smartCardNumber || rCust?.smartCardNumber || '';
              const aadhaarVal = reviewLoan.verification?.aadharNumber || rCust?.aadharNumber || '';
              const voterIdVal = reviewLoan.verification?.voterIdNumber || rCust?.voterIdNumber || '';
              const panVal = reviewLoan.verification?.panNumber || rCust?.panNumber || '';
              const hasAllFourKyc = Boolean(smartCardVal && aadhaarVal && voterIdVal && panVal);
              const isPostVerifyStatus = ['VERIFIED', 'APPROVED', 'DISBURSED', 'ACTIVE', 'OVERDUE', 'LIVE_OD', 'CLOSED_OD', 'CLOSED', 'SETTLED', 'BAD_DEBT'].includes(reviewLoan.status);
              const isReviewKycVerified =
                reviewLoan.verification?.status === 'SUBMITTED' ||
                reviewLoan.verification?.status === 'APPROVED' ||
                reviewLoan.status === 'VERIFIED' ||
                hasAllFourKyc ||
                (isPostVerifyStatus && Boolean(aadhaarVal));
              const verifiedByLabel =
                reviewLoan.verification?.verifiedByName ||
                reviewLoan.assignedStaffName ||
                'Staff';
              const guardianText = formatGuardianDisplay(
                reviewLoan.spouseName || rCust?.spouseName,
                reviewLoan.guardianRelation || rCust?.guardianRelation
              );
              const nomineeNameVal = reviewLoan.nomineeName || rCust?.nomineeName;
              const nomineeRelVal = reviewLoan.nomineeRelationship || rCust?.nomineeRelationship || 'Spouse';
              const areaText = rCust?.area || reviewLoan.area || '';
              const addressDisplay = rCust?.address
                ? (areaText ? `${rCust.address}, ${areaText}` : rCust.address)
                : (areaText || '—');

              return (
                <div className="border border-[#cde0d3] rounded-xl p-4 bg-white space-y-3">
                  <div className="flex items-center justify-between border-b border-stone-100 pb-2">
                    <span className="font-black text-xs text-stone-900 uppercase tracking-wider flex items-center gap-1.5">
                      <CreditCard className="w-4 h-4 text-amber-700" />
                      Verified KYC Credentials
                    </span>
                    <div className="flex items-center gap-2">
                      <AadhaarUidaiLinkButton aadhaar={aadhaarVal} phone={reviewLoan?.customerPhone || rCust?.phone} />
                      <span className={`text-[10px] px-2 py-0.5 rounded-full font-bold ${
                        isReviewKycVerified ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-900'
                      }`}>
                        {isReviewKycVerified ? `Verified by ${verifiedByLabel}` : 'Verification Pending'}
                      </span>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3 text-xs">
                    <div className="bg-[#f2f8f4] p-2.5 rounded-lg border border-[#dcebe0]">
                      <p className="text-[10px] text-stone-500 font-bold uppercase">1. Smart Card Number</p>
                      <p className="font-mono font-bold text-stone-900 text-sm mt-0.5">
                        {smartCardVal || 'Not Provided'}
                      </p>
                    </div>
                    <div className="bg-[#f2f8f4] p-2.5 rounded-lg border border-[#dcebe0]">
                      <p className="text-[10px] text-stone-500 font-bold uppercase">2. Aadhaar Number</p>
                      <p className="font-mono font-bold text-stone-900 text-sm mt-0.5">
                        {aadhaarVal || 'Not Provided'}
                      </p>
                    </div>
                    <div className="bg-[#f2f8f4] p-2.5 rounded-lg border border-[#dcebe0]">
                      <p className="text-[10px] text-stone-500 font-bold uppercase">3. Voter ID Number</p>
                      <p className="font-mono font-bold text-stone-900 text-sm mt-0.5">
                        {voterIdVal || 'Not Provided'}
                      </p>
                    </div>
                    <div className="bg-[#f2f8f4] p-2.5 rounded-lg border border-[#dcebe0]">
                      <p className="text-[10px] text-stone-500 font-bold uppercase">4. PAN Number</p>
                      <p className="font-mono font-bold text-stone-900 text-sm mt-0.5">
                        {panVal || 'Not Provided'}
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs pt-2 border-t border-stone-100">
                    <div className="bg-[#f2f8f4] p-2.5 rounded-lg border border-[#dcebe0]">
                      <span className="text-[10px] font-bold text-stone-500 uppercase block mb-0.5">Spouse / Father Name</span>
                      <span className="font-bold text-stone-900">{guardianText || '—'}</span>
                    </div>
                    <div className="bg-[#f2f8f4] p-2.5 rounded-lg border border-[#dcebe0]">
                      <span className="text-[10px] font-bold text-stone-500 uppercase block mb-0.5">Nominee &amp; Relationship</span>
                      <span className="font-bold text-stone-900">
                        {nomineeNameVal ? `${nomineeNameVal} (${nomineeRelVal})` : '—'}
                      </span>
                    </div>
                    <div className="bg-[#f2f8f4] p-2.5 rounded-lg border border-[#dcebe0]">
                      <span className="text-[10px] font-bold text-stone-500 uppercase block mb-0.5">Residential Address &amp; Location</span>
                      <span className="font-medium text-stone-800 block">{addressDisplay}</span>
                      {rCust?.location?.lat != null && rCust?.location?.lng != null && (
                        <a
                          href={buildGoogleMapsUrl(rCust.location)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="mt-1 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-sky-50 hover:bg-sky-100 text-sky-800 border border-sky-200 text-[10px] font-bold transition"
                        >
                          <MapPin className="w-3 h-3" />
                          <span className="font-mono">{Number(rCust.location.lat).toFixed(5)}, {Number(rCust.location.lng).toFixed(5)}</span>
                        </a>
                      )}
                    </div>
                  </div>

                  {reviewLoan.verification?.remarks && (
                    <div className="p-3 bg-amber-50/60 rounded-xl border border-amber-200/80 text-xs">
                      <p className="text-[10px] font-bold text-amber-900 uppercase">Field Staff Remarks:</p>
                      <p className="text-stone-800 font-medium mt-0.5 italic">"{reviewLoan.verification.remarks}"</p>
                    </div>
                  )}
                </div>
              );
            })()}

            {/* Manager Decision Input */}
            <div className="text-xs space-y-1">
              <label className="block font-bold text-stone-800">Approval / Rejection Decision Remarks</label>
              <input
                type="text"
                placeholder="e.g. Approved with standard terms, verified documentation satisfactory."
                value={approvalRemarks}
                onChange={(e) => setApprovalRemarks(e.target.value)}
                className="w-full px-3.5 py-2.5 bg-white border border-[#cde0d3] rounded-xl text-stone-900 font-medium focus:outline-none focus:border-emerald-600 shadow-xs"
              />
            </div>

            {reviewLoan.status !== 'VERIFIED' && (
              <div className="px-3 py-2 bg-amber-50 border border-amber-200 rounded-xl text-xs font-bold text-amber-800">
                Field KYC verification must be completed before approving this application (you can still Reject it).
              </div>
            )}

            <div className="flex items-center justify-between pt-3 border-t border-[#cde0d3]">
              <button
                type="button"
                onClick={() => setReviewLoan(null)}
                className="px-4 py-2 border border-[#cde0d3] rounded-xl text-stone-600 font-bold hover:bg-[#edf5ef] cursor-pointer"
              >
                Close
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={rejectLoanMutation.isPending}
                  onClick={async () => {
                    const custName = reviewLoan.customerId?.name || reviewLoan.customerName || 'Customer';
                    const ok = await uiConfirm({
                      title: 'Reject Loan Application?',
                      subtitle: `${custName} • ${formatShortLoanNumber(reviewLoan.loanNumber)}`,
                      message: `Are you sure you want to reject this ₹${Number(reviewLoan.principal || 0).toLocaleString('en-IN')} loan application?`,
                      details: approvalRemarks.trim() ? `Remarks: ${approvalRemarks.trim()}` : 'The application will be marked REJECTED.',
                      tone: 'danger',
                      confirmLabel: 'Yes, Reject Loan'
                    });
                    if (ok) rejectLoanMutation.mutate({ id: reviewLoan._id, remarks: approvalRemarks });
                  }}
                  className="px-4 py-2.5 bg-rose-700 hover:bg-rose-800 text-white font-bold rounded-xl text-xs shadow-xs transition cursor-pointer disabled:opacity-50 flex items-center gap-1.5"
                >
                  <X className="w-4 h-4" />
                  <span>{rejectLoanMutation.isPending ? 'Rejecting...' : 'Reject Loan'}</span>
                </button>
                <button
                  type="button"
                  disabled={approveLoanMutation.isPending || reviewLoan.status !== 'VERIFIED'}
                  title={reviewLoan.status !== 'VERIFIED' ? 'Complete Field KYC Verification first' : 'Approve & Authorize Loan'}
                  onClick={async () => {
                    const custName = reviewLoan.customerId?.name || reviewLoan.customerName || 'Customer';
                    const ok = await uiConfirm({
                      title: 'Approve & Authorize Loan?',
                      subtitle: `${custName} • ${formatShortLoanNumber(reviewLoan.loanNumber)}`,
                      message: `Are you sure you want to approve and authorize ₹${Number(reviewLoan.principal || 0).toLocaleString('en-IN')} for disbursement?`,
                      details: approvalRemarks.trim() ? `Remarks: ${approvalRemarks.trim()}` : 'Customer KYC verification is complete.',
                      tone: 'info',
                      confirmLabel: 'Yes, Approve & Authorize'
                    });
                    if (ok) approveLoanMutation.mutate({ id: reviewLoan._id, remarks: approvalRemarks });
                  }}
                  className="px-5 py-2.5 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white font-bold rounded-xl text-xs shadow-md shadow-emerald-900/20 transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-1.5"
                >
                  <Check className="w-4 h-4" />
                  <span>{approveLoanMutation.isPending ? 'Approving...' : 'Approve & Authorize'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Multi-Select Floating Action Bar (Manager & Admin) */}
      {canMutate && selectedLoanIds.length > 0 && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-40 bg-[#1f6337] text-emerald-50 border border-emerald-800/80 px-6 py-3 rounded-2xl shadow-2xl flex items-center gap-4 animate-in fade-in slide-in-from-bottom-4">
          <div className="flex items-center gap-2">
            <CheckSquare className="w-5 h-5 text-amber-400" />
            <span className="text-xs font-black text-amber-100">
              {selectedLoanIds.length} loan{selectedLoanIds.length > 1 ? 's' : ''} selected
              {selectedGroupCount > 0 && ` (${selectedGroupCount} group${selectedGroupCount > 1 ? 's' : ''})`}
            </span>
          </div>

          <div className="h-5 w-px bg-amber-800/60" />

          <button
            onClick={() => {
              setTransferTargetLoanIds(selectedLoanIds);
              setTransferStaffId('MANAGER');
              setTransferType('PERMANENT');
              setTransferRemarks('');
              setIsTransferModalOpen(true);
            }}
            className="px-4 py-1.5 bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] hover:from-emerald-600 hover:to-[#1f6337] border border-amber-400/50 text-white rounded-xl text-xs font-black shadow-xs transition cursor-pointer flex items-center gap-1.5"
          >
            <ArrowRightLeft className="w-3.5 h-3.5" />
            <span>{selectionMode === 'GROUP' ? 'Transfer Selected Groups & Loans' : 'Transfer Selected Loans'}</span>
          </button>

          <button
            onClick={() => setSelectedLoanIds([])}
            className="text-xs text-emerald-200 hover:text-white font-bold cursor-pointer"
          >
            Clear
          </button>
        </div>
      )}

      {/* Return Held Savings Confirmation Modal (#18) */}
      {returnSavingsLoan && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/70 p-4">
          <div className="bg-[#ffffff] rounded-2xl max-w-md w-full p-6 space-y-4 shadow-2xl border border-emerald-900/30">
            <div className="flex items-center justify-between border-b border-[#cde0d3] pb-3">
              <h3 className="text-base font-black text-stone-900 flex items-center gap-2">
                <HandCoins className="w-5 h-5 text-emerald-700" />
                <span>Confirm Customer Savings Return</span>
              </h3>
              <button
                type="button"
                onClick={() => setReturnSavingsLoan(null)}
                className="text-stone-400 hover:text-stone-700 text-xl font-bold p-1 cursor-pointer"
              >
                &times;
              </button>
            </div>

            <div className="p-3.5 rounded-xl bg-[#f2f8f4] border border-[#cde0d3] space-y-1 text-xs">
              <div className="flex justify-between">
                <span className="text-stone-500 font-semibold">Customer:</span>
                <span className="font-black text-stone-900">{returnSavingsLoan.customerId?.name || returnSavingsLoan.customerName}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-stone-500 font-semibold">Loan Account:</span>
                <span className="font-mono font-bold text-stone-800">{formatShortLoanNumber(returnSavingsLoan.loanNumber)}</span>
              </div>
              <div className="flex justify-between pt-1.5 border-t border-[#dcebe0]">
                <span className="text-stone-700 font-bold">Savings Amount to Return:</span>
                <span className="font-mono font-black text-base text-rose-800">
                  ₹{Number(returnSavingsLoan.savingsAmount || 0).toLocaleString('en-IN')}
                </span>
              </div>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="block font-bold text-stone-800 mb-1">Refund Payment Method</label>
                <select
                  value={returnMethod}
                  onChange={(e) => setReturnMethod(e.target.value as any)}
                  className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900 focus:outline-none focus:border-emerald-600"
                >
                  <option value="CASH">CASH (Vault)</option>
                  <option value="BANK_TRANSFER">BANK TRANSFER (Current Account)</option>
                </select>
                {returnMethod === 'BANK_TRANSFER' && (() => {
                  const loanBranchId = String(returnSavingsLoan?.branchId?._id || returnSavingsLoan?.branchId || selectedBranchId || '');
                  const branchObj = branches.find((b: any) => String(b._id) === loanBranchId);
                  const cas = branchObj?.currentAccounts || [];
                  if (cas.length === 0) return null;
                  return (
                    <select
                      value={returnCaId || String(cas[0]._id || cas[0].accountNumber || '')}
                      onChange={(e) => setReturnCaId(e.target.value)}
                      className="mt-2 w-full px-3 py-2 bg-blue-50/70 border border-blue-300 rounded-xl font-bold text-xs text-blue-950 focus:outline-none"
                    >
                      {cas.map((ca: any, idx: number) => (
                        <option key={ca._id || idx} value={String(ca._id || ca.accountNumber)}>
                          {ca.label || `CA #${idx + 1}`} — ****{String(ca.accountNumber || '').slice(-4)} (₹{Number(ca.balance || 0).toLocaleString('en-IN')})
                        </option>
                      ))}
                    </select>
                  );
                })()}
              </div>

              <div>
                <label className="block font-bold text-stone-800 mb-1">Return Date</label>
                <DateInputWithArrows
                  value={returnDate}
                  onChange={setReturnDate}
                  className="w-full"
                />
              </div>

              <div>
                <label className="block font-bold text-stone-800 mb-1">Remarks (Optional)</label>
                <input
                  type="text"
                  value={returnRemarks}
                  onChange={(e) => setReturnRemarks(e.target.value)}
                  placeholder="e.g. Handed over in cash to customer"
                  className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-medium text-stone-900 focus:outline-none focus:border-emerald-600"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#cde0d3] text-xs">
              <button
                type="button"
                onClick={() => setReturnSavingsLoan(null)}
                className="px-4 py-2 border border-[#cde0d3] rounded-xl font-bold text-stone-700 hover:bg-[#edf5ef] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={returnSavingsMutation.isPending}
                onClick={async () => {
                  const loanBranchId = String(returnSavingsLoan?.branchId?._id || returnSavingsLoan?.branchId || selectedBranchId || '');
                  const branchObj = branches.find((b: any) => String(b._id) === loanBranchId);
                  const firstCa = branchObj?.currentAccounts?.[0];
                  const chosenCaId = returnMethod === 'BANK_TRANSFER' ? (returnCaId || firstCa?._id || '') : '';
                  const savAmt = Number(returnSavingsLoan?.savingsAmount || 0);
                  const custLabel = returnSavingsLoan?.customerId?.name || returnSavingsLoan?.customerName || 'Customer';
                  const loanLabel = formatShortLoanNumber(returnSavingsLoan?.loanNumber);
                  const ok = await uiConfirm({
                    title: 'Return Customer Savings?',
                    subtitle: `${custLabel} • ${loanLabel}`,
                    message: `Are you sure you want to return ₹${savAmt.toLocaleString('en-IN')} savings via ${returnMethod === 'BANK_TRANSFER' ? 'Bank Transfer (Current Account)' : 'Cash (Vault)'} on ${returnDate}?`,
                    details: 'This records a debit outflow in the Cashbook Ledger and updates Branch / Vault balance.',
                    tone: 'warning',
                    confirmLabel: 'Yes, Return Savings'
                  });
                  if (!ok) return;
                  returnSavingsMutation.mutate({
                    id: returnSavingsLoan._id,
                    data: {
                      paymentMethod: returnMethod,
                      currentAccountId: chosenCaId || undefined,
                      returnDate,
                      remarks: returnRemarks
                    }
                  });
                }}
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold shadow-sm cursor-pointer disabled:opacity-50"
              >
                {returnSavingsMutation.isPending ? 'Returning...' : 'Confirm Return Savings'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Loan Transfer Modal (Single & Multiple Loans, Until Changed vs One-Time) */}
      {isTransferModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/70 p-4">
          <div className="bg-[#ffffff] rounded-2xl max-w-md w-full p-6 space-y-4 shadow-2xl border border-emerald-900/30">
            <div className="flex items-center justify-between border-b border-[#cde0d3] pb-3">
              <h3 className="text-base font-black text-stone-900 flex items-center gap-2">
                <ArrowRightLeft className="w-5 h-5 text-amber-700" />
                <span>Transfer Loan Servicing & Collections</span>
              </h3>
              <button
                onClick={() => setIsTransferModalOpen(false)}
                className="text-stone-400 hover:text-stone-700 text-xl font-bold p-1 cursor-pointer"
              >
                &times;
              </button>
            </div>

            <div className="text-xs space-y-4">
              <div className="bg-[#edf5ef] p-3.5 rounded-xl border border-[#cde0d3]">
                <p className="font-bold text-stone-900 text-sm">
                  {transferTargetLoanIds.length === 1 ? 'Transferring 1 Loan' : `Transferring ${transferTargetLoanIds.length} Selected Loans`}
                </p>
                <p className="text-stone-600 mt-0.5">
                  Reassign the field servicing officer and collection route responsibilities for the selected account(s).
                </p>
              </div>

              {/* Staff Dropdown */}
              <div>
                <label className="block font-bold text-stone-800 mb-1">Target Field Collection Staff *</label>
                <select
                  value={transferStaffId}
                  onChange={(e) => setTransferStaffId(e.target.value)}
                  className="w-full px-3.5 py-2.5 bg-white border border-[#cde0d3] rounded-xl text-stone-900 font-bold focus:outline-none focus:border-emerald-600 shadow-xs cursor-pointer"
                >
                  <option value="MANAGER">-- Assign to Branch Manager (Self) --</option>
                  {staffUsers.map((st: any) => (
                    <option key={st._id} value={st._id}>
                      {st.name} ({st.phone || st.username})
                    </option>
                  ))}
                </select>
              </div>

              {/* Transfer Mode: Until Changed vs One-Time */}
              <div>
                <label className="block font-bold text-stone-800 mb-2">Transfer Duration & Scope *</label>
                <div className="space-y-2">
                  <label className={`flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer transition ${
                    transferType === 'PERMANENT'
                      ? 'bg-[#edf5ef] border-amber-800 text-[#164b29] font-bold'
                      : 'bg-white border-[#cde0d3] text-stone-700 hover:bg-[#edf5ef]'
                  }`}>
                    <input
                      type="radio"
                      name="transferType"
                      value="PERMANENT"
                      checked={transferType === 'PERMANENT'}
                      onChange={() => setTransferType('PERMANENT')}
                      className="mt-0.5 text-amber-600 focus:ring-emerald-500 accent-amber-600"
                    />
                    <div>
                      <span className="block font-black text-xs text-stone-900">Until I Change (Permanent)</span>
                      <span className="text-[11px] text-stone-500 font-normal">
                        Permanently transfers loan and route servicing to this staff officer until manually reassigned.
                      </span>
                    </div>
                  </label>

                  <label className={`flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer transition ${
                    transferType === 'TEMPORARY'
                      ? 'bg-[#edf5ef] border-amber-800 text-[#164b29] font-bold'
                      : 'bg-white border-[#cde0d3] text-stone-700 hover:bg-[#edf5ef]'
                  }`}>
                    <input
                      type="radio"
                      name="transferType"
                      value="TEMPORARY"
                      checked={transferType === 'TEMPORARY'}
                      onChange={() => setTransferType('TEMPORARY')}
                      className="mt-0.5 text-amber-600 focus:ring-emerald-500 accent-amber-600"
                    />
                    <div>
                      <span className="block font-black text-xs text-stone-900">One-Time (Temporary Relief)</span>
                      <span className="text-[11px] text-stone-500 font-normal">
                        Temporary transfer for this week / immediate relief without altering permanent group routes.
                      </span>
                    </div>
                  </label>
                </div>
              </div>

              {/* Remarks */}
              <div>
                <label className="block font-bold text-stone-800 mb-1">Transfer Note / Reason (Optional)</label>
                <input
                  type="text"
                  value={transferRemarks}
                  onChange={(e) => setTransferRemarks(e.target.value)}
                  placeholder="e.g. Route relief / customer relocation / leave cover"
                  className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl text-stone-800 font-medium focus:outline-none focus:border-emerald-600 shadow-xs"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#cde0d3]">
                <button
                  type="button"
                  onClick={() => setIsTransferModalOpen(false)}
                  className="px-3 py-2 border border-[#cde0d3] rounded-xl text-stone-700 font-bold hover:bg-[#edf5ef] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={bulkTransferMutation.isPending || !transferStaffId}
                  onClick={async () => {
                    const targetStaff =
                      transferStaffId === 'MANAGER'
                        ? 'Branch Manager'
                        : (staffUsers.find((st: any) => String(st._id) === String(transferStaffId))?.name || 'Selected Staff');
                    const ok = await uiConfirm({
                      title: 'Confirm Staff Transfer?',
                      subtitle: `${transferTargetLoanIds.length} loan(s) • ${transferType === 'TEMPORARY' ? '1-Time Temporary' : 'Permanent Until Changed'}`,
                      message: `Are you sure you want to transfer ${transferTargetLoanIds.length} selected loan(s) to ${targetStaff}?`,
                      details: transferRemarks.trim() ? `Note: ${transferRemarks.trim()}` : undefined,
                      tone: 'warning',
                      confirmLabel: `Yes, Transfer (${transferTargetLoanIds.length})`
                    });
                    if (!ok) return;
                    bulkTransferMutation.mutate({
                      loanIds: transferTargetLoanIds,
                      staffId: transferStaffId,
                      transferType,
                      remarks: transferRemarks
                    });
                  }}
                  className="px-4 py-2 bg-gradient-to-r from-[#1f6337] to-[#2d7d46] hover:from-emerald-600 hover:to-[#1f6337] text-white font-bold rounded-xl shadow-xs transition cursor-pointer disabled:opacity-50"
                >
                  {bulkTransferMutation.isPending ? 'Transferring...' : `Confirm Transfer (${transferTargetLoanIds.length})`}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Manager Formal Loan Creation Modal */}
      {isApplyModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
          <div className="formal-loan-modal bg-[#0d1d14] rounded-2xl max-w-4xl w-full p-6 space-y-5 shadow-2xl border border-emerald-800/60 max-h-[92vh] overflow-y-auto text-amber-50">
            {/* Header */}
            <div className="flex items-center justify-between border-b border-emerald-950/80 pb-3">
              <div>
                <h3 className="text-base font-black text-amber-100 flex items-center gap-2">
                  <HandCoins className="w-5 h-5 text-amber-400" />
                  <span>Manager Formal Loan Creation</span>
                </h3>
                <p className="text-[11px] text-stone-400 mt-0.5">
                  Complete loan structure with customizable week-by-week amortization schedule.
                </p>
              </div>
              <button
                onClick={() => setIsApplyModalOpen(false)}
                className="text-stone-400 hover:text-amber-200 text-xl font-bold p-1 cursor-pointer"
              >
                &times;
              </button>
            </div>

            {/* Standard Template Selector Bar */}
            <form onSubmit={handleManagerLoanSubmit} className="space-y-5 text-xs">
              {/* SECTION 1: Customer & Nominee Information */}
              <div className="space-y-3 p-4 bg-[#09150e] rounded-xl border border-emerald-950/60">
                <div className="border-b border-emerald-950/40 pb-2">
                  <span className="font-bold text-amber-300 text-xs flex items-center gap-1.5">
                    <User className="w-4 h-4 text-amber-400" />
                    <span>Customer &amp; Nominee Information</span>
                  </span>
                </div>

                {/* Search Existing / Old Customer */}
                <div>
                  <div className="relative">
                    <label className="block text-[10px] font-bold text-amber-400 uppercase tracking-wider mb-1">
                      Old Customer (or enter new customer below)
                    </label>
                    <div className="relative">
                      <Search className="w-4 h-4 text-amber-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        placeholder="Search existing customer (name, phone, area, cus id)..."
                        value={customerSearchTerm}
                        onChange={(e) => {
                          setCustomerSearchTerm(e.target.value);
                          setIsCustomerSearchOpen(true);
                        }}
                        onFocus={() => setIsCustomerSearchOpen(true)}
                        className="w-full bg-[#173122] border border-emerald-700/60 rounded-xl px-3 py-2 pl-9 pr-8 text-xs text-amber-100 placeholder-stone-500 focus:outline-none focus:border-emerald-400 shadow-inner font-semibold"
                      />
                      {customerSearchTerm && (
                        <button
                          type="button"
                          onClick={() => {
                            setCustomerSearchTerm('');
                            setIsCustomerSearchOpen(false);
                          }}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-stone-500 hover:text-amber-200 text-xs cursor-pointer"
                        >
                          &times;
                        </button>
                      )}
                    </div>

                    {/* Dropdown Results */}
                    {isCustomerSearchOpen && customerSearchTerm.trim().length > 0 && (
                      <div className="absolute left-0 right-0 mt-1 z-50 bg-[#173122] border border-amber-700/60 rounded-xl shadow-2xl max-h-56 overflow-y-auto divide-y divide-amber-950/60">
                        {filteredCustomers.length > 0 ? (
                          filteredCustomers.map((c: any) => (
                            <div
                              key={c._id}
                              onClick={() => handleCustomerSelect(c._id)}
                              className="p-2.5 hover:bg-amber-950/40 cursor-pointer flex items-center justify-between text-left transition"
                            >
                              <div>
                                <div className="flex items-center gap-2">
                                  <span className="font-bold text-amber-200 text-xs">{c.name}</span>
                                  <span className="font-mono text-[10px] bg-amber-950/80 text-amber-400 px-1.5 py-0.5 rounded border border-emerald-900/60" title={c.customerId}>
                                    {formatShortCustomerId(c.customerId)}
                                  </span>
                                </div>
                                <div className="text-[10px] text-stone-400 mt-0.5 flex items-center gap-2">
                                  <span>📞 {c.phone || 'No phone'}</span>
                                  <span>📍 {c.area || 'No area'}</span>
                                </div>
                              </div>
                              <span className="text-[11px] font-bold text-amber-400">Select &rarr;</span>
                            </div>
                          ))
                        ) : (
                          <div className="p-3 text-center text-[11px] text-stone-400">
                            No matching customers found
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                {/* Linked Existing Customer Indicator */}
                {managerLoanForm.customerId && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between p-2 rounded-lg bg-amber-950/40 border border-emerald-800/40 text-[11px]">
                      <span className="text-amber-300 font-semibold flex items-center gap-1.5">
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                        <span>Linked Existing Customer: <strong>{managerLoanForm.customerName}</strong> ({formatShortCustomerId(managerLoanForm.customCustomerId)}) - {managerLoanForm.area}</span>
                      </span>
                      <button
                        type="button"
                        onClick={handleClearSelectedCustomer}
                        className="text-[10px] text-amber-400 hover:text-amber-200 underline cursor-pointer font-bold"
                      >
                        Clear / New Customer
                      </button>
                    </div>
                    {effectiveNoReloanWarning && (
                      <div className="flex items-start gap-2 p-2.5 rounded-lg bg-rose-950/70 border border-rose-500/60 text-rose-200 text-[11px]">
                        <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                        <div>
                          <div className="font-black text-rose-300 uppercase tracking-wide">
                            Marked: Do Not Give Reloan
                          </div>
                          <div className="text-rose-200/90 mt-0.5">
                            {effectiveNoReloanWarning.reason ? `Reason: ${effectiveNoReloanWarning.reason}` : 'Flagged by management for no further reloan.'}
                            {effectiveNoReloanWarning.byName ? ` (By ${effectiveNoReloanWarning.byName})` : ''}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                  <div>
                    <label className="block text-[10px] font-bold text-amber-200 uppercase tracking-wider mb-1">
                      Customer ID
                    </label>
                    <input
                      type="text"
                      placeholder="e.g. CUST-0170"
                      value={effectiveCustomCustomerId}
                      onChange={(e) => setManagerLoanForm({ ...managerLoanForm, customCustomerId: e.target.value.toUpperCase() })}
                      className="w-full bg-[#173122] border border-emerald-950/80 rounded-xl px-3 py-2 text-xs text-amber-100 placeholder-stone-600 focus:outline-none focus:border-emerald-500 font-mono font-bold"
                    />
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-amber-200 uppercase tracking-wider mb-1">
                      Customer Name <span className="text-rose-400">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      placeholder="Full Name"
                      value={managerLoanForm.customerName}
                      onChange={(e) => setManagerLoanForm({ ...managerLoanForm, customerName: e.target.value })}
                      className="w-full bg-[#173122] border border-emerald-950/80 rounded-xl px-3 py-2 text-xs text-amber-100 placeholder-stone-600 focus:outline-none focus:border-emerald-500 font-semibold"
                    />
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-amber-200 uppercase tracking-wider mb-1">
                      Customer Phone No <span className="text-rose-400">*</span>
                    </label>
                    <input
                      type="tel"
                      inputMode="numeric"
                      required
                      minLength={10}
                      maxLength={10}
                      pattern="[0-9]{10}"
                      placeholder="10-digit mobile"
                      value={managerLoanForm.customerPhone}
                      onChange={(e) => {
                        const clean = sanitizePhoneInput(e.target.value);
                        setManagerLoanForm({ ...managerLoanForm, customerPhone: clean });
                        checkDuplicateKYC('phone', clean);
                      }}
                      className="w-full bg-[#173122] border border-emerald-950/80 rounded-xl px-3 py-2 text-xs text-amber-100 placeholder-stone-600 focus:outline-none focus:border-emerald-500"
                    />
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-amber-200 uppercase tracking-wider mb-1">
                      Area / Place <span className="text-rose-400">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      placeholder="e.g. Punjai Puliyampatti"
                      value={managerLoanForm.area}
                      onChange={(e) => setManagerLoanForm({ ...managerLoanForm, area: e.target.value })}
                      className="w-full bg-[#173122] border border-emerald-950/80 rounded-xl px-3 py-2 text-xs text-amber-100 placeholder-stone-600 focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
                  <div>
                    <label className="block text-[10px] font-bold text-amber-200 uppercase tracking-wider mb-1">
                      Relation (W/O / D/O)
                    </label>
                    <select
                      value={managerLoanForm.guardianRelation}
                      onChange={(e) => setManagerLoanForm({ ...managerLoanForm, guardianRelation: e.target.value as '' | 'W/O' | 'D/O' | 'S/O' | 'C/O' })}
                      className="w-full bg-[#173122] border border-emerald-950/80 rounded-xl px-3 py-2 text-xs text-amber-100 focus:outline-none focus:border-emerald-500"
                    >
                      {managerLoanForm.customerId && <option value="">— (Keep Unset)</option>}
                      <option value="W/O">W/O (Wife of / Husband)</option>
                      <option value="D/O">D/O (Daughter of / Father)</option>
                      <option value="S/O">S/O (Son of)</option>
                      <option value="C/O">C/O (Care of)</option>
                    </select>
                  </div>

                  <div>
                    <LocationInputField
                      dark
                      label="Customer Location (Lat, Lng)"
                      captureLabel="GPS"
                      value={managerLoanForm.location}
                      onChange={(val) => setManagerLoanForm({ ...managerLoanForm, location: val })}
                    />
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-amber-200 uppercase tracking-wider mb-1">
                      Husband / Father Name
                    </label>
                    <input
                      type="text"
                      placeholder="Enter husband / father name"
                      value={managerLoanForm.spouseName}
                      onChange={(e) => setManagerLoanForm({ ...managerLoanForm, spouseName: e.target.value })}
                      className="w-full bg-[#173122] border border-emerald-950/80 rounded-xl px-3 py-2 text-xs text-amber-100 placeholder-stone-600 focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
                  <div>
                    <label className="block text-[10px] font-bold text-amber-200 uppercase tracking-wider mb-1">
                      Nominee Name <span className="text-rose-400">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      placeholder="Enter nominee name"
                      value={managerLoanForm.nomineeName}
                      onChange={(e) => setManagerLoanForm({ ...managerLoanForm, nomineeName: e.target.value })}
                      className="w-full bg-[#173122] border border-emerald-950/80 rounded-xl px-3 py-2 text-xs text-amber-100 placeholder-stone-600 focus:outline-none focus:border-emerald-500"
                    />
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-amber-200 uppercase tracking-wider mb-1">
                      Nominee Relationship <span className="text-rose-400">*</span>
                    </label>
                    <select
                      required
                      value={managerLoanForm.nomineeRelationship}
                      onChange={(e) => setManagerLoanForm({ ...managerLoanForm, nomineeRelationship: e.target.value })}
                      className="w-full bg-[#173122] border border-emerald-950/80 rounded-xl px-3 py-2 text-xs text-amber-100 focus:outline-none focus:border-emerald-500"
                    >
                      <option value="Spouse">Spouse (Husband / Wife)</option>
                      <option value="Mother">Mother</option>
                      <option value="Father">Father</option>
                      <option value="Son">Son</option>
                      <option value="Daughter">Daughter</option>
                      <option value="Brother">Brother</option>
                      <option value="Sister">Sister</option>
                      <option value="Other">Other</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-amber-200 uppercase tracking-wider mb-1">
                      Nominee Phone No <span className="text-rose-400">*</span>
                    </label>
                    <input
                      type="tel"
                      inputMode="numeric"
                      required
                      minLength={10}
                      maxLength={10}
                      pattern="[0-9]{10}"
                      placeholder="10-digit mobile"
                      value={managerLoanForm.nomineePhone}
                      onChange={(e) => setManagerLoanForm({ ...managerLoanForm, nomineePhone: sanitizePhoneInput(e.target.value) })}
                      className="w-full bg-[#173122] border border-emerald-950/80 rounded-xl px-3 py-2 text-xs text-amber-100 placeholder-stone-600 focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                </div>

                {/* Verified KYC Documents (Pre-filled from Staff Enquiry Verification) */}
                <div className="pt-2 border-t border-emerald-950/40">
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <span className="text-[10px] font-bold text-amber-400 uppercase tracking-wider flex items-center gap-1.5">
                      <ShieldCheck className="w-3.5 h-3.5 text-amber-400" />
                      <span>Verified KYC Credentials (Smart Card, Aadhaar, Voter ID, PAN)</span>
                    </span>
                    <AadhaarUidaiLinkButton
                      aadhaar={managerLoanForm.aadharNumber}
                      phone={managerLoanForm.customerPhone}
                      dark
                    />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                    <div>
                      <label className="block text-[10px] font-bold text-amber-200 uppercase tracking-wider mb-1">
                        Smart Card Number (12 Chars)
                      </label>
                      <input
                        type="text"
                        maxLength={12}
                        placeholder="12-char Smart Card"
                        value={managerLoanForm.smartCardNumber}
                        onChange={(e) => {
                          const clean = sanitizeSmartCardInput(e.target.value);
                          setManagerLoanForm({ ...managerLoanForm, smartCardNumber: clean });
                          checkDuplicateKYC('smartCardNumber', clean);
                        }}
                        className="w-full bg-[#173122] border border-emerald-950/80 rounded-xl px-3 py-2 text-xs text-amber-100 placeholder-stone-600 focus:outline-none focus:border-emerald-500 font-mono font-bold uppercase"
                      />
                    </div>

                    <div>
                      <label className="block text-[10px] font-bold text-amber-200 uppercase tracking-wider mb-1">
                        Aadhaar Number (12 Digits) <span className="text-rose-400">*</span>
                      </label>
                      <input
                        type="text"
                        required
                        inputMode="numeric"
                        placeholder="12-digit Aadhaar"
                        value={managerLoanForm.aadharNumber}
                        onChange={(e) => {
                          const clean = sanitizeAadhaarInput(e.target.value);
                          setManagerLoanForm({ ...managerLoanForm, aadharNumber: clean });
                          checkDuplicateKYC('aadharNumber', clean);
                        }}
                        className="w-full bg-[#173122] border border-emerald-950/80 rounded-xl px-3 py-2 text-xs text-amber-100 placeholder-stone-600 focus:outline-none focus:border-emerald-500 font-mono font-bold"
                      />
                    </div>

                    <div>
                      <label className="block text-[10px] font-bold text-amber-200 uppercase tracking-wider mb-1">
                        Voter ID Number
                      </label>
                      <input
                        type="text"
                        placeholder="e.g. TN/12/345/678901"
                        value={managerLoanForm.voterIdNumber}
                        onChange={(e) => {
                          setManagerLoanForm({ ...managerLoanForm, voterIdNumber: e.target.value.toUpperCase() });
                        }}
                        className="w-full bg-[#173122] border border-emerald-950/80 rounded-xl px-3 py-2 text-xs text-amber-100 placeholder-stone-600 focus:outline-none focus:border-emerald-500 font-mono font-bold uppercase"
                      />
                    </div>

                    <div>
                      <label className="block text-[10px] font-bold text-amber-200 uppercase tracking-wider mb-1">
                        PAN Card Number (10 Chars)
                      </label>
                      <input
                        type="text"
                        maxLength={10}
                        placeholder="10-char PAN (e.g. ABCDE1234F)"
                        value={managerLoanForm.panNumber}
                        onChange={(e) => {
                          setManagerLoanForm({ ...managerLoanForm, panNumber: sanitizePanInput(e.target.value) });
                        }}
                        className="w-full bg-[#173122] border border-emerald-950/80 rounded-xl px-3 py-2 text-xs text-amber-100 placeholder-stone-600 focus:outline-none focus:border-emerald-500 font-mono font-bold uppercase"
                      />
                    </div>
                  </div>

                  {/* Real-time Duplicate Customer Alert Banner */}
                  {kycDuplicateWarning && (
                    <div className="mt-3 p-3 bg-rose-950/70 border-2 border-rose-500 rounded-xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-rose-200 text-xs shadow-lg shadow-rose-950/50 animate-pulse">
                      <div className="flex items-start gap-2.5">
                        <AlertTriangle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
                        <div>
                          <p className="font-black text-rose-300 text-sm tracking-wide">
                            ⚠️ EXISTING CUSTOMER DETECTED ({kycDuplicateWarning.field}: {kycDuplicateWarning.value})
                          </p>
                          <p className="text-xs text-rose-100 mt-0.5">
                            Already registered as: <strong>{kycDuplicateWarning.customer.name}</strong> (CUS ID: <strong title={kycDuplicateWarning.customer.customerId}>{formatShortCustomerId(kycDuplicateWarning.customer.customerId)}</strong> • Area: {kycDuplicateWarning.customer.area || 'N/A'} • Branch: {kycDuplicateWarning.customer.branchName || 'N/A'})
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleCustomerSelect(kycDuplicateWarning.customer)}
                          className="px-3 py-1.5 bg-gradient-to-r from-rose-600 to-amber-600 hover:from-rose-500 hover:to-amber-500 text-white font-black rounded-lg text-xs shadow-md transition cursor-pointer flex items-center gap-1.5"
                        >
                          <span>Autofill & Link Customer</span>
                          <Check className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setKycDuplicateWarning(null)}
                          className="px-2 py-1 bg-stone-800 hover:bg-stone-700 text-stone-300 rounded-lg text-[11px] cursor-pointer"
                        >
                          Dismiss
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* SECTION 2: Group Route & Schedule */}
              <div className="space-y-3 p-4 bg-[#09150e] rounded-xl border border-emerald-950/60">
                <div className="border-b border-emerald-950/40 pb-2">
                  <span className="font-bold text-amber-300 text-xs flex items-center gap-1.5">
                    <Calendar className="w-4 h-4 text-amber-400" />
                    <span>Group Route & Collection Day</span>
                  </span>
                </div>

                {/* Search Existing Group */}
                <div>
                  <div className="relative">
                    <label className="block text-[10px] font-bold text-amber-400 uppercase tracking-wider mb-1">
                      Search Existing Group (or enter new group below)
                    </label>
                    <div className="relative">
                      <input
                        type="text"
                        placeholder="Search by group number, name, area, or collection day..."
                        value={groupSearchTerm}
                        onChange={(e) => {
                          setGroupSearchTerm(e.target.value);
                          setIsGroupSearchOpen(true);
                        }}
                        onFocus={() => setIsGroupSearchOpen(true)}
                        className="w-full bg-[#173122] border border-amber-700/60 rounded-xl px-3 py-2 pl-9 text-xs text-amber-100 placeholder-stone-500 focus:outline-none focus:border-amber-400 shadow-inner font-semibold"
                      />
                      <Search className="w-4 h-4 text-amber-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      {groupSearchTerm && (
                        <button
                          type="button"
                          onClick={() => {
                            setGroupSearchTerm('');
                            setIsGroupSearchOpen(false);
                          }}
                          className="absolute right-2 top-1/2 -translate-y-1/2 text-stone-500 hover:text-amber-200 text-xs cursor-pointer"
                        >
                          &times;
                        </button>
                      )}
                    </div>

                    {/* Group Search Dropdown */}
                    {isGroupSearchOpen && groupSearchTerm.trim().length > 0 && (
                      <div className="absolute left-0 right-0 mt-1 z-50 bg-[#173122] border border-amber-700/60 rounded-xl shadow-2xl max-h-56 overflow-y-auto divide-y divide-amber-950/60">
                        {filteredGroups.length > 0 ? (
                          filteredGroups.map((g: any) => (
                            <div
                              key={g._id}
                              onClick={() => handleGroupSelect(g._id)}
                              className="p-2.5 hover:bg-amber-950/40 cursor-pointer flex items-center justify-between text-left transition"
                            >
                              <div>
                                <div className="flex items-center gap-2">
                                  <span className="font-bold text-amber-200 text-xs">{g.name}</span>
                                  <span className="font-mono text-[10px] bg-amber-950/80 text-amber-400 px-1.5 py-0.5 rounded border border-emerald-900/60">
                                    {formatShortGroupCode(g.groupCode) || g.groupCode}
                                  </span>
                                </div>
                                <div className="text-[10px] text-stone-400 mt-0.5 flex items-center gap-2">
                                  <span>📅 {g.collectionDay}</span>
                                  <span>📍 {g.area || 'No area specified'}</span>
                                  <span>👥 {g.totalMembers || 0} members</span>
                                </div>
                              </div>
                              <span className="text-[11px] font-bold text-amber-400">Select &rarr;</span>
                            </div>
                          ))
                        ) : (
                          <div className="p-3 text-center text-[11px] text-stone-400">
                            No matching groups found
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                {/* Linked Group Indicator */}
                {selectedGroupId && (
                  <div className="flex items-center justify-between p-2 rounded-lg bg-amber-950/40 border border-emerald-800/40 text-[11px]">
                    <span className="text-amber-300 font-semibold flex items-center gap-1.5">
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                      <span>Linked Existing Group: <strong>{managerLoanForm.groupName}</strong> ({formatShortGroupCode(managerLoanForm.groupNo) || managerLoanForm.groupNo}) • {managerLoanForm.collectionDay}</span>
                    </span>
                    <button
                      type="button"
                      onClick={handleClearSelectedGroup}
                      className="text-[10px] text-amber-400 hover:text-amber-200 underline cursor-pointer font-bold"
                    >
                      Clear / New Group
                    </button>
                  </div>
                )}

                {!selectedGroupId && (
                  <p className="text-[11px] text-amber-300/90 bg-amber-950/30 border border-emerald-800/40 rounded-lg px-2.5 py-1.5 font-medium">
                    When creating a new group, this first customer will automatically be assigned as the Group Head Person.
                  </p>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-[10px] font-bold text-amber-200 uppercase tracking-wider mb-1">
                      Group No <span className="text-rose-400">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      placeholder="e.g. GRP-97"
                      value={effectiveGroupNo}
                      onChange={(e) => setManagerLoanForm({ ...managerLoanForm, groupNo: e.target.value.toUpperCase() })}
                      className="w-full bg-[#173122] border border-emerald-950/80 rounded-xl px-3 py-2 text-xs text-amber-100 placeholder-stone-600 focus:outline-none focus:border-emerald-500 font-mono font-bold"
                    />
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-amber-200 uppercase tracking-wider mb-1">
                      Group Name <span className="text-rose-400">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      placeholder="e.g. GROUP - 97"
                      value={effectiveGroupName}
                      onChange={(e) => setManagerLoanForm({ ...managerLoanForm, groupName: e.target.value })}
                      className="w-full bg-[#173122] border border-emerald-950/80 rounded-xl px-3 py-2 text-xs text-amber-100 placeholder-stone-600 focus:outline-none focus:border-emerald-500 font-bold"
                    />
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-amber-200 uppercase tracking-wider mb-1">
                      Collection Day <span className="text-rose-400">*</span>
                    </label>
                    <select
                      value={managerLoanForm.collectionDay}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val === 'MONTHLY') {
                          handleFrequencyChange('MONTHLY');
                        } else if (managerLoanForm.frequency === 'MONTHLY') {
                          setManagerLoanForm(prev => ({ ...prev, collectionDay: val, frequency: 'WEEKLY' }));
                        } else {
                          setManagerLoanForm(prev => ({ ...prev, collectionDay: val }));
                        }
                      }}
                      className="w-full bg-[#173122] border border-emerald-950/80 rounded-xl px-3 py-2 text-xs text-amber-100 focus:outline-none focus:border-emerald-500 font-bold"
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
                </div>
              </div>

              {/* SECTION 3: Loan Identifiers & Parameters */}
              <div className="space-y-3 p-4 bg-[#09150e] rounded-xl border border-emerald-950/60">
                <div className="border-b border-emerald-950/40 pb-2">
                  <span className="font-bold text-amber-300 text-xs flex items-center gap-1.5">
                    <FileText className="w-4 h-4 text-amber-400" />
                    <span>Loan Classification, Frequency & Dates</span>
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                  <div>
                    <label className="block text-[10px] font-bold text-amber-200 uppercase tracking-wider mb-1">
                      Loan Cycle <span className="text-rose-400">*</span>
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={99}
                      required
                      placeholder="e.g. 1"
                      value={managerLoanForm.cycle || ''}
                      onChange={(e) => {
                        const raw = parseInt(e.target.value, 10);
                        setManagerLoanForm({ ...managerLoanForm, cycle: Number.isNaN(raw) ? 0 : raw });
                      }}
                      className="w-full bg-[#173122] border border-emerald-950/80 rounded-xl px-3 py-2 text-xs text-amber-100 placeholder-stone-600 focus:outline-none focus:border-emerald-500 font-mono font-bold"
                    />
                    {managerLoanForm.customerId && effectivePriorLoansCount !== null && (
                      <p className={`text-[10px] mt-1 font-semibold ${effectivePriorLoansCount > 0 ? 'text-emerald-400' : 'text-stone-400'}`}>
                        {effectivePriorLoansCount > 0
                          ? `Auto-detected ${effectivePriorLoansCount} prior loan${effectivePriorLoansCount === 1 ? '' : 's'} → Cycle ${effectivePriorLoansCount + 1}`
                          : 'New customer history → Cycle 1'}
                      </p>
                    )}
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-amber-200 uppercase tracking-wider mb-1">
                      Repayment Frequency <span className="text-rose-400">*</span>
                    </label>
                    <select
                      required
                      value={managerLoanForm.frequency}
                      onChange={(e) => handleFrequencyChange(e.target.value as any)}
                      className="w-full bg-[#173122] border border-emerald-950/80 rounded-xl px-3 py-2 text-xs text-amber-100 focus:outline-none focus:border-emerald-500 font-bold"
                    >
                      <option value="WEEKLY">WEEKLY</option>
                      <option value="MONTHLY">MONTHLY</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-amber-200 uppercase tracking-wider mb-1">
                      Loan Date <span className="text-rose-400">*</span>
                    </label>
                    <DateInputWithArrows
                      tone="dark"
                      required
                      value={managerLoanForm.loanDate}
                      onChange={(val) => {
                        const parsed = val ? new Date(`${val}T12:00:00Z`) : new Date();
                        setManagerLoanForm(prev => ({
                          ...prev,
                          loanDate: val,
                          year: !isNaN(parsed.getTime()) ? parsed.getUTCFullYear() : prev.year,
                          month: !isNaN(parsed.getTime()) ? parsed.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', month: 'long' }) : prev.month
                        }));
                      }}
                      className="w-full"
                    />
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-amber-200 uppercase tracking-wider mb-1">
                      First Installment Date <span className="text-rose-400">*</span>
                    </label>
                    <DateInputWithArrows
                      tone="dark"
                      required
                      value={effectiveFirstInstallmentDate}
                      onChange={(rawVal) => {
                        let nextVal = rawVal;
                        const isMonthlyMode = managerLoanForm.frequency === 'MONTHLY' || managerLoanForm.collectionDay === 'MONTHLY';
                        if (isMonthlyMode && /^\d{4}-\d{2}-\d{2}$/.test(nextVal)) {
                          const picked = new Date(`${nextVal}T12:00:00Z`);
                          if (!isNaN(picked.getTime()) && picked.getUTCDay() === 0) {
                            const orig = nextVal;
                            picked.setUTCDate(picked.getUTCDate() - 1);
                            nextVal = picked.toISOString().split('T')[0];
                            setManualSundayAdjustedNotice({ from: orig, to: nextVal });
                          } else {
                            setManualSundayAdjustedNotice(null);
                          }
                        } else {
                          setManualSundayAdjustedNotice(null);
                        }
                        setIsFirstDueDateManual(true);
                        setManagerLoanForm(prev => ({
                          ...prev,
                          firstInstallmentDate: nextVal
                        }));
                      }}
                      className="w-full"
                    />
                    <div className="flex items-center justify-between mt-1 text-[10px]">
                      <span className={isFirstDueDateManual ? 'text-amber-300 font-semibold' : 'text-stone-400'}>
                        {isFirstDueDateManual ? 'Custom first due date' : 'Auto from Loan Date & Schedule'}
                      </span>
                      {isFirstDueDateManual && (
                        <button
                          type="button"
                          onClick={() => {
                            setIsFirstDueDateManual(false);
                            setManualSundayAdjustedNotice(null);
                            setManagerLoanForm(prev => ({ ...prev, firstInstallmentDate: '' }));
                          }}
                          className="text-amber-400 hover:text-amber-200 underline font-bold cursor-pointer"
                        >
                          Reset Auto
                        </button>
                      )}
                    </div>
                    {((!isFirstDueDateManual && autoFirstInstallmentDetails.adjustedFromSunday && autoFirstInstallmentDetails.nominalSundayStr) || (isFirstDueDateManual && manualSundayAdjustedNotice)) && (
                      <div className="mt-1 text-[10px] font-bold text-emerald-300 bg-emerald-950/50 border border-emerald-700/50 rounded-lg px-2 py-1">
                        {isFirstDueDateManual && manualSundayAdjustedNotice
                          ? `Sunday (${manualSundayAdjustedNotice.from}) moved to Saturday (${manualSundayAdjustedNotice.to})`
                          : `Sunday (${autoFirstInstallmentDetails.nominalSundayStr}) automatically moved to Saturday (${autoFirstInstallmentDetails.dateStr})`}
                      </div>
                    )}
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-amber-200 uppercase tracking-wider mb-1">
                      Disbursement Year <span className="text-rose-400">*</span>
                    </label>
                    <input
                      type="number"
                      required
                      min={2000}
                      max={2100}
                      value={managerLoanForm.year}
                      onChange={(e) => setManagerLoanForm({ ...managerLoanForm, year: parseInt(e.target.value) || 2026 })}
                      className="w-full bg-[#173122] border border-emerald-950/80 rounded-xl px-3 py-2 text-xs text-amber-100 focus:outline-none font-bold"
                    />
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-amber-200 uppercase tracking-wider mb-1">
                      Disbursement Month <span className="text-rose-400">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      placeholder="e.g. November"
                      value={managerLoanForm.month}
                      onChange={(e) => setManagerLoanForm({ ...managerLoanForm, month: e.target.value })}
                      className="w-full bg-[#173122] border border-emerald-950/80 rounded-xl px-3 py-2 text-xs text-amber-100 focus:outline-none font-bold"
                    />
                  </div>
                </div>

                {/* Monthly Collection Due Scheduling Configuration Bar */}
                {managerLoanForm.frequency === 'MONTHLY' && (
                  <div className="mt-3 p-3 bg-amber-950/40 border border-amber-600/50 rounded-xl space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-emerald-950/60 pb-2">
                      <span className="font-bold text-amber-300 text-xs flex items-center gap-1.5">
                        <Calendar className="w-4 h-4 text-amber-400" />
                        <span>Monthly Collection Due Scheduling Configuration</span>
                      </span>
                      <span className="text-[10px] text-amber-200/90 bg-amber-900/50 px-2.5 py-0.5 rounded-full border border-amber-700/60 font-mono font-bold">
                        {managerLoanForm.monthlyScheduleType === 'DATE_OF_MONTH'
                          ? `Due on ${getDayOrdinal(managerLoanForm.monthlyDayOfMonth)} of each month`
                          : `Due on ${['1st', '2nd', '3rd', '4th', '5th'][managerLoanForm.monthlyWeekOrdinal - 1] || '2nd'} ${managerLoanForm.monthlyWeekday} of each month`}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-[10px] font-bold text-amber-200 uppercase tracking-wider mb-1">
                          Scheduling Mode
                        </label>
                        <select
                          value={managerLoanForm.monthlyScheduleType}
                          onChange={(e) => setManagerLoanForm({ ...managerLoanForm, monthlyScheduleType: e.target.value as any })}
                          className="w-full bg-[#173122] border border-emerald-950/80 rounded-xl px-3 py-2 text-xs text-amber-100 focus:outline-none focus:border-emerald-500 font-bold"
                        >
                          <option value="DATE_OF_MONTH">Particular Date of the Month (Common)</option>
                          <option value="DAY_OF_WEEK_PATTERN">Day with Count of Week (e.g. 2nd Friday)</option>
                        </select>
                      </div>

                      {managerLoanForm.monthlyScheduleType === 'DATE_OF_MONTH' ? (
                        <div className="sm:col-span-2">
                          <label className="block text-[10px] font-bold text-amber-200 uppercase tracking-wider mb-1">
                            Due Date of Month (1 - 31)
                          </label>
                          <div className="flex items-center gap-2">
                            <input
                              type="number"
                              min="1"
                              max="31"
                              value={managerLoanForm.monthlyDayOfMonth || ''}
                              onChange={(e) => {
                                const v = parseInt(e.target.value, 10);
                                setManagerLoanForm({ ...managerLoanForm, monthlyDayOfMonth: Number.isNaN(v) ? 0 : Math.min(31, v) });
                              }}
                              onBlur={() => setManagerLoanForm(prev => ({ ...prev, monthlyDayOfMonth: Math.min(31, Math.max(1, prev.monthlyDayOfMonth || 1)) }))}
                              className="w-20 bg-[#173122] border border-emerald-950/80 rounded-xl px-3 py-2 text-xs text-amber-200 font-black text-center focus:outline-none focus:border-emerald-500 font-mono"
                            />
                            <span className="text-[11px] text-stone-300">
                              Monthly installment falls on the <strong>{getDayOrdinal(managerLoanForm.monthlyDayOfMonth)}</strong> of every calendar month (automatically moved to previous Saturday if it falls on Sunday).
                            </span>
                          </div>
                        </div>
                      ) : (
                        <>
                          <div>
                            <label className="block text-[10px] font-bold text-amber-200 uppercase tracking-wider mb-1">
                              Week Count (Ordinal)
                            </label>
                            <select
                              value={managerLoanForm.monthlyWeekOrdinal}
                              onChange={(e) => setManagerLoanForm({ ...managerLoanForm, monthlyWeekOrdinal: parseInt(e.target.value) || 1 })}
                              className="w-full bg-[#173122] border border-emerald-950/80 rounded-xl px-3 py-2 text-xs text-amber-100 focus:outline-none focus:border-emerald-500 font-bold"
                            >
                              <option value="1">1st Week</option>
                              <option value="2">2nd Week</option>
                              <option value="3">3rd Week</option>
                              <option value="4">4th Week</option>
                              <option value="5">5th / Last Week</option>
                            </select>
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold text-amber-200 uppercase tracking-wider mb-1">
                              Collection Day
                            </label>
                            <select
                              value={managerLoanForm.monthlyWeekday}
                              onChange={(e) => setManagerLoanForm({ ...managerLoanForm, monthlyWeekday: e.target.value })}
                              className="w-full bg-[#173122] border border-emerald-950/80 rounded-xl px-3 py-2 text-xs text-amber-100 focus:outline-none focus:border-emerald-500 font-bold"
                            >
                              <option value="MONDAY">MONDAY</option>
                              <option value="TUESDAY">TUESDAY</option>
                              <option value="WEDNESDAY">WEDNESDAY</option>
                              <option value="THURSDAY">THURSDAY</option>
                              <option value="FRIDAY">FRIDAY</option>
                              <option value="SATURDAY">SATURDAY</option>
                            </select>
                          </div>
                        </>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Configured Loan Tiers (Positioned under Loan Classification, Frequency & Dates) */}
              <div className="bg-[#09150e] p-3.5 rounded-xl border border-emerald-950/70 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-bold text-amber-400 uppercase tracking-wider flex items-center gap-1.5">
                    <Layers className="w-3.5 h-3.5" />
                    <span>Configured Loan Tiers</span>
                  </span>
                  <Link to="/loan-tiers" target="_blank" className="text-[10px] text-amber-300 hover:text-amber-200 hover:underline flex items-center gap-1 font-bold">
                    <span>Manage Tiers & Slabs</span>
                    <ArrowUpRight className="w-3 h-3" />
                  </Link>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {presets
                    .filter(p => p.isActive !== false && (managerLoanForm.frequency === 'MONTHLY' ? p.frequency === 'MONTHLY' : p.frequency !== 'MONTHLY'))
                    .map((p) => (
                      <button
                        key={p.code}
                        type="button"
                        onClick={() => handleSelectPreset(p.code)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                          managerLoanForm.selectedPresetCode === p.code
                            ? 'bg-gradient-to-r from-[#1f6337] to-[#2d7d46] text-white shadow-md font-black'
                            : 'bg-[#173122] text-stone-300 hover:text-amber-200 border border-emerald-950/60'
                        }`}
                      >
                        {p.name.replace(' Loan', '').replace('Regular', '')}
                      </button>
                    ))}
                  <button
                    type="button"
                    onClick={() => handleSelectPreset('CUSTOM')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                      managerLoanForm.selectedPresetCode === 'CUSTOM'
                        ? 'bg-gradient-to-r from-[#1f6337] to-[#2d7d46] text-white shadow-md font-black'
                        : 'bg-[#173122] text-stone-300 hover:text-amber-200 border border-emerald-950/60'
                    }`}
                  >
                    Custom
                  </button>
                </div>
              </div>

              {/* SECTION 4: Financial Details */}
              <div className="space-y-3 p-4 bg-[#09150e] rounded-xl border border-emerald-950/60">
                <div className="border-b border-emerald-950/40 pb-2">
                  <span className="font-bold text-amber-300 text-xs flex items-center gap-1.5">
                    <IndianRupee className="w-4 h-4 text-amber-400" />
                    <span>Financial Terms, Interest & Charges</span>
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div>
                    <label className="block text-[10px] font-bold text-amber-200 uppercase tracking-wider mb-1">
                      Loan Amount <span className="text-rose-400">*</span>
                    </label>
                    <input
                      type="number"
                      required
                      min="1"
                      value={numInputValue(managerLoanForm.loanAmount)}
                      placeholder="0"
                      onChange={(e) => {
                        const amt = parseNumInput(e, 'float', 0);
                        setManagerLoanForm({ ...managerLoanForm, loanAmount: amt });
                        syncSingleSlabFromForm(amt, managerLoanForm.interest, managerLoanForm.savingsAmount, managerLoanForm.noOfWeeks);
                      }}
                      className="w-full bg-[#173122] border border-emerald-950/80 rounded-xl px-3 py-2 text-xs text-amber-300 font-black text-sm focus:outline-none focus:border-emerald-500"
                    />
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-amber-200 uppercase tracking-wider mb-1">
                      Interest Amount <span className="text-rose-400">*</span>
                    </label>
                    <input
                      type="number"
                      required
                      min="0"
                      value={numInputValue(managerLoanForm.interest)}
                      placeholder="0"
                      onChange={(e) => {
                        const intr = parseNumInput(e, 'float', 0);
                        setManagerLoanForm({ ...managerLoanForm, interest: intr });
                        syncSingleSlabFromForm(managerLoanForm.loanAmount, intr, managerLoanForm.savingsAmount, managerLoanForm.noOfWeeks);
                      }}
                      className="w-full bg-[#173122] border border-emerald-950/80 rounded-xl px-3 py-2 text-xs text-amber-100 font-bold focus:outline-none focus:border-emerald-500"
                    />
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-amber-200 uppercase tracking-wider mb-1">
                      Document Charges <span className="text-rose-400">*</span>
                    </label>
                    <input
                      type="number"
                      required
                      min="0"
                      value={numInputValue(managerLoanForm.documentCharge)}
                      placeholder="0"
                      onChange={(e) => setManagerLoanForm({ ...managerLoanForm, documentCharge: parseNumInput(e, 'float', 0) })}
                      className="w-full bg-[#173122] border border-emerald-950/80 rounded-xl px-3 py-2 text-xs text-amber-100 font-bold focus:outline-none focus:border-emerald-500"
                    />
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-amber-200 uppercase tracking-wider mb-1">
                      {managerLoanForm.frequency === 'MONTHLY' ? 'No of Months' : 'No of Weeks'} <span className="text-rose-400">*</span>
                    </label>
                    <input
                      type="number"
                      required
                      min="1"
                      max={managerLoanForm.frequency === 'MONTHLY' ? 60 : 104}
                      value={managerLoanForm.noOfWeeks || ''}
                      onChange={(e) => {
                        const raw = parseInt(e.target.value, 10);
                        const wks = Number.isNaN(raw) ? 0 : raw;
                        setManagerLoanForm(prev => ({
                          ...prev,
                          noOfWeeks: wks
                        }));
                        syncSingleSlabFromForm(managerLoanForm.loanAmount, managerLoanForm.interest, managerLoanForm.savingsAmount, wks);
                      }}
                      className="w-full bg-[#173122] border border-emerald-950/80 rounded-xl px-3 py-2 text-xs text-amber-100 font-black focus:outline-none focus:border-emerald-500"
                    />
                  </div>
                </div>
              </div>

              {/* SECTION 5: Weeks Amount Split (Customizable Column-wise Amortization Table) */}
              <div className="space-y-3 p-4 bg-[#09150e] rounded-xl border border-emerald-950/60">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-emerald-950/40 pb-2">
                  <div>
                    <span className="font-bold text-amber-300 text-xs flex items-center gap-1.5">
                      <Calculator className="w-4 h-4 text-amber-400" />
                      <span>{managerLoanForm.frequency === 'MONTHLY' ? 'Months Amount Split (Amortization Schedule)' : 'Weeks Amount Split (Amortization Schedule)'}</span>
                    </span>
                    <p className="text-[10px] text-stone-400 mt-0.5">
                      {managerLoanForm.frequency === 'MONTHLY'
                        ? 'Prefixed month slabs (e.g. Month 1 to 12). Typing any slab amount updates all months in that range automatically.'
                        : 'Prefixed week slabs (e.g. Weeks 1 to 10). Typing any slab amount updates all weeks in that range automatically.'}
                    </p>
                  </div>

                  {/* Financial Comparison Summary */}
                  <div className="flex flex-wrap items-center gap-3 bg-[#173122] px-3 py-1.5 rounded-lg border border-emerald-950/80 text-[11px]">
                    <div>
                      <span className="text-stone-400">Split Sum: </span>
                      <strong className="text-amber-300 font-bold font-mono">
                        ₹{slabs.reduce((acc, curr) => acc + (Math.max(1, curr.toWeek - curr.fromWeek + 1) * (parseFloat(String(curr.total)) || 0)), 0).toLocaleString('en-IN')}
                      </strong>
                    </div>
                    <div>
                      <span className="text-stone-400">Target Total: </span>
                      <strong className="text-amber-100 font-bold font-mono">
                        ₹{((parseFloat(String(managerLoanForm.loanAmount)) || 0) + (parseFloat(String(managerLoanForm.interest)) || 0) + (parseFloat(String(managerLoanForm.savingsAmount)) || 0)).toLocaleString('en-IN')}
                      </strong>
                    </div>
                    {slabs.reduce((acc, curr) => acc + (Math.max(1, curr.toWeek - curr.fromWeek + 1) * (parseFloat(String(curr.total)) || 0)), 0) === ((parseFloat(String(managerLoanForm.loanAmount)) || 0) + (parseFloat(String(managerLoanForm.interest)) || 0) + (parseFloat(String(managerLoanForm.savingsAmount)) || 0)) ? (
                      <span className="text-[10px] font-bold text-emerald-400 bg-emerald-950/60 px-2 py-0.5 rounded border border-emerald-800/40 flex items-center gap-1">
                        <Check className="w-3 h-3 text-emerald-400" /> Exact Match ✓
                      </span>
                    ) : (
                      <span className="text-[10px] font-bold text-amber-400 bg-amber-950/60 px-2 py-0.5 rounded border border-emerald-800/40">
                        Diff: ₹{Math.abs(slabs.reduce((acc, curr) => acc + (Math.max(1, curr.toWeek - curr.fromWeek + 1) * (parseFloat(String(curr.total)) || 0)), 0) - ((parseFloat(String(managerLoanForm.loanAmount)) || 0) + (parseFloat(String(managerLoanForm.interest)) || 0) + (parseFloat(String(managerLoanForm.savingsAmount)) || 0))).toLocaleString('en-IN')}
                      </span>
                    )}
                  </div>
                </div>

                {/* Column-wise Slabs Table */}
                <div className="overflow-x-auto rounded-xl border border-emerald-950/70 bg-[#112419]">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="bg-[#173122] text-[10px] font-bold text-amber-300 uppercase tracking-wider border-b border-emerald-950/80">
                        <th className="py-2.5 px-3">{managerLoanForm.frequency === 'MONTHLY' ? 'Month Range' : 'Week Range'}</th>
                        <th className="py-2.5 px-2 text-center">{managerLoanForm.frequency === 'MONTHLY' ? 'Months' : 'Weeks'}</th>
                        <th className="py-2.5 px-2 text-right">{managerLoanForm.frequency === 'MONTHLY' ? 'Principal (₹/mo)' : 'Principal (₹/wk)'}</th>
                        <th className="py-2.5 px-2 text-right">{managerLoanForm.frequency === 'MONTHLY' ? 'Interest (₹/mo)' : 'Interest (₹/wk)'}</th>
                        <th className="py-2.5 px-2 text-right">{managerLoanForm.frequency === 'MONTHLY' ? 'Savings (₹/mo)' : 'Savings (₹/wk)'}</th>
                        <th className="py-2.5 px-2 text-right">{managerLoanForm.frequency === 'MONTHLY' ? 'Monthly Due (₹/mo)' : 'Weekly Due (₹/wk)'}</th>
                        <th className="py-2.5 px-3 text-right">Range Total (₹)</th>
                        <th className="py-2.5 px-2 text-center">Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {slabs.map((slab, idx) => {
                        const weeksCount = Math.max(1, slab.toWeek - slab.fromWeek + 1);
                        const rangeTotal = weeksCount * slab.total;
                        return (
                          <tr key={idx} className="hover:bg-amber-950/20 transition">
                            <td className="py-2 px-3 font-semibold text-amber-200">
                              <div className="flex items-center gap-1 font-mono text-xs">
                                <span>{managerLoanForm.frequency === 'MONTHLY' ? 'Month' : 'Week'}</span>
                                <input
                                  type="number"
                                  min="1"
                                  value={numInputValue(slab.fromWeek)}
                                  placeholder="1"
                                  onChange={(e) => handleSlabChange(idx, 'fromWeek', parseNumInput(e, 'int', 1))}
                                  className="w-12 bg-[#173122] border border-emerald-950/80 rounded px-1 py-0.5 text-center text-xs font-bold text-amber-100 focus:outline-none focus:border-emerald-500"
                                />
                                <span>to</span>
                                <input
                                  type="number"
                                  min={slab.fromWeek}
                                  value={numInputValue(slab.toWeek)}
                                  placeholder="1"
                                  onChange={(e) => handleSlabChange(idx, 'toWeek', parseNumInput(e, 'int', slab.fromWeek))}
                                  className="w-12 bg-[#173122] border border-emerald-950/80 rounded px-1 py-0.5 text-center text-xs font-bold text-amber-100 focus:outline-none focus:border-emerald-500"
                                />
                              </div>
                            </td>
                            <td className="py-2 px-2 text-center font-mono text-stone-300">
                              {weeksCount} {managerLoanForm.frequency === 'MONTHLY' ? 'mos' : 'wks'}
                            </td>
                            <td className="py-2 px-2 text-right">
                              <input
                                type="number"
                                value={numInputValue(slab.principal)}
                                placeholder="0"
                                onChange={(e) => handleSlabChange(idx, 'principal', parseNumInput(e, 'float', 0))}
                                className="w-20 bg-[#173122] border border-emerald-950/80 rounded px-2 py-1 text-right text-xs font-mono font-bold text-amber-100 focus:outline-none focus:border-emerald-500"
                              />
                            </td>
                            <td className="py-2 px-2 text-right">
                              <input
                                type="number"
                                value={numInputValue(slab.interest)}
                                placeholder="0"
                                onChange={(e) => handleSlabChange(idx, 'interest', parseNumInput(e, 'float', 0))}
                                className="w-18 bg-[#173122] border border-emerald-950/80 rounded px-2 py-1 text-right text-xs font-mono font-bold text-amber-100 focus:outline-none focus:border-emerald-500"
                              />
                            </td>
                            <td className="py-2 px-2 text-right">
                              <input
                                type="number"
                                value={numInputValue(slab.savings)}
                                placeholder="0"
                                onChange={(e) => handleSlabChange(idx, 'savings', parseNumInput(e, 'float', 0))}
                                className="w-18 bg-[#173122] border border-emerald-950/80 rounded px-2 py-1 text-right text-xs font-mono font-bold text-amber-100 focus:outline-none focus:border-emerald-500"
                              />
                            </td>
                            <td className="py-2 px-2 text-right">
                              <input
                                type="number"
                                value={numInputValue(slab.total)}
                                placeholder="0"
                                onChange={(e) => handleSlabChange(idx, 'total', parseNumInput(e, 'float', 0))}
                                className="w-20 bg-[#09150e] border border-amber-600/70 rounded px-2 py-1 text-right text-xs font-mono font-black text-amber-300 focus:outline-none focus:border-amber-400"
                              />
                            </td>
                            <td className="py-2 px-3 text-right font-mono font-bold text-amber-200">
                              ₹{rangeTotal.toLocaleString('en-IN')}
                            </td>
                            <td className="py-2 px-2 text-center">
                              {slabs.length > 1 && (
                                <button
                                  type="button"
                                  onClick={() => handleRemoveSlab(idx)}
                                  className="text-stone-500 hover:text-rose-400 p-1 cursor-pointer transition"
                                  title="Remove slab"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                    <tfoot>
                      <tr className="bg-[#173122] border-t-2 border-emerald-800/80 font-bold text-xs text-amber-200">
                        <td className="py-2.5 px-3 uppercase tracking-wider text-amber-400">Total</td>
                        <td className="py-2.5 px-2 text-center font-mono">
                          {slabs.reduce((sum, s) => sum + Math.max(1, s.toWeek - s.fromWeek + 1), 0)} {managerLoanForm.frequency === 'MONTHLY' ? 'mos' : 'wks'}
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono">
                          ₹{slabs.reduce((sum, s) => sum + (s.principal * Math.max(1, s.toWeek - s.fromWeek + 1)), 0).toLocaleString('en-IN')}
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono">
                          ₹{slabs.reduce((sum, s) => sum + (s.interest * Math.max(1, s.toWeek - s.fromWeek + 1)), 0).toLocaleString('en-IN')}
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono">
                          ₹{slabs.reduce((sum, s) => sum + (s.savings * Math.max(1, s.toWeek - s.fromWeek + 1)), 0).toLocaleString('en-IN')}
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono text-amber-300 font-black">
                          -
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono font-black text-amber-300 text-sm">
                          ₹{slabs.reduce((sum, s) => sum + (Math.max(1, s.toWeek - s.fromWeek + 1) * s.total), 0).toLocaleString('en-IN')}
                        </td>
                        <td className="py-2.5 px-2 text-center"></td>
                      </tr>
                    </tfoot>
                  </table>
                </div>

                <div className="flex items-center justify-between pt-1">
                  <button
                    type="button"
                    onClick={handleAddSlab}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-[#173122] hover:bg-amber-950/60 text-amber-300 border border-emerald-950/80 transition cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add Slab Range</span>
                  </button>
                  <span className="text-[10px] text-stone-400 font-medium">
                    Total tenure: {managerLoanForm.noOfWeeks} {managerLoanForm.frequency === 'MONTHLY' ? 'months' : 'weeks'} • Installments will be automatically expanded for collection ledger.
                  </span>
                </div>
              </div>

              {/* Action Buttons */}
              <div className="flex items-center justify-between pt-3 border-t border-emerald-950/80">
                <button
                  type="button"
                  onClick={() => setIsApplyModalOpen(false)}
                  className="px-4 py-2.5 rounded-xl text-xs font-semibold text-stone-400 hover:text-amber-200 cursor-pointer"
                >
                  Cancel
                </button>

                <button
                  type="submit"
                  disabled={createManagerLoanMutation.isPending}
                  className="px-6 py-2.5 bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] hover:brightness-110 text-white font-black rounded-xl text-xs shadow-lg shadow-emerald-950/40 transition cursor-pointer disabled:opacity-50 flex items-center gap-2"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>
                    {createManagerLoanMutation.isPending
                      ? 'Creating Loan in Database...'
                      : 'Create Formal Loan & Disburse'}
                  </span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Edit Loan Modal (Manager & Admin - All Fields) */}
      {editingLoan && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/70 p-4 overflow-y-auto">
          <div className="bg-[#ffffff] rounded-2xl max-w-2xl w-full p-6 space-y-4 shadow-2xl border border-emerald-900/30 my-8 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-[#cde0d3] pb-3">
              <div>
                <h3 className="text-base font-black text-stone-900 flex items-center gap-2">
                  <Edit3 className="w-5 h-5 text-amber-700" />
                  <span title={editingLoan.loanNumber}>Edit Loan Account: {formatShortLoanNumber(editingLoan.loanNumber)}</span>
                </h3>
                <p className="text-xs text-stone-500 font-medium mt-0.5">
                  Update financial amounts, ledger totals, customer contact, route schedule, and assigned staff collector.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingLoan(null)}
                className="p-1.5 rounded-lg text-stone-400 hover:text-stone-700 hover:bg-[#edf5ef] transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {editLoanError && (
              <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 p-2.5 rounded-xl font-medium">
                {editLoanError}
              </p>
            )}

            <form onSubmit={handleEditLoanSubmit} className="space-y-4 text-xs">
              {/* Section 1: Account & Schedule */}
              <div className="space-y-3">
                <h4 className="font-bold text-[#164b29] uppercase tracking-wider text-[11px] border-b border-[#dcebe0] pb-1">
                  1. Loan Identification & Routing
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                  <div className="sm:col-span-2">
                    <label className="block font-bold text-stone-800 mb-1">
                      Loan Account *
                      <span className="text-[10px] text-amber-700 ml-1 font-normal">(Embeds Customer ID)</span>
                    </label>
                    <input
                      type="text"
                      required
                      value={editLoanForm.loanNumber}
                      placeholder="e.g. LN-26-C0042"
                      onChange={(e) => {
                        const val = e.target.value.toUpperCase();
                        const match =
                          val.match(/(?:VIGO|ATH)-[A-Z0-9]+-CUST-\d+/i) ||
                          val.match(/CUST-\d+/i);
                        const shortCustMatch = !match ? val.match(/-C(\d+)(?:-|$)/i) : null;
                        const nextCustomerId = match
                          ? match[0].toUpperCase()
                          : (shortCustMatch ? `CUST-${shortCustMatch[1]}` : editLoanForm.customerId);
                        setEditLoanForm({
                          ...editLoanForm,
                          loanNumber: val,
                          customerId: nextCustomerId
                        });
                      }}
                      className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-mono font-bold text-stone-900 focus:outline-none focus:border-emerald-600"
                    />
                  </div>

                  <div>
                    <label className="block font-bold text-stone-800 mb-1">
                      Mapped Customer ID
                      <span className="text-[10px] text-stone-500 ml-1 font-normal">(Auto-sync)</span>
                    </label>
                    <input
                      type="text"
                      value={editLoanForm.customerId || ''}
                      onChange={(e) => {
                        const newCid = e.target.value.toUpperCase();
                        let updatedLoanNum = editLoanForm.loanNumber;
                        if (newCid && /(?:VIGO|ATH)-[A-Z]+-CUST-\d+/i.test(updatedLoanNum)) {
                          updatedLoanNum = updatedLoanNum.replace(/(?:VIGO|ATH)-[A-Z]+-CUST-\d+/i, newCid);
                        }
                        setEditLoanForm({
                          ...editLoanForm,
                          customerId: newCid,
                          loanNumber: updatedLoanNum
                        });
                      }}
                      placeholder="e.g. VIGO-PP-CUST-0341"
                      className="w-full px-3 py-2 bg-amber-50/50 border border-[#cde0d3] rounded-xl font-mono font-bold text-amber-950 focus:outline-none focus:border-emerald-600"
                    />
                  </div>

                  <div>
                    <label className="block font-bold text-stone-800 mb-1">Loan Status *</label>
                    <select
                      value={editLoanForm.status}
                      onChange={(e) => setEditLoanForm({ ...editLoanForm, status: e.target.value })}
                      className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900 focus:outline-none focus:border-emerald-600"
                    >
                      <option value="ACTIVE">ACTIVE</option>
                      <option value="LIVE_OD">PENDING</option>
                      <option value="CLOSED_OD">OVERDUE</option>
                      <option value="BAD_DEBT">BAD_DEBT</option>
                      <option value="CLOSED">CLOSED</option>
                      <option value="SETTLED">SETTLED</option>
                      <option value="DRAFT">DRAFT</option>
                      <option value="SUBMITTED">SUBMITTED</option>
                      <option value="PENDING_VERIFICATION">PENDING VERIFICATION</option>
                      <option value="VERIFIED">VERIFIED</option>
                      <option value="APPROVED">APPROVED</option>
                      <option value="REJECTED">REJECTED</option>
                    </select>
                  </div>

                  <div>
                    <label className="block font-bold text-stone-800 mb-1">Repayment Route Day *</label>
                    <select
                      value={editLoanForm.collectionDay}
                      onChange={(e) => {
                        const val = e.target.value;
                        setEditLoanForm({
                          ...editLoanForm,
                          collectionDay: val,
                          repaymentFrequency: val === 'MONTHLY' ? 'MONTHLY' : 'WEEKLY'
                        });
                      }}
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
                    <label className="block font-bold text-stone-800 mb-1">Frequency</label>
                    <select
                      value={editLoanForm.repaymentFrequency || 'WEEKLY'}
                      onChange={(e) => setEditLoanForm({ ...editLoanForm, repaymentFrequency: e.target.value })}
                      className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900 focus:outline-none focus:border-emerald-600"
                    >
                      <option value="WEEKLY">WEEKLY</option>
                      <option value="MONTHLY">MONTHLY</option>
                      <option value="DAILY">DAILY</option>
                    </select>
                  </div>

                  <div className="sm:col-span-2">
                    <label className="block font-bold text-stone-800 mb-1">Assigned Staff Collector</label>
                    <select
                      value={editLoanForm.assignedStaffName || ''}
                      onChange={(e) => setEditLoanForm({ ...editLoanForm, assignedStaffName: e.target.value })}
                      className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900 focus:outline-none focus:border-emerald-600"
                    >
                      <option value="">-- Unassigned --</option>
                      {editLoanForm.assignedStaffName && !(staffUsersData?.users || []).some((u: any) => u.name === editLoanForm.assignedStaffName) && (
                        <option value={editLoanForm.assignedStaffName}>{editLoanForm.assignedStaffName}</option>
                      )}
                      {(staffUsersData?.users || []).filter((u: any) => u.active !== false && u.status !== 'INACTIVE').map((u: any) => (
                        <option key={u._id} value={u.name}>{u.name}</option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block font-bold text-stone-800 dark:text-stone-100 mb-1">Loan Product Tier</label>
                    <select
                      value={editLoanForm.productType || ''}
                      onChange={(e) => {
                        const code = e.target.value;
                        const tier = presets.find((p: any) => p.code === code);
                        if (!tier) return;
                        const tp = Number(tier.principal || 0) + Number(tier.interestAmount || 0) + Number(tier.savingsAmount || 0);
                        setEditLoanForm({
                          ...editLoanForm,
                          productType: tier.code,
                          principal: Number(tier.principal || 0),
                          interestAmount: Number(tier.interestAmount || 0),
                          docCharges: Number(tier.docCharges || 0),
                          savingsAmount: Number(tier.savingsAmount || 0),
                          tenureWeeks: Number(tier.tenureWeeks || 0),
                          repaymentFrequency: (tier as any).frequency || editLoanForm.repaymentFrequency || 'WEEKLY',
                          totalPayable: tp,
                          outstandingTotal: Math.max(0, tp - Number(editLoanForm.totalPaid || 0))
                        });
                      }}
                      className="w-full px-3 py-2 bg-white dark:bg-[#173122] border border-[#cde0d3] dark:border-[#244733] rounded-xl font-bold text-stone-900 dark:text-stone-100 focus:outline-none focus:border-emerald-600"
                    >
                      {(!editLoanForm.productType || !presets.some((p: any) => p.code === editLoanForm.productType)) && (
                        <option value={editLoanForm.productType || ''}>
                          {editLoanForm.productType && editLoanForm.productType !== 'CUSTOM'
                            ? editLoanForm.productType
                            : `Current Plan (₹${(editLoanForm.principal || 0).toLocaleString('en-IN')})`}
                        </option>
                      )}
                      {presets.map((p: any) => (
                        <option key={p._id || p.code} value={p.code}>
                          ₹{Number(p.principal || 0).toLocaleString('en-IN')} • {p.tenureWeeks}{p.frequency === 'MONTHLY' ? 'M' : 'W'} ({p.name})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block font-bold text-stone-800 dark:text-stone-100 mb-1">Tenure ({isMonthlyLoan(editLoanForm) ? 'Months' : 'Weeks'})</label>
                    <input
                      type="text"
                      readOnly
                      value={`${editLoanForm.tenureWeeks || 0} ${isMonthlyLoan(editLoanForm) ? 'Months' : 'Weeks'}`}
                      className="w-full px-3 py-2 bg-stone-100 dark:bg-[#173122] border border-[#cde0d3] dark:border-[#244733] rounded-xl font-mono font-bold text-stone-700 dark:text-stone-200 cursor-not-allowed"
                    />
                  </div>

                  <div>
                    <label className="block font-bold text-stone-800 dark:text-stone-100 mb-1">Loan Cycle *</label>
                    <input
                      type="number"
                      required
                      min={1}
                      max={99}
                      value={numInputValue(editLoanForm.cycle)}
                      onChange={(e) => setEditLoanForm({ ...editLoanForm, cycle: Math.max(1, parseNumInput(e, 'int', 1) || 1) })}
                      className="w-full px-3 py-2 bg-white dark:bg-[#173122] border border-[#cde0d3] dark:border-[#244733] rounded-xl font-mono font-bold text-stone-900 dark:text-stone-100 focus:outline-none focus:border-emerald-600"
                    />
                  </div>
                </div>
              </div>

              {/* Section 2: Tier Financial Amounts & Read-Only Balance Totals */}
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#dcebe0] dark:border-[#244733] pb-1">
                  <h4 className="font-bold text-[#164b29] dark:text-[#ecc26a] uppercase tracking-wider text-[11px]">
                    2. Tier Financial Terms &amp; Ledger Totals (Read-Only)
                  </h4>
                  <span className="text-[10px] font-bold text-stone-500 dark:text-emerald-200/80">
                    {(editLoanForm.totalPaid || 0) > 0
                      ? 'Switching Tier updates schedule & preserves Total Paid'
                      : 'Select a Loan Product Tier above to change plan'}
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div className="p-2.5 bg-stone-100 dark:bg-[#173122] border border-[#cde0d3] dark:border-[#244733] rounded-xl">
                    <span className="block text-[10px] font-bold text-stone-500 dark:text-emerald-200/80 uppercase">Principal (₹)</span>
                    <span className="font-mono font-bold text-stone-800 dark:text-stone-100 text-sm">₹{Number(editLoanForm.principal || 0).toLocaleString('en-IN')}</span>
                  </div>

                  <div className="p-2.5 bg-stone-100 dark:bg-[#173122] border border-[#cde0d3] dark:border-[#244733] rounded-xl">
                    <span className="block text-[10px] font-bold text-stone-500 dark:text-emerald-200/80 uppercase">Interest Due (₹)</span>
                    <span className="font-mono font-bold text-stone-800 dark:text-stone-100 text-sm">₹{Number(editLoanForm.interestAmount || 0).toLocaleString('en-IN')}</span>
                  </div>

                  <div className="p-2.5 bg-stone-100 dark:bg-[#173122] border border-[#cde0d3] dark:border-[#244733] rounded-xl">
                    <span className="block text-[10px] font-bold text-stone-500 dark:text-emerald-200/80 uppercase">Doc Charges (₹)</span>
                    <span className="font-mono font-bold text-stone-800 dark:text-stone-100 text-sm">₹{Number(editLoanForm.docCharges || 0).toLocaleString('en-IN')}</span>
                  </div>

                  <div className="p-2.5 bg-stone-100 dark:bg-[#173122] border border-[#cde0d3] dark:border-[#244733] rounded-xl">
                    <span className="block text-[10px] font-bold text-stone-500 dark:text-emerald-200/80 uppercase">Savings Deposit (₹)</span>
                    <span className="font-mono font-bold text-stone-800 dark:text-stone-100 text-sm">₹{Number(editLoanForm.savingsAmount || 0).toLocaleString('en-IN')}</span>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="p-2.5 bg-[#f5faf6] dark:bg-[#173122] border border-[#cde0d3] dark:border-[#244733] rounded-xl">
                    <span className="block text-[10px] font-bold text-stone-500 dark:text-emerald-200/80 uppercase">Total Payable (Locked)</span>
                    <span className="font-mono font-black text-[#164b29] dark:text-[#ecc26a] text-sm">
                      ₹{(Number(editLoanForm.principal || 0) + Number(editLoanForm.interestAmount || 0) + Number(editLoanForm.savingsAmount || 0)).toLocaleString('en-IN')}
                    </span>
                  </div>

                  <div className="p-2.5 bg-emerald-50/70 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 rounded-xl">
                    <span className="block text-[10px] font-bold text-emerald-800 dark:text-emerald-300 uppercase">Total Paid So Far (Locked)</span>
                    <span className="font-mono font-black text-emerald-700 dark:text-emerald-400 text-sm">
                      ₹{Number(editLoanForm.totalPaid || 0).toLocaleString('en-IN')}
                    </span>
                  </div>

                  <div className="p-2.5 bg-rose-50/70 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 rounded-xl">
                    <span className="block text-[10px] font-bold text-rose-800 dark:text-rose-300 uppercase">Remaining Balance (Locked)</span>
                    <span className="font-mono font-black text-rose-800 dark:text-rose-400 text-sm">
                      ₹{Number(editLoanForm.outstandingTotal || 0).toLocaleString('en-IN')}
                    </span>
                  </div>
                </div>
              </div>

              {/* Section 3: Customer & Family Contact */}
              <div className="space-y-3">
                <h4 className="font-bold text-[#164b29] uppercase tracking-wider text-[11px] border-b border-[#dcebe0] pb-1">
                  3. Customer & Nominee Information
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block font-bold text-stone-800 mb-1">Customer Full Name</label>
                    <input
                      type="text"
                      value={editLoanForm.customerName}
                      onChange={(e) => setEditLoanForm({ ...editLoanForm, customerName: e.target.value })}
                      className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-bold text-stone-900 focus:outline-none focus:border-emerald-600"
                    />
                  </div>

                  <div>
                    <label className="block font-bold text-stone-800 mb-1">Customer Primary Phone</label>
                    <input
                      type="tel"
                      inputMode="numeric"
                      maxLength={10}
                      pattern="[0-9]{10}"
                      value={editLoanForm.customerPhone}
                      onChange={(e) => setEditLoanForm({ ...editLoanForm, customerPhone: sanitizePhoneInput(e.target.value) })}
                      placeholder="10-digit number"
                      className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-mono text-stone-900 focus:outline-none focus:border-emerald-600"
                    />
                  </div>

                  <div>
                    <label className="block font-bold text-stone-800 mb-1">Husband / Father Name</label>
                    <div className="flex gap-2">
                      <select
                        value={editLoanForm.guardianRelation}
                        onChange={(e) => setEditLoanForm({ ...editLoanForm, guardianRelation: e.target.value })}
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
                        value={editLoanForm.spouseName}
                        onChange={(e) => setEditLoanForm({ ...editLoanForm, spouseName: e.target.value })}
                        placeholder="Spouse / Father Name"
                        className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-medium text-stone-900 focus:outline-none focus:border-emerald-600"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block font-bold text-stone-800 mb-1">Nominee Name</label>
                    <input
                      type="text"
                      value={editLoanForm.nomineeName}
                      onChange={(e) => setEditLoanForm({ ...editLoanForm, nomineeName: e.target.value })}
                      placeholder="Nominee full name"
                      className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-medium text-stone-900 focus:outline-none focus:border-emerald-600"
                    />
                  </div>

                  <div>
                    <label className="block font-bold text-stone-800 mb-1">Nominee Phone</label>
                    <input
                      type="tel"
                      inputMode="numeric"
                      maxLength={10}
                      pattern="[0-9]{10}"
                      value={editLoanForm.nomineePhone}
                      onChange={(e) => setEditLoanForm({ ...editLoanForm, nomineePhone: sanitizePhoneInput(e.target.value) })}
                      placeholder="10-digit mobile"
                      className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-mono text-stone-900 focus:outline-none focus:border-emerald-600"
                    />
                  </div>

                  <div>
                    <label className="block font-bold text-stone-800 mb-1">Internal Notes & Remarks</label>
                    <input
                      type="text"
                      value={editLoanForm.notes}
                      onChange={(e) => setEditLoanForm({ ...editLoanForm, notes: e.target.value })}
                      placeholder="Any account notes..."
                      className="w-full px-3 py-2 bg-white border border-[#cde0d3] rounded-xl font-medium text-stone-900 focus:outline-none focus:border-emerald-600"
                    />
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-[#cde0d3]">
                <button
                  type="button"
                  onClick={() => setEditingLoan(null)}
                  className="px-4 py-2 border border-[#cde0d3] rounded-xl font-bold text-stone-700 hover:bg-[#edf5ef] transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={updateLoanMutation.isPending}
                  className="px-5 py-2 bg-gradient-to-r from-[#1f6337] via-emerald-600 to-[#2d7d46] hover:from-emerald-600 hover:to-[#1f6337] text-white font-bold rounded-xl shadow-md shadow-emerald-950/20 transition cursor-pointer disabled:opacity-50"
                >
                  {updateLoanMutation.isPending ? 'Saving...' : 'Save Loan Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Repayment Collections Quick Modal */}
      {viewingLoanCollectionsId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/70 p-4">
          <div className="bg-[#ffffff] rounded-2xl max-w-3xl w-full p-6 space-y-4 shadow-2xl border border-emerald-900/30 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-[#cde0d3] pb-3">
              <div>
                <h3 className="text-base font-black text-stone-900 flex items-center gap-2">
                  <CheckCircle2 className="w-5 h-5 text-emerald-700" />
                  <span>
                    Repayment Collections — Cycle {modalLoanData?.loan?.cycle || 1} ({modalLoanData?.payments?.length || 0})
                  </span>
                </h3>
                <p className="text-xs text-stone-500 font-medium mt-0.5">
                  <span title={modalLoanData?.loan?.loanNumber}>{formatShortLoanNumber(modalLoanData?.loan?.loanNumber)}</span> &bull; {modalLoanData?.loan?.customerId?.name || modalLoanData?.loan?.customerName}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setViewingLoanCollectionsId(null)}
                className="text-stone-400 hover:text-stone-700 p-1 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Loan Quick Summary */}
            {modalLoanData?.loan && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-[#edf5ef] p-3 rounded-xl border border-[#cde0d3] text-xs">
                <div>
                  <span className="text-[10px] text-stone-500 font-bold uppercase block">Principal</span>
                  <span className="font-black text-stone-900">₹{modalLoanData.loan.principal?.toLocaleString('en-IN')}</span>
                </div>
                <div>
                  <span className="text-[10px] text-stone-500 font-bold uppercase block">Total Payable</span>
                  <span className="font-black text-amber-900">₹{modalLoanData.loan.totalPayable?.toLocaleString('en-IN')}</span>
                </div>
                <div>
                  <span className="text-[10px] text-stone-500 font-bold uppercase block">Total Paid</span>
                  <span className="font-black text-emerald-700">₹{(modalLoanData.loan.totalPaid || 0).toLocaleString('en-IN')}</span>
                </div>
                <div>
                  <span className="text-[10px] text-stone-500 font-bold uppercase block">Balance</span>
                  <span className="font-black text-rose-600">₹{(modalLoanData.loan.outstandingTotal || 0).toLocaleString('en-IN')}</span>
                </div>
              </div>
            )}

            {/* Repayment Collections Table */}
            <div className="overflow-x-auto rounded-xl border border-[#cde0d3]">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#f2f8f4] text-[#164b29] font-bold uppercase tracking-wider border-b border-[#cde0d3]">
                  <tr>
                    <SortableTh label="Date & Time" sortKey="paymentDate" sortState={modalPaySort} onSort={toggleModalPaySort} className="py-2.5" defaultDir="desc" />
                    <SortableTh label="Amount Collected" sortKey="amount" sortState={modalPaySort} onSort={toggleModalPaySort} className="py-2.5" defaultDir="desc" />
                    <SortableTh label="Method" sortKey="paymentMethod" sortState={modalPaySort} onSort={toggleModalPaySort} className="py-2.5" />
                    <SortableTh label="Receipt #" sortKey="receiptNumber" sortState={modalPaySort} onSort={toggleModalPaySort} className="py-2.5" />
                    <SortableTh label="Collector" sortKey="collector" sortState={modalPaySort} onSort={toggleModalPaySort} className="py-2.5" />
                    <SortableTh label="Notes / Status" sortKey="remarks" sortState={modalPaySort} onSort={toggleModalPaySort} className="py-2.5" />
                  </tr>
                </thead>
                <tbody>
                  {isModalLoanLoading ? (
                    <tr>
                      <td colSpan={6} className="text-center py-8 text-stone-400">Loading repayment receipts...</td>
                    </tr>
                  ) : modalLoanData?.payments?.length > 0 ? (
                    sortRowsByKey(modalLoanData.payments, modalPaySort, {
                      paymentDate: (p: any) => p.paymentDate || p.createdAt || '',
                      amount: (p: any) => Number(p.amount || 0),
                      paymentMethod: (p: any) => p.paymentMethod || '',
                      receiptNumber: (p: any) => p.receiptNumber || '',
                      collector: (p: any) =>
                        p.collectorId?.name || p.collectorName || modalLoanData?.loan?.assignedStaffId?.name || modalLoanData?.loan?.assignedStaffName || modalLoanData?.loan?.groupId?.staffName || 'Branch Staff',
                      remarks: (p: any) => (p.isReversed ? 'REVERSED' : p.remarks || 'Regular Installment Repayment')
                    }).map((p: any) => (
                      <tr key={p._id} className="hover:bg-[#f2f8f4] transition">
                        <td className="px-4 py-2.5 text-stone-700 font-mono font-medium">
                          {new Date(p.paymentDate || p.createdAt).toLocaleString('en-IN', {
                            day: '2-digit',
                            month: 'short',
                            year: 'numeric'
                          })}
                        </td>
                        <td className="px-4 py-2.5 font-bold text-emerald-700">₹{p.amount?.toLocaleString('en-IN')}</td>
                        <td className="px-4 py-2.5">
                          <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-[#edf5ef] text-[#164b29] border border-[#cde0d3]">
                            {p.paymentMethod}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 font-mono text-stone-600 font-medium">{p.receiptNumber || '-'}</td>
                        <td className="px-4 py-2.5 text-stone-700 font-medium">
                          {p.collectorId?.name || p.collectorName || modalLoanData?.loan?.assignedStaffId?.name || modalLoanData?.loan?.assignedStaffName || modalLoanData?.loan?.groupId?.staffName || 'Branch Staff'}
                        </td>
                        <td className="px-4 py-2.5 text-stone-600 italic">
                          {p.isReversed ? (
                            <span className="text-rose-600 font-bold not-italic">REVERSED</span>
                          ) : (
                            p.remarks || 'Regular Installment Repayment'
                          )}
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan={6} className="text-center py-8 text-stone-400">
                        No collection receipts recorded for this loan yet
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            <div className="flex items-center justify-between pt-2 border-t border-[#cde0d3]">
              {modalLoanData?.loan && (
                <Link
                  to={`/loans/${modalLoanData.loan._id}`}
                  state={{ navContext: allVisibleNavContext }}
                  onClick={() => saveLoanNavContext(allVisibleNavContext)}
                  className="text-xs font-bold text-brand-600 hover:underline flex items-center gap-1"
                >
                  <span>Open Full Amortization Ledger & Manage Loan</span>
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </Link>
              )}
              <button
                type="button"
                onClick={() => setViewingLoanCollectionsId(null)}
                className="px-4 py-2 bg-stone-200 hover:bg-stone-300 text-stone-800 rounded-xl text-xs font-bold cursor-pointer transition ml-auto"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default Loans;
