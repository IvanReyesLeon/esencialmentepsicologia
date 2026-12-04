import axios from 'axios';

// URL del backend en Render
const RENDER_BACKEND_URL = 'https://esencialmentepsicologia.onrender.com';

// Detectar si estamos en producción (runtime check)
const isProduction = typeof window !== 'undefined' &&
  window.location.hostname !== 'localhost' &&
  window.location.hostname !== '127.0.0.1';

// En producción, usar la URL de Render directamente
// En desarrollo, usar localhost:3001
export const API_ROOT = isProduction ? RENDER_BACKEND_URL : 'http://localhost:3001';

const api = axios.create({
  baseURL: `${API_ROOT}/api`,
  headers: { 'Content-Type': 'application/json' },
});

const withSession = (config) => {
  const token = localStorage.getItem('token');
  if (token) config.headers.Authorization = `Bearer ${token}`;
  // Si el cuerpo es FormData, dejar que el navegador establezca el boundary
  if (config.data instanceof FormData && config.headers && config.headers['Content-Type']) {
    delete config.headers['Content-Type'];
  }
  return config;
};

export const storeSession = ({ token, user }) => {
  localStorage.setItem('token', token);
  localStorage.setItem('user', JSON.stringify(user));
};

export const clearSession = () => {
  localStorage.removeItem('token');
  localStorage.removeItem('user');
};

// A closed or revoked session sends the person back to the sign-in page.
const onSessionEnd = (error) => {
  if (error.response?.status === 401 && error.response.data?.code === 'SESSION_ENDED') {
    clearSession();
    if (window.location.pathname.startsWith('/admin/')) window.location.assign('/admin');
  }
  return Promise.reject(error);
};

api.interceptors.request.use(withSession);
api.interceptors.response.use(undefined, onSessionEnd);

// Sign-in goes through our own domain so the trusted-device cookie is a first-party,
// HttpOnly cookie that scripts cannot read.
const authApi = axios.create({
  baseURL: isProduction ? '/api' : `${API_ROOT}/api`,
  withCredentials: true,
  headers: { 'Content-Type': 'application/json' },
});
authApi.interceptors.request.use(withSession);
authApi.interceptors.response.use(undefined, onSessionEnd);

export const authAPI = {
  login: (credentials) => authApi.post('/auth/login', credentials),
  verifyCode: (data) => authApi.post('/auth/verify-code', data),
  resendCode: (challenge) => authApi.post('/auth/resend-code', { challenge }),
  setPassword: (data) => authApi.post('/auth/set-password', data),
  getMe: () => authApi.get('/auth/me'),
  changePassword: (data) => authApi.post('/auth/change-password', data),
  logout: () => authApi.post('/auth/logout'),
  logoutAll: () => authApi.post('/auth/logout-all'),
  startMailboxCheck: () => authApi.post('/auth/verify-mailbox'),
  confirmMailbox: (data) => authApi.post('/auth/verify-mailbox/confirm', data),
  recover: (email) => authApi.post('/auth/recover', { email }),
  verifyRecovery: (data) => authApi.post('/auth/recover/verify', data),
  confirmEmail: (token) => authApi.post('/auth/confirm-email', { token }),
  invitation: (token) => authApi.post('/auth/invitation', { token }),
  activate: (data) => authApi.post('/auth/activate', data),
};

export const securityAPI = {
  overview: () => authApi.get('/admin/security'),
  stepUp: (password) => authApi.post('/admin/security/step-up', { password }),
  confirmStepUp: (data) => authApi.post('/admin/security/step-up/confirm', data),
  invite: (data) => authApi.post('/admin/security/users', data),
  sendInvitation: (id) => authApi.post(`/admin/security/users/${id}/invitation`),
  cancelInvitation: (id) => authApi.delete(`/admin/security/users/${id}/invitation`),
  setSecurityEmail: (id, email) => authApi.put(`/admin/security/users/${id}/security-email`, { email }),
  confirmSecurityEmail: (id) => authApi.post(`/admin/security/users/${id}/security-email/confirm`),
  sendAddressCheck: (id) => authApi.post(`/admin/security/users/${id}/security-email/check`),
  closeSessions: (id) => authApi.post(`/admin/security/users/${id}/close-sessions`),
  requirePasswordChange: (id) => authApi.post(`/admin/security/users/${id}/require-password-change`),
  setActive: (id, active) => authApi.put(`/admin/security/users/${id}/active`, { active }),
  revokeUserDevices: (id) => authApi.delete(`/admin/security/users/${id}/devices`),
  revokeDevice: (id) => authApi.delete(`/admin/security/devices/${id}`),
  logoutEveryone: () => authApi.post('/admin/security/logout-everyone'),
  revokeEveryDevice: () => authApi.delete('/admin/security/devices'),
  requireEveryPasswordChange: () => authApi.post('/admin/security/require-password-change'),
  setEnforcement: (enabled) => authApi.put('/admin/security/enforcement', { enabled }),
  setInvitationHours: (hours) => authApi.put('/admin/security/invitation-hours', { hours }),
};

