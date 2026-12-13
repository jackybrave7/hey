// web/src/api.js
import { rewriteMediaDeep } from './lib/mediaUrl';

const BASE = '/api';
const REQUEST_TIMEOUT_MS = 15000; // 15с — отсечка «сервер не отвечает»

let lastOkAt = 0;

function getToken() {
  return localStorage.getItem('hey_token');
}

export class ApiError extends Error {
  constructor(message, status, code) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

function isAuthError(err) {
  return err?.status === 401 || err?.status === 403 || err?.code === 'BLOCKED';
}

async function serverReachable() {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 4000);
    const r = await fetch(`${BASE}/health`, { signal: ctrl.signal, cache: 'no-store' });
    clearTimeout(t);
    return r.ok;
  } catch {
    return false;
  }
}

// Простой сигнал о проблемах со связью — слушает ServerStatusBanner.
// reason: 'timeout' (запрос > 15с) | 'network' (fetch вообще упал) | '5xx'
async function notifyServerIssue(reason) {
  // Если другой запрос только что прошёл — не показываем ложный баннер.
  if (Date.now() - lastOkAt < 2500) return;
  if (await serverReachable()) return;
  try { window.dispatchEvent(new CustomEvent('hey:server-issue', { detail: reason })); } catch {}
}
function notifyServerOk() {
  lastOkAt = Date.now();
  try { window.dispatchEvent(new CustomEvent('hey:server-ok')); } catch {}
}

async function req(method, path, body, attempt = 0) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort('timeout'), REQUEST_TIMEOUT_MS);
  let res;
  try {
    res = await fetch(BASE + path, {
      method,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        ...(getToken() ? { Authorization: `Bearer ${getToken()}` } : {})
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
  } catch (e) {
    clearTimeout(timer);
    const isTimeout = e?.name === 'AbortError';
    const canRetry = attempt < 1 && method === 'GET';
    if (canRetry) {
      await new Promise(r => setTimeout(r, 400));
      return req(method, path, body, attempt + 1);
    }
    if (isTimeout) {
      await notifyServerIssue('timeout');
      throw new Error('Сервер не отвечает');
    }
    await notifyServerIssue('network');
    throw new Error('Нет связи с сервером');
  }
  clearTimeout(timer);

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    if (err.code === 'BLOCKED') {
      localStorage.removeItem('hey_token');
      window.dispatchEvent(new CustomEvent('hey:blocked'));
    }
    if (err.code === 'DELETED') {
      localStorage.removeItem('hey_token');
      window.dispatchEvent(new CustomEvent('hey:account-deleted'));
    }
    if (err.code === 'MUST_CHANGE_PASSWORD') {
      window.dispatchEvent(new CustomEvent('hey:must-change-password'));
    }
    if (res.status >= 500) {
      if (attempt < 1 && method === 'GET') {
        await new Promise(r => setTimeout(r, 400));
        return req(method, path, body, attempt + 1);
      }
      await notifyServerIssue('5xx');
    } else {
      notifyServerOk();
    }
    throw new ApiError(err.error || `HTTP ${res.status}`, res.status, err.code);
  }
  notifyServerOk();
  const data = await res.json();
  return rewriteMediaDeep(data);
}

async function restoreSession() {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort('timeout'), REQUEST_TIMEOUT_MS);
  let res;
  try {
    res = await fetch(`${BASE}/session`, {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      signal: ctrl.signal,
    });
  } catch (e) {
    clearTimeout(timer);
    const isTimeout = e?.name === 'AbortError';
    throw new Error(isTimeout ? 'Сервер не отвечает' : 'Нет связи с сервером');
  }
  clearTimeout(timer);
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new ApiError(err.error || `HTTP ${res.status}`, res.status, err.code);
  }
  notifyServerOk();
  return rewriteMediaDeep(await res.json());
}

