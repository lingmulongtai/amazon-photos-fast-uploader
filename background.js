const SUPPORTED_DOMAINS = [
  'co.jp',
  'com',
  'co.uk',
  'ca',
  'de',
  'fr',
  'it',
  'es',
  'com.au',
];

const REGION_AUTH_COOKIES = {
  'co.jp': ['at-acbjp', 'ubid-acbjp'],
  com: ['at-main', 'at_main', 'ubid-main', 'ubid_main'],
  'co.uk': ['at-acbuk', 'ubid-acbuk'],
  ca: ['at-acbca', 'ubid-acbca'],
  de: ['at-acbde', 'ubid-acbde'],
  fr: ['at-acbfr', 'ubid-acbfr'],
  it: ['at-acbit', 'ubid-acbit'],
  es: ['at-acbes', 'ubid-acbes'],
  'com.au': ['at-acbau', 'ubid-acbau'],
};

async function installHeaderRules() {
  const existing = await chrome.declarativeNetRequest.getSessionRules();
  const removeRuleIds = existing.map((r) => r.id);

  const addRules = SUPPORTED_DOMAINS.map((domain, index) => ({
    id: index + 1,
    priority: 1,
    action: {
      type: 'modifyHeaders',
      requestHeaders: [
        {
          header: 'Origin',
          operation: 'set',
          value: `https://www.amazon.${domain}`,
        },
        {
          header: 'Referer',
          operation: 'set',
          value: `https://www.amazon.${domain}/photos/all`,
        },
      ],
    },
    condition: {
      initiatorDomains: [chrome.runtime.id],
      requestDomains: [`amazon.${domain}`],
      resourceTypes: ['xmlhttprequest', 'other'],
    },
  }));

  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds,
    addRules,
  });
}

async function setupSidePanelBehavior() {
  try {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  } catch (err) {
    console.warn('setPanelBehavior failed:', err);
  }
}

chrome.runtime.onInstalled.addListener(() => {
  setupSidePanelBehavior();
  installHeaderRules().catch((err) => console.warn('DNR rule install failed:', err));
});

chrome.runtime.onStartup.addListener(() => {
  setupSidePanelBehavior();
  installHeaderRules().catch((err) => console.warn('DNR rule install failed:', err));
});

// Ensure rules are present when service worker wakes up
installHeaderRules().catch(() => {});
setupSidePanelBehavior();

function parseAmazonUrl(rawUrl) {
  if (!rawUrl) return null;
  try {
    const u = new URL(rawUrl);
    const hostMatch = u.hostname.match(/(?:^|\.)amazon\.([a-z.]+)$/i);
    if (!hostMatch) return null;
    const domain = hostMatch[1].toLowerCase();
    if (!SUPPORTED_DOMAINS.includes(domain)) return null;

    let activeAlbumId = null;
    const albumMatch = u.pathname.match(/\/photos\/(?:custom-)?albums\/([A-Za-z0-9_-]+)/);
    if (albumMatch) {
      activeAlbumId = albumMatch[1];
    }

    return {
      domain,
      isPhotosPage: u.pathname.startsWith('/photos'),
      activeAlbumId,
      url: rawUrl,
    };
  } catch {
    return null;
  }
}

async function getSessionForDomain(domain) {
  const url = `https://www.amazon.${domain}/`;
  const cookies = await chrome.cookies.getAll({ url });
  const map = new Map();
  for (const c of cookies) {
    if (!map.has(c.name) || c.domain.startsWith('.amazon.')) {
      map.set(c.name, c.value);
    }
  }

  const sessionId = map.get('session-id') || null;
  const authNames = REGION_AUTH_COOKIES[domain] || [];
  const hasAuthCookie = authNames.some((name) => Boolean(map.get(name)));

  return {
    domain,
    sessionId,
    hasAuthCookie,
  };
}

async function detectAmazonContext(preferredDomain = null) {
  let activeTabInfo = null;
  try {
    const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (tabs[0]?.url) {
      activeTabInfo = parseAmazonUrl(tabs[0].url);
    }
  } catch {
    // Ignore tab query errors
  }

  // If active tab isn't Amazon Photos, look for any open Amazon Photos tab
  let openPhotosTabInfo = activeTabInfo?.isPhotosPage ? activeTabInfo : null;
  if (!openPhotosTabInfo) {
    try {
      const allTabs = await chrome.tabs.query({});
      for (const tab of allTabs) {
        const parsed = parseAmazonUrl(tab.url);
        if (parsed?.isPhotosPage) {
          openPhotosTabInfo = parsed;
          break;
        }
      }
    } catch {
      // Ignore
    }
  }

  const candidates = [];
  if (preferredDomain && SUPPORTED_DOMAINS.includes(preferredDomain)) {
    candidates.push(preferredDomain);
  }
  if (activeTabInfo?.domain) candidates.push(activeTabInfo.domain);
  if (openPhotosTabInfo?.domain) candidates.push(openPhotosTabInfo.domain);
  for (const d of SUPPORTED_DOMAINS) candidates.push(d);

  const uniqueDomains = [...new Set(candidates)];
  const sessions = [];
  for (const domain of uniqueDomains) {
    const info = await getSessionForDomain(domain);
    if (info.sessionId && info.hasAuthCookie) {
      sessions.push(info);
    }
  }

  // Pick best domain: prefer explicit > active tab > open photos tab > first logged-in domain
  const best = sessions[0] || null;
  if (!best) {
    // Fallback: return first domain that at least has session-id
    for (const domain of uniqueDomains) {
      const info = await getSessionForDomain(domain);
      if (info.sessionId) {
        return {
          loggedIn: false,
          domain: info.domain,
          sessionId: info.sessionId,
          activeAlbumId: activeTabInfo?.domain === info.domain ? activeTabInfo.activeAlbumId : null,
          availableDomains: SUPPORTED_DOMAINS,
        };
      }
    }
    return {
      loggedIn: false,
      domain: preferredDomain || activeTabInfo?.domain || 'co.jp',
      sessionId: null,
      activeAlbumId: null,
      availableDomains: SUPPORTED_DOMAINS,
    };
  }

  const albumSource =
    activeTabInfo?.domain === best.domain && activeTabInfo.activeAlbumId
      ? activeTabInfo.activeAlbumId
      : openPhotosTabInfo?.domain === best.domain
        ? openPhotosTabInfo.activeAlbumId
        : null;

  return {
    loggedIn: true,
    domain: best.domain,
    sessionId: best.sessionId,
    activeAlbumId: albumSource,
    loggedInDomains: sessions.map((s) => s.domain),
    availableDomains: SUPPORTED_DOMAINS,
  };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message !== 'object') return false;

  if (message.type === 'GET_AMAZON_CONTEXT') {
    installHeaderRules()
      .catch(() => {})
      .then(() => detectAmazonContext(message.preferredDomain || null))
      .then((context) => sendResponse({ ok: true, context }))
      .catch((error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }

  if (message.type === 'OPEN_AMAZON_PHOTOS') {
    const domain = SUPPORTED_DOMAINS.includes(message.domain) ? message.domain : 'co.jp';
    chrome.tabs.create({ url: `https://www.amazon.${domain}/photos/all` });
    sendResponse({ ok: true });
    return false;
  }

  return false;
});