export const therapistAPI = {
  getAll: () => api.get('/therapists'),
  getById: (id) => api.get(`/therapists/${id}`),
  create: (data) => api.post('/therapists', data),
  getUsedColors: () => api.get('/therapists/colors/used'),
  getWithoutAccount: () => api.get('/therapists/without-account'),
  getWithAccount: () => api.get('/therapists/with-account'),
  getHidden: () => api.get('/therapists/hidden'),
  checkHasAccount: (id) => api.get(`/therapists/${id}/has-account`),
  activate: (id, data) => api.put(`/therapists/${id}/activate`, data),
  hide: (id) => api.put(`/therapists/${id}/hide`),
  updatePhoto: (id, data) => api.put(`/therapists/${id}/photo`, data),
  update: (id, data) => api.put(`/therapists/${id}`, data),
  delete: (id) => api.delete(`/therapists/${id}`),
  deleteAccount: (id) => api.delete(`/therapists/${id}/account`),
  deleteCompletely: (id) => api.delete(`/therapists/${id}/complete`),
};

export const pricingAPI = {
  getAll: () => api.get('/pricing'),
  getAdmin: () => api.get('/pricing/admin'),
  getRules: () => api.get('/pricing/rules'),
  saveRule: (data) => api.put('/pricing/rules', data),
  getHistory: () => api.get('/pricing/history'),
  getById: (id) => api.get(`/pricing/${id}`),
  create: (data) => api.post('/pricing', data),
  update: (id, data) => api.put(`/pricing/${id}`, data),
  delete: (id) => api.delete(`/pricing/${id}`),
};

export const workshopAPI = {
  getAll: (includeAll = false) => api.get(`/workshops${includeAll ? '?all=true' : ''}`),
  getById: (id) => api.get(`/workshops/${id}`),
  create: (data) => api.post('/workshops', data),
  update: (id, data) => api.put(`/workshops/${id}`, data),
  delete: (id) => api.delete(`/workshops/${id}`),
  deletePermanently: (id) => api.delete(`/workshops/${id}/permanent`),
  addImage: (id, data) => api.post(`/workshops/${id}/images`, data),
  deleteImage: (imageId) => api.delete(`/workshops/images/${imageId}`),
  // Inscripciones
  register: (id, data) => api.post(`/workshops/${id}/register`, data),
  getRegistrations: (id) => api.get(`/workshops/${id}/registrations`),
  addManualRegistration: (id, data) => api.post(`/workshops/${id}/registrations/manual`, data),
  updateRegistration: (registrationId, data) => api.put(`/workshops/registrations/${registrationId}`, data),
  deleteRegistration: (registrationId) => api.delete(`/workshops/registrations/${registrationId}`),
  getStats: (id) => api.get(`/workshops/${id}/stats`),
};

export const contactMessagesAPI = {
  getAll: (params) => api.get('/admin/contact-messages', { params }),
  getUnread: () => api.get('/admin/contact-messages/unread'),
  markAsRead: (id) => api.put(`/admin/contact-messages/${id}/read`),
  markAsUnread: (id) => api.put(`/admin/contact-messages/${id}/unread`),
  delete: (id) => api.delete(`/admin/contact-messages/${id}`),
};

export const contactAPI = {
  sendMessage: (data) => api.post('/contact', data),
};

export const billingAPI = {
  getGlobal: (calendarId) => api.get('/admin/billing/global', { params: { calendarId } }),
  getMe: (calendarId) => api.get('/admin/billing/me', { params: { calendarId } }),
  // Invoice logic
  submitInvoice: (data) => api.post('/admin/billing/submit-invoice', data),
  checkInvoiceStatus: (params) => api.get('/admin/billing/invoice-status', { params }),
  getSubmissions: (params) => api.get('/admin/billing/invoice-submissions', { params }),
  validateInvoice: (data) => api.post('/admin/billing/validate-invoice', data),
  revokeInvoice: (data) => api.post('/admin/billing/revoke-invoice', data),
  // Quarterly Reports
  getQuarterlyReport: (params) => api.get('/admin/billing/quarterly', { params }),
  saveQuarterlyReport: (data) => api.post('/admin/billing/quarterly', data),
};

export const notificationsAPI = {
  getAll: () => api.get('/admin/notifications'),
  markAsRead: (id) => api.put(`/admin/notifications/${id}/read`),
  markAllAsRead: () => api.put('/admin/notifications/read-all'),
};

export const expensesAPI = {
  getAll: (params) => api.get('/admin/expenses', { params }),
  create: (data) => api.post('/admin/expenses', data),
  delete: (id) => api.delete(`/admin/expenses/${id}`),
  generateMonthly: (data) => api.post('/admin/expenses/generate-monthly', data),

  // Recurring
  getRecurring: () => api.get('/admin/expenses/recurring'),
  createRecurring: (data) => api.post('/admin/expenses/recurring', data),
  updateRecurring: (id, data) => api.put(`/admin/expenses/recurring/${id}`, data),
  deleteRecurring: (id) => api.delete(`/admin/expenses/recurring/${id}`),
};

export default api;