export const api = {
  // Auth
  register: (data) => req('POST', '/register', data),
  login:    (data) => req('POST', '/login', data),
  restoreSession: () => restoreSession(),
  logout:   ()     => req('POST', '/logout'),
  getUserInviteInfo: (id) => req('GET', `/users/${id}/invite-info`),
  getUserProfile:   (id) => req('GET', `/users/${id}/profile`),

  // Profile
  getMe:          ()     => req('GET', '/me'),
  updateMe:       (data) => req('PATCH', '/me', data),
  resendEmailVerification: () => req('POST', '/me/email/resend-verification'),
  changePassword: (oldPassword, newPassword) => req('POST', '/me/password', { oldPassword, newPassword }),
  deleteAccount:    (password) => req('DELETE', '/me', { password }),
  getUserProfile:   (userId)  => req('GET', `/users/${userId}/profile`),

  // User search
  searchUsers: (q) => req('GET', `/users/search?q=${encodeURIComponent(q)}`),

  // Contacts
  getContacts:    ()       => req('GET', '/contacts'),
  addContact:     (data)   => req('POST', '/contacts', data),
  scheduleMessage: (convId, body) => req('POST', `/conversations/${convId}/scheduled`, body),
  listScheduledMessages: (convId) => req('GET', `/conversations/${convId}/scheduled`),
  updateScheduledMessage: (id, body) => req('PATCH', `/scheduled/${id}`, body),
  cancelScheduledMessage: (id) => req('DELETE', `/scheduled/${id}`),
  lookupUserByPhone: (phone) => req('GET', `/users/lookup?phone=${encodeURIComponent(phone)}`),
  deleteContact:  (id)     => req('DELETE', `/contacts/${id}`),
  updateContactNotes: (id, notes) => req('PATCH', `/contacts/${id}/notes`, { notes }),
  updateContactNickname: (id, nickname) => req('PATCH', `/contacts/${id}/nickname`, { nickname }),

  // Blocks
  getBlocked:   ()       => req('GET', '/blocks'),
  blockUser:    (userId) => req('POST', '/blocks', { userId }),
  unblockUser:  (userId) => req('DELETE', `/blocks/${userId}`),

  // Conversations
  getConversations: ()       => req('GET', '/conversations'),
  getArchivedConversations: () => req('GET', '/conversations?archived=1'),
  openConversation: (userId) => req('POST', '/conversations', { userId }),
  getMessages:      (convId, before) =>
    req('GET', `/conversations/${convId}/messages${before ? `?before=${before}` : ''}`),
  clearMessages:    (convId)              => req('DELETE', `/conversations/${convId}/messages`),
  deleteConversation:(convId)             => req('DELETE', `/conversations/${convId}`),
  getPinnedMessage:  (convId)             => req('GET',    `/conversations/${convId}/pinned`),
  pinMessage:        (convId, messageId)  => req('POST',   `/conversations/${convId}/pinned-message`, { messageId }),
  unpinMessage:      (convId)             => req('DELETE', `/conversations/${convId}/pinned-message`),
  forwardMessage:    (messageId, toConvIds) => req('POST', `/messages/${messageId}/forward`, { toConvIds }),

  // Web Push
  getPushPublicKey:  ()                    => req('GET',  '/push/public-key'),
  pushSubscribe:     (subscription)        => req('POST', '/push/subscribe', subscription),
  reportAppClient:   (kind)                => req('POST', '/me/app-client', { kind }),
  pushUnsubscribe:   (endpoint)            => req('POST', '/push/unsubscribe', { endpoint }),
  pushTest:          ()                    => req('POST', '/push/test'),
  pinConversation:   (convId)             => req('POST',   `/conversations/${convId}/pin`),
  unpinConversation: (convId)             => req('DELETE', `/conversations/${convId}/pin`),
  archiveConversation:   (convId)         => req('POST',   `/conversations/${convId}/archive`),
  unarchiveConversation: (convId)         => req('DELETE', `/conversations/${convId}/archive`),
  acceptRequest:    (convId)              => req('POST',   `/conversations/${convId}/accept`),
  declineRequest:   (convId)              => req('DELETE', `/conversations/${convId}/request`),
  editMessage:      (convId, msgId, body) => req('PATCH',  `/conversations/${convId}/messages/${msgId}`, body),
  deleteMessage:    (convId, msgId)       => req('DELETE', `/conversations/${convId}/messages/${msgId}`),
  getMessageReaders:(convId, msgId)      => req('GET',    `/conversations/${convId}/messages/${msgId}/readers`),
  toggleReaction:   (convId, msgId, emoji) => req('POST', `/conversations/${convId}/messages/${msgId}/reactions`, { emoji }),
  getPresignUrl:    (category, contentType, size) => req('POST', '/upload/presign', { category, contentType, size }),
  uploadImage:      (data)               => req('POST',   '/upload', { data }),

  // Groups
  createGroup:      (data)              => req('POST',   '/groups', data),
  updateGroup:      (id, data)          => req('PATCH',  `/groups/${id}`, data),
  getGroupMembers:  (id)                => req('GET',    `/groups/${id}/members`),
  addGroupMember:   (id, userId)        => req('POST',   `/groups/${id}/members`, { userId }),
  removeGroupMember:(id, userId)        => req('DELETE', `/groups/${id}/members/${userId}`),
  setGroupMemberAdmin:(id, userId, isAdmin) => req('PATCH', `/groups/${id}/members/${userId}/admin`, { is_admin: !!isAdmin }),
  setGroupHistoryVisibility:(id, value) => req('PATCH', `/groups/${id}/history-visibility`, { value }),
  setGroupNotificationsMuted:(id, muted) => req('PATCH', `/groups/${id}/notifications`, { muted: !!muted }),
  getGroupInfo:     (id)                => req('GET',    `/groups/${id}`),
  acceptGroupInvite:(id)                => req('POST',   `/groups/${id}/accept`),
  declineGroupInvite:(id)               => req('POST',   `/groups/${id}/decline`),
  groupInviteLink:  (id)                => req('POST',   `/groups/${id}/invite-link`),
  groupInvitePreview:(token)            => req('GET',    `/group-invite/${encodeURIComponent(token)}`),
  groupInviteAccept:(token)             => req('POST',   `/group-invite/${encodeURIComponent(token)}/accept`),

  // Media & search
  getMedia:         (convId)            => req('GET',    `/conversations/${convId}/media`),
  searchMessages:   (convId, q)         => req('GET',    `/conversations/${convId}/search?q=${encodeURIComponent(q)}`),
  searchAllMessages:(q)                 => req('GET',    `/search/messages?q=${encodeURIComponent(q)}`),

  // Calls
  getCalls: ()     => req('GET', '/calls'),
  logCall:  (data) => req('POST', '/calls', data),

  // Invite / Referral
  getInvite:       ()     => req('GET', '/invite'),
  rotateInvite:    ()     => req('POST', '/invite/rotate'),
  getInviteInfo:   (code) => req('GET', `/invite/${code}`),

  // Feedback
  sendFeedback: (data) => req('POST', '/feedback', data),

  // Moments
  getMomentFeed:    (before)      => req('GET',    `/moments${before ? '?before=' + before : ''}`),
  getMyMoments:     (status)     => req('GET',    `/moments/my${status ? `?status=${status}` : ''}`),
  getSavedMoments:  ()           => req('GET',    '/moments/saved'),
  getMoment:        (id)         => req('GET',    `/moments/${id}`),
  getMomentReactors:(id)         => req('GET',    `/moments/${id}/reactors`),
  createMoment:     (data)       => req('POST',   '/moments', data),
  updateMoment:     (id, data)   => req('PATCH',  `/moments/${id}`, data),
  archiveMoment:    (id)         => req('POST',   `/moments/${id}/archive`),
  restoreMoment:    (id)         => req('POST',   `/moments/${id}/restore`),
  deleteMoment:     (id)         => req('DELETE', `/moments/${id}`, { confirm: 'удалить' }),
  reactMoment:      (id, reaction) => req('POST', `/moments/${id}/react`, { reaction }),
  unreactMoment:    (id)         => req('DELETE', `/moments/${id}/react`),

  // Waitlist
  joinWaitlist:     (email)     => req('POST', '/waitlist', { email, source: 'register-page' }),
  passwordResetRequest: (email)  => req('POST', '/password-reset/request', { email }),
  passwordResetConfirm: (token, newPassword) => req('POST', '/password-reset/confirm', { token, newPassword }),

  // Reports
  createReport:     (data)      => req('POST', '/reports', data),
  adminGetReports:  (status='open') => req('GET', `/admin/reports?status=${status}`),
  adminGetCounts:   ()              => req('GET', '/admin/counts'),
  adminGetFeedbacks:    (status='open')  => req('GET', `/admin/feedbacks?status=${status}`),
  adminResolveFeedback: (id, action, note) => req('PATCH', `/admin/feedbacks/${id}`, { action, note }),
  adminReplyFeedback:   (id, text, markDone=true) => req('POST', `/admin/feedbacks/${id}/reply`, { text, markDone }),
  adminResolveReport: (id, action) => req('PATCH', `/admin/reports/${id}`, { action }),
  viewMoment:       (id)         => req('POST',   `/moments/${id}/view`),
  getDisciplines:   (userId)     => req('GET',    `/moments/disciplines/${userId}`),
  uploadMomentMedia: (data)      => req('POST',   '/moments/upload', { data }),
  reorderMoments:    (orderedIds) => req('POST',  '/moments/reorder', { orderedIds }),

  // Admin
  adminGetStats:           ()              => req('GET',    '/admin/stats'),
  adminGetUsers:           (params = {})   => {
    const qs = new URLSearchParams(Object.entries(params).filter(([,v]) => v)).toString();
    return req('GET', `/admin/users${qs ? '?' + qs : ''}`);
  },
  adminGetUser:            (id)            => req('GET',    `/admin/users/${id}`),
  adminGetGroups:          (params = {})   => {
    const qs = new URLSearchParams(Object.entries(params).filter(([,v]) => v)).toString();
    return req('GET', `/admin/groups${qs ? '?' + qs : ''}`);
  },
  adminGetGroup:           (id)            => req('GET',    `/admin/groups/${id}`),
  adminResetPassword:      (id)            => req('POST',   `/admin/users/${id}/reset-password`),
  adminBlockUser:          (id, reason)    => req('POST',   `/admin/users/${id}/block`, { reason }),
  adminUnblockUser:        (id)            => req('POST',   `/admin/users/${id}/unblock`),
  adminDeleteUser:         (id)            => req('DELETE', `/admin/users/${id}`),
  adminHardDeleteUser:     (id)            => req('DELETE', `/admin/users/${id}/hard`),
  adminGetSettings:        ()              => req('GET',    '/admin/settings'),
  adminUpdateSettings:     (data)          => req('PATCH',  '/admin/settings', data),
  getPublicSettings:       ()              => req('GET',    '/settings/public'),
  adminBatchUsers:         (ids, action, reason) => req('POST', '/admin/users/batch',   { ids, action, reason }),
  adminBatchMoments:       (ids, action, reason) => req('POST', '/admin/moments/batch', { ids, action, reason }),
  adminBatchReports:       (ids, action)         => req('POST', '/admin/reports/batch', { ids, action }),
  adminSystemMoment:       (data)          => req('POST',   '/admin/system/moment', data),
  adminSystemBroadcast:    (text, attachment) => req('POST', '/admin/system/broadcast', { text, attachment }),
  adminSystemListMoments:  ()              => req('GET',    '/admin/system/moments'),
  adminSystemMomentReactors: (id)           => req('GET',    `/admin/system/moments/${id}/reactors`),
  adminSystemListBroadcasts: ()            => req('GET',    '/admin/system/broadcasts'),
  adminSystemEditMoment:   (id, data)      => req('PATCH',  `/admin/system/moments/${id}`, data),
  adminSystemDeleteMoment: (id)            => req('DELETE', `/admin/system/moments/${id}`),
  adminSystemEditBroadcast:   (id, text)   => req('PATCH',  `/admin/system/broadcasts/${id}`, { text }),
  adminSystemDeleteBroadcast: (id)         => req('DELETE', `/admin/system/broadcasts/${id}`),
  adminSystemListOrphans:     ()           => req('GET',    '/admin/system/orphan-messages'),
  adminSystemDeleteMessage:   (id)         => req('DELETE', `/admin/system/messages/${id}`),
  adminSystemListOnboarding:  ()           => req('GET',    '/admin/system/onboarding'),
  adminSystemCreateOnboarding: (data)      => req('POST',   '/admin/system/onboarding', data),
  adminSystemUpdateOnboarding: (id, data) => req('PATCH',  `/admin/system/onboarding/${id}`, data),
  adminSystemDeleteOnboarding: (id)       => req('DELETE', `/admin/system/onboarding/${id}`),
  adminMakeAdmin:          (id)            => req('POST',   `/admin/users/${id}/make-admin`),
  adminRevokeAdmin:        (id)            => req('POST',   `/admin/users/${id}/revoke-admin`),
  adminMakeSuper:          (id)            => req('POST',   `/admin/users/${id}/make-super`),
  adminRevokeSuper:        (id)            => req('POST',   `/admin/users/${id}/revoke-super`),
  // body: { mode: 'set'|'unlimited'|'revoke', expires_at?: unix }
  adminSetSuperExpiry:     (id, body)      => req('PATCH',  `/admin/users/${id}/super`, body),
  adminGetMoments:         (params = {})   => {
    const qs = new URLSearchParams(Object.entries(params).filter(([,v]) => v)).toString();
    return req('GET', `/admin/moments${qs ? '?' + qs : ''}`);
  },
  adminDeleteMoment:       (id, reason, hard) => req('DELETE', `/admin/moments/${id}`, { reason, hard }),
  adminGetLogs:            (limit)         => req('GET',    `/admin/logs${limit ? '?limit=' + limit : ''}`),
  adminS3List:             ()              => req('GET',    '/admin/s3/list'),
  adminS3DeleteObject:     (key)           => req('DELETE', '/admin/s3/object', { key, confirm: 'DELETE_S3_OBJECT' }),
  adminS3DeleteObjects:    (keys)          => req('POST',   '/admin/s3/objects/delete', { keys, confirm: 'DELETE_S3_OBJECTS' }),
  adminS3Sweep:            (minAgeHours)   => req('POST',   `/admin/system/s3-sweep${minAgeHours != null ? '?minAgeHours=' + minAgeHours : ''}`),
  adminGetWaitlist:        ()              => req('GET',    '/admin/waitlist'),
  adminGetWaitlistEmailTemplate: ()          => req('GET',    '/admin/waitlist/email-template'),
  adminSaveWaitlistEmailTemplate: (data)     => req('PATCH',  '/admin/waitlist/email-template', data),
  adminResetWaitlistEmailTemplate: ()        => req('POST',   '/admin/waitlist/email-template/reset'),
  adminWaitlistNotified:   (id, notified)  => req('POST',   `/admin/waitlist/${id}/notified`, { notified }),
  adminWaitlistSendInvite: (id)            => req('POST',   `/admin/waitlist/${id}/send-invite`),
  adminWaitlistDelete:     (id)            => req('DELETE', `/admin/waitlist/${id}`),

  // AWO / Школьная интеграция
  joinValidate:            (email, course, sig, tenant) =>
    req('GET', `/join/validate?email=${encodeURIComponent(email)}&course=${encodeURIComponent(course||'')}&sig=${encodeURIComponent(sig)}${tenant?'&tenant='+encodeURIComponent(tenant):''}`),
  // Все awo-ручки принимают опциональный tenantId (если не передан → дефолтный)
  adminGetAwoSettings:     (tenantId)       => req('GET',    `/admin/awo/settings${tenantId?'?tenantId='+encodeURIComponent(tenantId):''}`),
  adminSetAwoSettings:     (data, tenantId) => req('PUT',    `/admin/awo/settings${tenantId?'?tenantId='+encodeURIComponent(tenantId):''}`, data),
  adminGetAwoCourseChats:  (tenantId)       => req('GET',    `/admin/awo/course-chats${tenantId?'?tenantId='+encodeURIComponent(tenantId):''}`),
  adminSetAwoCourseChat:   (course, chatId, tenantId) => req('POST',  `/admin/awo/course-chats${tenantId?'?tenantId='+encodeURIComponent(tenantId):''}`, { course, chat_id: chatId }),
  adminDeleteAwoCourseChat:(course, tenantId) => req('DELETE', `/admin/awo/course-chats/${encodeURIComponent(course)}${tenantId?'?tenantId='+encodeURIComponent(tenantId):''}`),
  adminGetGroupChats:      ()              => req('GET',    '/admin/group-chats'),
  adminGetAwoLog:          (limit, tenantId) => {
    const qs = [];
    if (limit)    qs.push('limit=' + limit);
    if (tenantId) qs.push('tenantId=' + encodeURIComponent(tenantId));
    return req('GET', '/admin/awo/log' + (qs.length ? '?' + qs.join('&') : ''));
  },
  adminAwoMakeJoinLink:    (email, course, tenantId) => req('POST',   '/admin/awo/join-link', { email, course, tenantId }),
  // Tenants CRUD
  adminListAwoTenants:     ()              => req('GET',    '/admin/awo/tenants'),
  adminCreateAwoTenant:    (name)          => req('POST',   '/admin/awo/tenants', { name }),
  adminDeleteAwoTenant:    (id)            => req('DELETE', `/admin/awo/tenants/${encodeURIComponent(id)}`),
  adminRotateAwoToken:     (id)            => req('POST',   `/admin/awo/tenants/${encodeURIComponent(id)}/rotate-token`),
  awoListTenantAdmins:     (tenantId)      => req('GET',    `/admin/awo/tenants/${encodeURIComponent(tenantId)}/admins`),
  awoAddTenantAdmin:       (tenantId, body) => req('POST',  `/admin/awo/tenants/${encodeURIComponent(tenantId)}/admins`, body),
  awoRemoveTenantAdmin:    (tenantId, userId) => req('DELETE', `/admin/awo/tenants/${encodeURIComponent(tenantId)}/admins/${encodeURIComponent(userId)}`),

  // Business access (заявка на бизнес-доступ)
  requestBusinessAccess:   (note)          => req('POST',   '/me/business/request', { note }),
  cancelBusinessRequest:   ()              => req('POST',   '/me/business/cancel'),
  adminListBusinessRequests: (status)      => req('GET',    `/admin/business-requests${status?'?status='+status:''}`),
  adminApproveBusiness:    (userId)        => req('POST',   `/admin/business-requests/${userId}/approve`),
  adminRejectBusiness:     (userId, reason)=> req('POST',   `/admin/business-requests/${userId}/reject`, { reason }),
  adminRevokeBusiness:     (userId, reason)=> req('POST',   `/admin/business-requests/${userId}/revoke`, { reason }),

  // Admin: Test users mode
  adminTestUsersStatus:    ()              => req('GET',    '/admin/test-users/status'),
  adminTestUsersToggle:    (enabled)       => req('POST',   '/admin/test-users/toggle', { enabled }),
  adminTestUsersReseed:    ()              => req('POST',   '/admin/test-users/reseed'),
  adminTestUsersClear:     ()              => req('DELETE', '/admin/test-users'),
};

