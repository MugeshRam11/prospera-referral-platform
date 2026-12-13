import {
  UserSummary,
  LeadItem,
  ServiceItem,
  CommissionEntry,
  WithdrawalItem,
  BankAccountItem,
  KycDocumentItem,
  DashboardMetrics,
  LeadStatus,
  FullProfile,
  MyAgencyResponse,
  AgencyDetails,
  AdminOverviewMetrics,
  AdminRecentApplication,
  AdminAgentItem,
  AdminAgencyItem,
  AdminPendingKycItem,
  PaginationMeta,
  AdminUserItem,
  AdminUserDetails,
  AdminCoordinatorItem,
  AdminReferralPartnerItem,
  AdminDemoPersonaItem,
  AdminRecentAuditLog,
} from '../types';

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || '/api/v1';

// Token storage key
const TOKEN_KEY = 'prospera_corporate_session_token';
const USER_KEY = 'prospera_corporate_user';

export class ApiClient {
  private static meCache: { value: UserSummary; expiresAt: number } | null = null;
  private static meInFlight: Promise<UserSummary> | null = null;
  private static servicesCache: { value: ServiceItem[]; expiresAt: number } | null = null;
  private static servicesInFlight: Promise<ServiceItem[]> | null = null;

  public static invalidateSessionCache(): void {
    this.meCache = null;
    this.meInFlight = null;
  }

  public static invalidateServicesCache(): void {
    this.servicesCache = null;
    this.servicesInFlight = null;
  }

  public static getToken(): string | null {
    if (typeof window === 'undefined') return null;
    return localStorage.getItem(TOKEN_KEY);
  }

  public static setToken(token: string): void {
    if (typeof window === 'undefined') return;
    localStorage.setItem(TOKEN_KEY, token);
  }

  public static removeToken(): void {
    if (typeof window === 'undefined') return;
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    this.invalidateSessionCache();
  }

  public static getStoredUser(): UserSummary | null {
    if (typeof window === 'undefined') return null;
    const stored = localStorage.getItem(USER_KEY);
    if (!stored) return null;
    try {
      return JSON.parse(stored);
    } catch {
      return null;
    }
  }

  public static setStoredUser(user: UserSummary): void {
    if (typeof window === 'undefined') return;
    localStorage.setItem(USER_KEY, JSON.stringify(user));
  }

