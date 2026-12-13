// CORS для API и отдельно для виджета непрочитанных.
//
// Основной API отвечает с credentials только своим origin: приложение,
// дополнительные origin из CORS_ORIGINS и (вне production) localhost / LAN.
// Виджет /api/widget/unread встроен в кабинеты школ на чужих доменах.
// Если WIDGET_CORS_ORIGINS не задан, для этого одного GET origin отражается.
// Ответ виджета — только { authenticated, unread }, без JWT.
// GET /api/session отдаёт токен лишь своему origin (sessionMayReturnToken).

const APP_ORIGINS = [
  'https://hey-messenger.ru',
  'https://www.hey-messenger.ru',
];

const WIDGET_UNREAD_PATH = '/api/widget/unread';

function parseList(value) {
  return String(value || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
}

function isProduction() {
  return process.env.NODE_ENV === 'production';
}

function isLoopbackHost(hostname) {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';
}

function isPrivateLanHost(hostname) {
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
  const m = hostname.match(/^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  if (!m) return false;
  const n = Number(m[1]);
  return n >= 16 && n <= 31;
}

function isDevOrigin(origin) {
  if (isProduction()) return false;
  let url;
  try { url = new URL(origin); } catch { return false; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  return isLoopbackHost(url.hostname) || isPrivateLanHost(url.hostname);
}

function isAppOrigin(origin) {
  if (!origin || typeof origin !== 'string') return false;
  if (APP_ORIGINS.includes(origin)) return true;
  if (parseList(process.env.CORS_ORIGINS).includes(origin)) return true;
  return isDevOrigin(origin);
}

function isWidgetUnreadPath(req) {
  const path = String(req.path || '').split('?')[0];
  return path === WIDGET_UNREAD_PATH;
}

function widgetOriginAllowed(origin) {
  const list = parseList(process.env.WIDGET_CORS_ORIGINS);
  if (!list.length) return true;
  return list.includes(origin);
}

// cors package: callback(null, true) отражает Origin, false — не ставит ACAO.
function corsOrigin(req, origin, cb) {
  if (!origin) return cb(null, true);
  const method = req.method;
  if (isWidgetUnreadPath(req) && (method === 'GET' || method === 'HEAD' || method === 'OPTIONS')) {
    return cb(null, widgetOriginAllowed(origin));
  }
  return cb(null, isAppOrigin(origin));
}

// Токен из cookie можно вернуть только самому приложению.
// Cross-site (виджет, чужая страница) и чужой Origin — нет.
function sessionMayReturnToken(req) {
  const site = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (site === 'cross-site') return false;
  const origin = req.headers.origin;
  if (!origin) return true;
  return isAppOrigin(origin);
}

module.exports = {
  isAppOrigin,
  isWidgetUnreadPath,
  corsOrigin,
  sessionMayReturnToken,
};