// ── WebSocket ────────────────────────────────────────────────────────────────

class HeySocket {
  constructor() {
    this.ws = null;
    this.listeners = new Map();
    this.reconnectTimer = null;
    this.connected = false;
    this.token = null;
    this.queue = [];        // pending outbound messages while disconnected
    this.intentionalClose = false;
    this.reconnectDelay = 1000; // exponential backoff: 1s → 2s → 4s … 30s
    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => {
        if (this.token && !this.connected) {
          clearTimeout(this.reconnectTimer);
          this.reconnectDelay = 1000;
          this.connect(this.token);
        }
      });
    }
  }

  connect(token) {
    this.token = token;
    this.intentionalClose = false;
    clearTimeout(this.reconnectTimer);
    if (this.ws && this.ws.readyState !== WebSocket.CLOSED) {
      try { this.ws.close(); } catch {}
    }
    const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?token=${token}`;
    this.ws = new WebSocket(url);

    this.ws.onopen = () => {
      this.connected = true;
      this.reconnectDelay = 1000; // reset on successful connect
      this._emit('connected');
      // Flush queued messages
      while (this.queue.length && this.ws?.readyState === WebSocket.OPEN) {
        this.ws.send(this.queue.shift());
      }
    };

    this.ws.onmessage = (e) => {
      try {
        const msg = rewriteMediaDeep(JSON.parse(e.data));
        this._emit(msg.type, msg);
        this._emit('*', msg);
      } catch {}
    };

    this.ws.onclose = () => {
      this.connected = false;
      this._emit('disconnected');
      if (!this.intentionalClose && this.token) {
        clearTimeout(this.reconnectTimer);
        // Exponential backoff with jitter — prevents thundering herd on server restart
        const jitter = Math.random() * 500;
        this.reconnectTimer = setTimeout(
          () => this.connect(this.token),
          this.reconnectDelay + jitter
        );
        this.reconnectDelay = Math.min(this.reconnectDelay * 2, 30_000);
      }
    };

    this.ws.onerror = () => { /* close handler runs reconnect */ };
  }

  disconnect() {
    this.intentionalClose = true;
    this.token = null;
    this.reconnectDelay = 1000;
    clearTimeout(this.reconnectTimer);
    this.queue = [];
    try { this.ws?.close(); } catch {}
    this.ws = null;
  }

  send(type, payload) {
    const data = JSON.stringify({ type, ...payload });
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(data);
    } else {
      // Queue and trigger reconnect if needed
      this.queue.push(data);
      if (this.token && (!this.ws || this.ws.readyState === WebSocket.CLOSED)) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = setTimeout(() => this.connect(this.token), 0);
      }
    }
  }

  // Message actions
  sendMessage(conversationId, text, tempId, attachment, replyToId) {
    this.send('message:send', { conversationId, text, tempId, attachment, replyToId });
  }

  // Send "read up to this message" — server marks all prior unread as read in one query
  markRead(messageId, conversationId) {
    this.send('message:read', { messageId, conversationId });
  }

  startTyping(conversationId) {
    // Skip typing events when tab is in the background (Discord-style passive sessions)
    if (document.visibilityState === 'hidden') return;
    this.send('typing:start', { conversationId });
  }

  stopTyping(conversationId) {
    this.send('typing:stop', { conversationId });
  }

  // Listeners
  on(event, cb) {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event).add(cb);
    return () => this.listeners.get(event)?.delete(cb); // returns unsubscribe fn
  }

  _emit(event, data) {
    this.listeners.get(event)?.forEach(cb => cb(data));
  }
}

export const socket = new HeySocket();