  // Core authenticated fetch request handler
  public static async request<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
    const token = this.getToken();
    const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;

    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...((options.headers as Record<string, string>) || {}),
    };

    if (!isFormData) {
      headers['Content-Type'] = 'application/json';
    }

    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    let response: Response;
    try {
      response = await fetch(`${API_BASE_URL}${endpoint}`, {
        ...options,
        headers,
      });
    } catch (networkErr: unknown) {
      if (process.env.NODE_ENV !== 'production') {
        console.error('[ApiClient] Network request failed:', endpoint, networkErr);
      }
      throw new Error('Unable to connect right now. Please check your internet connection and try again.');
    }

    let data: any = null;
    const contentType = response.headers.get('content-type');
    if (contentType && contentType.includes('application/json')) {
      try {
        data = await response.json();
      } catch {
        data = null;
      }
    }

    if (!response.ok) {
      if (response.status === 401) {
        // Expired or invalid session
        this.removeToken();
        const errMessage = data?.error?.message || 'Session expired or authentication required. Please sign in again.';
        throw new Error(errMessage);
      }
      if (response.status === 403) {
        const errMessage = data?.error?.message || 'Access denied. You do not have permission for this resource.';
        throw new Error(errMessage);
      }

      const message = data?.error?.message || `Request failed with HTTP status ${response.status}`;
      throw new Error(message);
    }

    return data?.data as T;
  }

  // ============================================================================
  // 1. AUTHENTICATION CONTRACT
  // ============================================================================

  public static async login(
    email: string,
    password: string,
    mfaCode?: string
  ): Promise<{ user: UserSummary; token: string }> {
    const data = await this.request<{ sessionToken: string; user: UserSummary }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password, mfaCode }),
    });

    if (!data || !data.sessionToken) {
      throw new Error('Authentication response did not return a valid session token.');
    }

    this.setToken(data.sessionToken);
    this.setStoredUser(data.user);
    return { user: data.user, token: data.sessionToken };
  }

  public static async register(data: {
    fullName: string;
    email: string;
    password: string;
    phone?: string;
    companyName?: string;
  }): Promise<{ message: string }> {
    return await this.request<{ message: string }>('/auth/register', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  public static async verifyOtp(
    email: string,
    code: string,
    purpose: string = 'SIGNUP_VERIFICATION'
  ): Promise<{ message: string }> {
    return await this.request<{ message: string }>('/auth/verify-otp', {
      method: 'POST',
      body: JSON.stringify({ email, code, purpose }),
    });
  }

  public static async getMe(forceRefresh = false): Promise<UserSummary> {
    const now = Date.now();
    if (!forceRefresh && this.meCache && this.meCache.expiresAt > now) {
      return this.meCache.value;
    }
    if (!forceRefresh && this.meInFlight) {
      return this.meInFlight;
    }

    const req = this.request<{ user: UserSummary; session: unknown } | UserSummary>('/auth/me')
      .then((res) => {
        const user: UserSummary = (res as any)?.user ? (res as any).user : (res as UserSummary);
        if (user) {
          this.setStoredUser(user);
          this.meCache = { value: user, expiresAt: Date.now() + 15_000 };
        }
        return user;
      })
      .finally(() => {
        this.meInFlight = null;
      });

    this.meInFlight = req;
    return req;
  }

  public static async logout(): Promise<void> {
    try {
      await this.request('/auth/logout', { method: 'POST' });
    } catch {
      // Ignore network errors during logout
    } finally {
      this.removeToken();
    }
  }

  // ============================================================================
  // 2. PROFILE & SETTINGS APIS
  // ============================================================================

  public static async getProfile(): Promise<FullProfile> {
    return await this.request<FullProfile>('/profile');
  }

  public static async updateProfile(data: {
    fullName?: string;
    phone?: string | null;
    whatsapp?: string | null;
    brn?: string | null;
    nationality?: string | null;
    companyName?: string | null;
  }): Promise<FullProfile> {
    return await this.request<FullProfile>('/profile', {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  }

  public static async uploadAvatar(file: File): Promise<{ avatarUrl: string; user: UserSummary }> {
    const formData = new FormData();
    formData.append('avatar', file);

    return await this.request<{ avatarUrl: string; user: UserSummary }>('/profile/avatar', {
      method: 'POST',
      body: formData,
    });
  }

  public static async requestAccountDeletion(): Promise<{ success: boolean; message: string }> {
    return await this.request<{ success: boolean; message: string }>('/profile/request-deletion', {
      method: 'POST',
    });
  }

  // ============================================================================
  // 3. AGENCY & ORGANIZATION APIS
  // ============================================================================

  public static async getMyAgency(): Promise<MyAgencyResponse> {
    return await this.request<MyAgencyResponse>('/agency/my-agency');
  }

  public static async registerAgency(data: {
    name: string;
    legalName: string;
    tradeLicenseNo: string;
    orn?: string | null;
    dedLicenseNo?: string | null;
    email: string;
    phone: string;
    address?: string | null;
    poBox?: string | null;
  }): Promise<AgencyDetails> {
    return await this.request<AgencyDetails>('/agency/register', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  public static async updateAgency(
    agencyId: string,
    data: Partial<{
      name: string;
      legalName: string;
      tradeLicenseNo: string;
      orn?: string | null;
      dedLicenseNo?: string | null;
      email: string;
      phone: string;
      address?: string | null;
      poBox?: string | null;
    }>
  ): Promise<AgencyDetails> {
    return await this.request<AgencyDetails>(`/agency/${agencyId}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  }

  public static async inviteAgencyAgent(
    agencyId: string,
    data: {
      email: string;
      role: 'AGENCY_ADMIN' | 'AGENT';
    }
  ): Promise<{ id: string; email: string; inviteToken: string; inviteUrl?: string; expiresAt: string }> {
    return await this.request<{ id: string; email: string; inviteToken: string; inviteUrl?: string; expiresAt: string }>(
      `/agency/${agencyId}/invitations`,
      {
        method: 'POST',
        body: JSON.stringify(data),
      }
    );
  }

  public static async joinAgency(inviteToken: string): Promise<{ success: boolean; message: string }> {
    return await this.request<{ success: boolean; message: string }>('/agency/join', {
      method: 'POST',
      body: JSON.stringify({ inviteToken }),
    });
  }

  public static async removeAgencyMember(
    agencyId: string,
    memberId: string
  ): Promise<{ success: boolean; message: string }> {
    return await this.request<{ success: boolean; message: string }>(
      `/agency/${agencyId}/members/${memberId}`,
      {
        method: 'DELETE',
      }
    );
  }

  // ============================================================================
  // 4. BANKING VERIFICATION APIS
  // ============================================================================

  public static async getBankAccounts(agencyId?: string): Promise<BankAccountItem[]> {
    const query = agencyId ? `?agencyId=${encodeURIComponent(agencyId)}` : '';
    const accounts = await this.request<BankAccountItem[]>(`/banking/accounts${query}`);
    return accounts || [];
  }

  public static async addBankAccount(data: FormData | {
    bankName: string;
    accountHolderName: string;
    iban: string;
    swift?: string;
    currency?: string;
    isPrimary?: boolean;
    agencyId?: string;
  }): Promise<BankAccountItem> {
    if (typeof FormData !== 'undefined' && data instanceof FormData) {
      return await this.request<BankAccountItem>('/banking/accounts', {
        method: 'POST',
        body: data,
      });
    }

    return await this.request<BankAccountItem>('/banking/accounts', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  public static async deleteBankAccount(accountId: string): Promise<{ success: boolean }> {
    return await this.request<{ success: boolean }>(`/banking/accounts/${accountId}`, {
      method: 'DELETE',
    });
  }

  // ============================================================================
  // 5. KYC & COMPLIANCE APIS
  // ============================================================================

  public static async getKycDocuments(agencyId?: string): Promise<KycDocumentItem[]> {
    const query = agencyId ? `?agencyId=${encodeURIComponent(agencyId)}` : '';
    const docs = await this.request<KycDocumentItem[]>(`/kyc/documents${query}`);
    return docs || [];
  }

  public static async uploadKycDocument(formData: FormData): Promise<KycDocumentItem> {
    return await this.request<KycDocumentItem>('/kyc/upload', {
      method: 'POST',
      body: formData,
    });
  }

  public static async submitKyc(): Promise<{
    success: boolean;
    accountStatus: string;
    message: string;
  }> {
    return await this.request<{
      success: boolean;
      accountStatus: string;
      message: string;
    }>('/kyc/submit', {
      method: 'POST',
    });
  }

  public static getDocumentDownloadUrl(documentId: string): string {
    return `${API_BASE_URL}/documents/${documentId}/download`;
  }

  // ============================================================================
  // 6. PROSPERA ADMIN PORTAL APIS
  // ============================================================================

  public static async getAdminOverview(): Promise<{
    metrics: AdminOverviewMetrics;
    recentApplications: AdminRecentApplication[];
    recentAuditLogs?: AdminRecentAuditLog[];
  }> {
    return await this.request<{
      metrics: AdminOverviewMetrics;
      recentApplications: AdminRecentApplication[];
      recentAuditLogs?: AdminRecentAuditLog[];
    }>('/admin/overview');
  }

  public static async getAdminAgents(params?: {
    search?: string;
    agentType?: string;
    status?: string;
    page?: number;
    limit?: number;
  }): Promise<{ agents: AdminAgentItem[]; pagination: PaginationMeta }> {
    const searchParams = new URLSearchParams();
    if (params?.search) searchParams.set('search', params.search);
    if (params?.agentType && params.agentType !== 'ALL') searchParams.set('agentType', params.agentType);
    if (params?.status && params.status !== 'ALL') searchParams.set('status', params.status);
    if (params?.page) searchParams.set('page', params.page.toString());
    if (params?.limit) searchParams.set('limit', params.limit.toString());

    return await this.request<{ agents: AdminAgentItem[]; pagination: PaginationMeta }>(
      `/admin/agents?${searchParams.toString()}`
    );
  }

  public static async getAdminAgentById(agentId: string): Promise<AdminAgentItem> {
    return await this.request<AdminAgentItem>(`/admin/agents/${agentId}`);
  }

  public static async updateAdminAgentStatus(
    agentId: string,
    status: string,
    reason?: string
  ): Promise<{ id: string; accountStatus: string }> {
    return await this.request<{ id: string; accountStatus: string }>(`/admin/agents/${agentId}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status, reason }),
    });
  }

  public static async revokeUserSessions(
    userId: string
  ): Promise<{ success: boolean; revokedCount: number }> {
    return await this.request<{ success: boolean; revokedCount: number }>(
      `/admin/users/${userId}/revoke-sessions`,
      {
        method: 'POST',
      }
    );
  }

  public static async getAdminAgencies(params?: {
    search?: string;
    status?: string;
    page?: number;
    limit?: number;
  }): Promise<{ agencies: AdminAgencyItem[]; pagination: PaginationMeta }> {
    const searchParams = new URLSearchParams();
    if (params?.search) searchParams.set('search', params.search);
    if (params?.status && params.status !== 'ALL') searchParams.set('status', params.status);
    if (params?.page) searchParams.set('page', params.page.toString());
    if (params?.limit) searchParams.set('limit', params.limit.toString());

    return await this.request<{ agencies: AdminAgencyItem[]; pagination: PaginationMeta }>(
      `/admin/agencies?${searchParams.toString()}`
    );
  }

  public static async getAdminAgencyById(agencyId: string): Promise<AdminAgencyItem> {
    return await this.request<AdminAgencyItem>(`/admin/agencies/${agencyId}`);
  }

  public static async updateAdminAgencyStatus(
    agencyId: string,
    status: string,
    rejectionReason?: string
  ): Promise<AdminAgencyItem> {
    return await this.request<AdminAgencyItem>(`/admin/agencies/${agencyId}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status, rejectionReason }),
    });
  }

  public static async getAdminPendingKycQueue(
    page: number = 1,
    limit: number = 20
  ): Promise<{ documents: AdminPendingKycItem[]; pagination: PaginationMeta }> {
    return await this.request<{ documents: AdminPendingKycItem[]; pagination: PaginationMeta }>(
      `/admin/kyc/pending?page=${page}&limit=${limit}`
    );
  }

  public static async reviewKycDocument(
    documentId: string,
    status: 'VERIFIED' | 'REJECTED' | 'CHANGES_REQUESTED',
    rejectionReason?: string
  ): Promise<{ id: string; status: string; rejectionReason?: string | null }> {
    return await this.request<{ id: string; status: string; rejectionReason?: string | null }>(
      `/admin/kyc/${documentId}/review`,
      {
        method: 'PATCH',
        body: JSON.stringify({ status, rejectionReason }),
      }
    );
  }

  public static async verifyAdminBankAccount(
    accountId: string,
    isVerified: boolean,
    rejectionReason?: string
  ): Promise<BankAccountItem> {
    return await this.request<BankAccountItem>(`/admin/banking/${accountId}/verify`, {
      method: 'PATCH',
      body: JSON.stringify({ isVerified, rejectionReason }),
    });
  }

  public static async getAdminAuditLogs(params?: {
    page?: number;
    limit?: number;
    entityType?: string;
    actorUserId?: string;
  }): Promise<{ logs: any[]; pagination: PaginationMeta }> {
    const searchParams = new URLSearchParams();
    if (params?.page) searchParams.set('page', params.page.toString());
    if (params?.limit) searchParams.set('limit', params.limit.toString());
    if (params?.entityType) searchParams.set('entityType', params.entityType);
    if (params?.actorUserId) searchParams.set('actorUserId', params.actorUserId);

    return await this.request<{ logs: any[]; pagination: PaginationMeta }>(
      `/admin/audit-logs?${searchParams.toString()}`
    );
  }

  // --- Complete User Management & Multi-Role Admin APIs ---

  public static async getAdminUsers(params?: {
    search?: string;
    role?: string;
    accountStatus?: string;
    agentType?: string;
    kycStatus?: string;
    agencyId?: string;
    page?: number;
    limit?: number;
  }): Promise<{ users: AdminUserItem[]; pagination: PaginationMeta }> {
    const searchParams = new URLSearchParams();
    if (params?.search) searchParams.set('search', params.search);
    if (params?.role && params.role !== 'ALL') searchParams.set('role', params.role);
    if (params?.accountStatus && params.accountStatus !== 'ALL') searchParams.set('accountStatus', params.accountStatus);
    if (params?.agentType && params.agentType !== 'ALL') searchParams.set('agentType', params.agentType);
    if (params?.kycStatus && params.kycStatus !== 'ALL') searchParams.set('kycStatus', params.kycStatus);
    if (params?.agencyId) searchParams.set('agencyId', params.agencyId);
    if (params?.page) searchParams.set('page', params.page.toString());
    if (params?.limit) searchParams.set('limit', params.limit.toString());

    return await this.request<{ users: AdminUserItem[]; pagination: PaginationMeta }>(
      `/admin/users?${searchParams.toString()}`
    );
  }

  public static async getAdminUserDetails(userId: string): Promise<{ user: AdminUserDetails }> {
    return await this.request<{ user: AdminUserDetails }>(`/admin/users/${userId}`);
  }

  public static async createAdminUser(data: {
    fullName: string;
    email: string;
    role: string;
    phone?: string;
    whatsapp?: string;
    agentType?: string;
    companyName?: string;
    agencyId?: string;
    agencyRole?: string;
    password?: string;
    accountStatus?: string;
  }): Promise<{ user: any; message?: string }> {
    return await this.request<{ user: any; message?: string }>('/admin/users', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  public static async inviteAdminUser(data: {
    fullName: string;
    email: string;
    role: string;
    agentType?: string;
    companyName?: string;
    agencyId?: string;
    agencyRole?: string;
  }): Promise<{ message: string; user: any }> {
    return await this.request<{ message: string; user: any }>('/admin/users/invite', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  public static async updateAdminUser(
    userId: string,
    data: {
      operationalAssignee?:boolean;
      fullName?: string;
      phone?: string | null;
      whatsapp?: string | null;
      brn?: string | null;
      nationality?: string | null;
      companyName?: string | null;
      role?: string;
      agentType?: string;
      coordinatorId?: string | null;
    }
  ): Promise<any> {
    return await this.request<any>(`/admin/users/${userId}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  }

  public static async updateAdminUserStatus(
    userId: string,
    status: string,
    reason?: string
  ): Promise<{ id: string; accountStatus: string; approvedAt?: string | null }> {
    return await this.request<{ id: string; accountStatus: string; approvedAt?: string | null }>(
      `/admin/users/${userId}/status`,
      {
        method: 'PATCH',
        body: JSON.stringify({ status, reason }),
      }
    );
  }

  public static async requestAdminPasswordReset(
    userId: string
  ): Promise<{ success: boolean; message: string; email: string }> {
    return await this.request<{ success: boolean; message: string; email: string }>(
      `/admin/users/${userId}/password-reset`,
      {
        method: 'POST',
      }
    );
  }

  public static async getAdminCoordinators(params?: {
    page?: number;
    limit?: number;
    search?: string;
  }): Promise<{ coordinators: AdminCoordinatorItem[]; pagination: PaginationMeta }> {
    const searchParams = new URLSearchParams();
    if (params?.page) searchParams.set('page', params.page.toString());
    if (params?.limit) searchParams.set('limit', params.limit.toString());
    if (params?.search) searchParams.set('search', params.search);

    return await this.request<{ coordinators: AdminCoordinatorItem[]; pagination: PaginationMeta }>(
      `/admin/coordinators?${searchParams.toString()}`
    );
  }

  public static async getAdminReferralPartners(params?: {
    page?: number;
    limit?: number;
    search?: string;
  }): Promise<{ partners: AdminReferralPartnerItem[]; pagination: PaginationMeta }> {
    const searchParams = new URLSearchParams();
    if (params?.page) searchParams.set('page', params.page.toString());
    if (params?.limit) searchParams.set('limit', params.limit.toString());
    if (params?.search) searchParams.set('search', params.search);

    return await this.request<{ partners: AdminReferralPartnerItem[]; pagination: PaginationMeta }>(
      `/admin/partners?${searchParams.toString()}`
    );
  }

  public static async getAdminAllReferrals(params?: {
    search?: string;
    status?: string;
    serviceId?: string;
    partnerId?: string;
    agentId?: string;
    coordinatorId?: string;
    page?: number;
    limit?: number;
  }): Promise<{ referrals: any[]; pagination: PaginationMeta }> {
    const searchParams = new URLSearchParams();
    if (params?.search) searchParams.set('search', params.search);
    if (params?.status && params.status !== 'ALL') searchParams.set('status', params.status);
    if (params?.serviceId) searchParams.set('serviceId', params.serviceId);
    if (params?.partnerId) searchParams.set('partnerId', params.partnerId);
    if (params?.agentId) searchParams.set('agentId', params.agentId);
    if (params?.coordinatorId) searchParams.set('coordinatorId', params.coordinatorId);
    if (params?.page) searchParams.set('page', params.page.toString());
    if (params?.limit) searchParams.set('limit', params.limit.toString());

    return await this.request<{ referrals: any[]; pagination: PaginationMeta }>(
      `/admin/referrals?${searchParams.toString()}`
    );
  }

  public static async getAdminServicesList(): Promise<any[]> {
    return await this.request<any[]>('/admin/services');
  }

  public static async createAdminService(data: {
    name: string;
    slug: string;
    description?: string;
    categoryId?: string;
    defaultPartnerCommissionBps?: number;
    defaultAgentCommissionBps?: number;
    isActive?: boolean;
  }): Promise<any> {
    return await this.request<any>('/admin/services', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  public static async getAdminBankAccountsList(params?: {
    page?: number;
    limit?: number;
    isVerified?: boolean;
  }): Promise<{ accounts: BankAccountItem[]; pagination: PaginationMeta }> {
    const searchParams = new URLSearchParams();
    if (params?.page) searchParams.set('page', params.page.toString());
    if (params?.limit) searchParams.set('limit', params.limit.toString());
    if (params?.isVerified !== undefined) searchParams.set('isVerified', params.isVerified.toString());

    return await this.request<{ accounts: BankAccountItem[]; pagination: PaginationMeta }>(
      `/admin/banking?${searchParams.toString()}`
    );
  }

  public static async getAdminCommissionsLedgerList(params?: {
    page?: number;
    limit?: number;
    status?: string;
  }): Promise<{ entries: any[]; pagination: PaginationMeta }> {
    const searchParams = new URLSearchParams();
    if (params?.page) searchParams.set('page', params.page.toString());
    if (params?.limit) searchParams.set('limit', params.limit.toString());
    if (params?.status && params.status !== 'ALL') searchParams.set('status', params.status);

    return await this.request<{ entries: any[]; pagination: PaginationMeta }>(
      `/admin/commissions?${searchParams.toString()}`
    );
  }

  public static async getAdminPlatformReports(): Promise<any> {
    return await this.request<any>('/admin/reports');
  }

  public static async getAdminDemoPersonas(): Promise<{ personas: AdminDemoPersonaItem[] }> {
    return await this.request<{ personas: AdminDemoPersonaItem[] }>('/admin/demo-personas');
  }

  // ============================================================================
  // 7. REFERRAL & METRICS APIS (Preserved)
  // ============================================================================

  public static async getReferrals(params?: {
    status?: LeadStatus;
    search?: string;
    serviceId?: string;
  }): Promise<LeadItem[]> {
    const query = new URLSearchParams();
    if (params?.status) query.set('status', params.status);
    if (params?.search) query.set('search', params.search);
    if (params?.serviceId) query.set('serviceId', params.serviceId);

    const leads: LeadItem[] = [];
    query.set('limit', '100');
    for (let page = 1; ; page++) {
      query.set('page', String(page));
      const res = await this.request<{ items: LeadItem[]; pagination: { totalPages: number } }>('/referrals?' + query);
      leads.push(...res.items);
      if (page >= res.pagination.totalPages) return leads;
    }
  }

  public static async editReferral(id: string, data: {
    clientName: string; clientPhone: string; clientEmail: string | null; notes: string;
    expectedDealValue?: number; requirements: string;
    packageId?: string | null;
    propertyListingId?: string | null;
    structuredData?: Record<string, unknown> | null;
  }) {
    return this.request<LeadItem>('/referrals/' + id, { method: 'PATCH', body: JSON.stringify(data) });
  }

  public static async agencyReview(id: string, data: { decision: 'approve' } | { decision: 'return'; reason: string }) {
    return this.request<LeadItem>('/referrals/' + id + '/agency-review', { method: 'PATCH', body: JSON.stringify(data) });
  }

  public static async upcomingFollowUps() {
    return this.request<{ id: string; referenceNo: string; nextAction: string; due: string }[]>('/referrals/follow-ups');
  }

  public static async getFollowUps(id: string) {
    return this.request<{ id: string; createdAt: string; newValues: { note: string; nextAction: string; due: string } }[]>('/referrals/' + id + '/follow-ups');
  }

  public static async recordFollowUp(id: string, data: { note: string; nextAction: string; due: string }) {
    return this.request('/referrals/' + id + '/follow-ups', { method: 'POST', body: JSON.stringify(data) });
  }

  public static async getAssignees() {
    return this.request<{ id: string; fullName: string }[]>('/referrals/assignees');
  }

  public static async getOrientation() {
    return this.request<{ step: number; state: 'active' | 'skipped' | 'complete' }>('/profile/orientation');
  }

  public static async saveOrientation(step: number, state: 'active' | 'skipped' | 'complete') {
    return this.request<{ step: number; state: typeof state }>('/profile/orientation', { method: 'PATCH', body: JSON.stringify({ step, state }) });
  }

  public static async createReferral(data: {
    serviceId: string;
    packageId?: string;
    propertyListingId?: string;
    structuredData?: Record<string, unknown>;
    clientName: string;
    clientPhone: string;
    clientEmail?: string;
    expectedDealValue: number | null;
    currency?: string;
    notes?: string;
    consent?: boolean;
    requirements?: string;
    demoPropertyId?: string;
    submissionKey?: string;
    asDraft?: boolean;
  }): Promise<LeadItem> {
    return await this.request<LeadItem>('/referrals', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  public static async getReferralById(id: string): Promise<LeadItem | null> {
    try {
      return await this.request<LeadItem>(`/referrals/${id}`);
    } catch {
      return null;
    }
  }

  public static async updateReferralStatus(
    id: string,
    newStatus: LeadStatus,
    note?: string,
    actualDealValue?: number,
    consent?: boolean
  ): Promise<LeadItem> {
    return await this.request<LeadItem>(`/referrals/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({
        consent,
        status: newStatus,
        transitionNote: note || undefined,
        actualDealValue: actualDealValue || undefined,
      }),
    });
  }

  public static async assignReferral(
    id: string,
    data: {
      agentId?: string | null;
      coordinatorId?: string | null;
      expectedRevision?: number;
      assignmentNote?: string;
    }
  ): Promise<LeadItem> {
    return await this.request<LeadItem>(`/referrals/${id}/assign`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  }

  public static async getReferralHistory(
    id: string
  ): Promise<Array<{
    id: string;
    fromStatus: string;
    toStatus: string;
    notes?: string | null;
    createdAt: string;
    changedByUser?: { fullName: string; role: string } | null;
  }>> {
    try {
      const res = await this.request<any>(`/referrals/${id}/history`);
      return res || [];
    } catch {
      return [];
    }
  }

  public static async getServices(forceRefresh = false): Promise<ServiceItem[]> {
    const now = Date.now();
    if (!forceRefresh && this.servicesCache && this.servicesCache.expiresAt > now) {
      return this.servicesCache.value;
    }
    if (!forceRefresh && this.servicesInFlight) {
      return this.servicesInFlight;
    }

    const req = this.request<ServiceItem[]>('/referrals/services')
      .then((res) => {
        const list = res || [];
        this.servicesCache = { value: list, expiresAt: Date.now() + 30_000 };
        return list;
      })
      .finally(() => {
        this.servicesInFlight = null;
      });

    this.servicesInFlight = req;
    return req;
  }

  public static async getCommissions() {
    return this.request<{ id: string; entryType: string; currency: string; amount: string; availableAt: string; lead: { referenceNo: string } }[]>('/referrals/commissions');
  }

  public static async getWithdrawals(): Promise<WithdrawalItem[]> {
    try {
      const res = await this.request<WithdrawalItem[]>('/referrals/withdrawals');
      return res || [];
    } catch {
      return [];
    }
  }

  public static async createWithdrawal(data: {
    bankAccountId: string;
    amount: number;
    currency?: string;
    userNotes?: string;
  }): Promise<WithdrawalItem> {
    return await this.request<WithdrawalItem>('/referrals/withdrawals', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  public static async requestWithdrawal(
    bankAccountId: string,
    amount: number,
    userNotes?: string
  ): Promise<WithdrawalItem> {
    return await this.createWithdrawal({ bankAccountId, amount, userNotes });
  }

  public static async getDashboardMetrics(): Promise<DashboardMetrics> {
    return this.request<DashboardMetrics>('/referrals/metrics');
  }
}
