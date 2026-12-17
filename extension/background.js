/* global chrome, importScripts, InstaRadarCore */
importScripts("core.js");

const ALARM_NAME = "instaradar_periodic_check";
const STORAGE_KEYS = {
  SETTINGS: "igp_settings",
  LAST_AUTO_SCAN: "igp_last_auto_scan",
  LAST_AUTO_STATUS: "igp_last_auto_status",
};

let autoScanInProgress = false;

async function getSettings() {
  const res = await chrome.storage.local.get(STORAGE_KEYS.SETTINGS);
  return Object.assign({}, InstaRadarCore.CONSTANTS.DEFAULT_SETTINGS, res[STORAGE_KEYS.SETTINGS] || {});
}

async function syncAlarm() {
  const settings = await getSettings();
  await chrome.alarms.clear(ALARM_NAME);
  if (settings.scheduleEnabled) {
    // Acorda a cada 6 horas para checar se já completou o intervalo (ex.: 7 dias).
    // Isso garante que mesmo se o PC ficar desligado, roda assim que o navegador abrir.
    chrome.alarms.create(ALARM_NAME, {
      delayInMinutes: 1,
      periodInMinutes: 360,
    });
  }
}

async function sendWebhookEmail(webhookUrl, payload) {
  if (!webhookUrl || !/^https:\/\/script\.google\.com\//i.test(webhookUrl.trim())) {
    return { ok: false, error: "URL do Google Apps Script inválida ou não configurada." };
  }
  try {
    const response = await fetch(webhookUrl.trim(), {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(payload),
      redirect: "follow",
    });
    const text = await response.text().catch(() => "");
    if (!response.ok) {
      return { ok: false, error: `Erro HTTP ${response.status}: ${text.slice(0, 150)}` };
    }
    return { ok: true, detail: text.slice(0, 200) };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
}

function notifyUser(title, message) {
  try {
    chrome.notifications.create({
      type: "basic",
      iconUrl: "icons/icon128.png",
      title,
      message,
    });
  } catch (e) {
    console.warn("Falha ao exibir notificação:", e);
  }
}

async function waitForTabLoaded(tabId, timeoutMs = 25000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      reject(new Error("Tempo esgotado ao carregar o Instagram."));
    }, timeoutMs);

    function listener(updatedId, info) {
      if (updatedId === tabId && info.status === "complete") {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        setTimeout(resolve, 1800);
      }
    }

    chrome.tabs.get(tabId, (tab) => {
      if (chrome.runtime.lastError) {
        clearTimeout(timer);
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      if (tab && tab.status === "complete") {
        clearTimeout(timer);
        setTimeout(resolve, 1000);
      } else {
        chrome.tabs.onUpdated.addListener(listener);
      }
    });
  });
}

async function runScheduledAutoScan(force = false) {
  if (autoScanInProgress) return { ok: false, error: "Já existe uma verificação automática em andamento." };

  const settings = await getSettings();
  const data = await chrome.storage.local.get(STORAGE_KEYS.LAST_AUTO_SCAN);
  const lastRun = data[STORAGE_KEYS.LAST_AUTO_SCAN] || 0;

  if (!force && !InstaRadarCore.isScheduledScanDue(settings, lastRun, Date.now())) {
    return { ok: true, skipped: true };
  }

  autoScanInProgress = true;
  let tempTabId = null;

  try {
    // Tenta usar uma aba do Instagram já aberta; se não houver, abre uma aba silenciosa em segundo plano.
    const existingTabs = await chrome.tabs.query({ url: "https://www.instagram.com/*" });
    let targetTabId;
    if (existingTabs.length > 0) {
      targetTabId = existingTabs[0].id;
    } else {
      const created = await chrome.tabs.create({
        url: "https://www.instagram.com/",
        active: false,
      });
      targetTabId = created.id;
      tempTabId = created.id;
      await waitForTabLoaded(targetTabId);
    }

    // Dispara escaneamento silencioso no content script
    const result = await chrome.tabs.sendMessage(targetTabId, {
      type: "IGP_RUN_SILENT_SCAN",
    });

    if (!result || !result.ok) {
      const reason = (result && result.error) || "Não foi possível ler o Instagram (verifique se você está logado).";
      await chrome.storage.local.set({
        [STORAGE_KEYS.LAST_AUTO_STATUS]: {
          timestamp: Date.now(),
          ok: false,
          message: reason,
        },
      });
      if (result && result.kind === "session_expired") {
        notifyUser(
          "InstaRadar — Faça login no Instagram",
          "A verificação automática não pôde rodar porque sua sessão no Instagram expirou."
        );
      }
      return { ok: false, error: reason };
    }

    await chrome.storage.local.set({
      [STORAGE_KEYS.LAST_AUTO_SCAN]: Date.now(),
      [STORAGE_KEYS.LAST_AUTO_STATUS]: {
        timestamp: Date.now(),
        ok: true,
        recentUnfollowersCount: result.recentUnfollowers.length,
        newFollowersCount: result.newFollowers.length,
        message: `Concluído: ${result.recentUnfollowers.length} unfollow(s) recente(s).`,
      },
    });

    const hasUnfollows = result.recentUnfollowers.length > 0;
    const shouldEmail =
      Boolean(settings.webhookUrl) &&
      (!settings.emailOnlyOnChanges || hasUnfollows || !result.hasBaseline);

    if (shouldEmail) {
      const payload = InstaRadarCore.buildEmailPayload({
        accountId: result.accountId,
        scanDateIso: new Date().toISOString(),
        followersCount: result.followersCount,
        followingCount: result.followingCount,
        nonFollowersCount: result.nonFollowersCount,
        fansCount: result.fansCount,
        recentUnfollowers: result.recentUnfollowers,
        newFollowers: result.newFollowers,
        isTest: false,
      });
      const emailRes = await sendWebhookEmail(settings.webhookUrl, payload);
      if (!emailRes.ok) {
        console.warn("Falha no envio do e-mail semanal:", emailRes.error);
      }
    }

    if (hasUnfollows) {
      const preview = result.recentUnfollowers
        .slice(0, 3)
        .map((u) => `@${u.username}`)
        .join(", ");
      const extra = result.recentUnfollowers.length > 3 ? ` e +${result.recentUnfollowers.length - 3}` : "";
      notifyUser(
        `InstaRadar: ${result.recentUnfollowers.length} unfollow(s) detectado(s)`,
        `Deixaram de seguir: ${preview}${extra}.`
      );
    }

    return { ok: true, result };
  } catch (err) {
    const msg = String(err && err.message ? err.message : err);
    await chrome.storage.local.set({
      [STORAGE_KEYS.LAST_AUTO_STATUS]: {
        timestamp: Date.now(),
        ok: false,
        message: msg,
      },
    });
    return { ok: false, error: msg };
  } finally {
    if (tempTabId !== null) {
      try {
        await chrome.tabs.remove(tempTabId);
      } catch {
        // Aba já foi fechada pelo usuário
      }
    }
    autoScanInProgress = false;
  }
}

chrome.runtime.onInstalled.addListener(() => {
  syncAlarm();
});

chrome.runtime.onStartup.addListener(() => {
  syncAlarm();
  setTimeout(() => runScheduledAutoScan(false), 15000);
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm && alarm.name === ALARM_NAME) {
    runScheduledAutoScan(false);
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || !msg.type) return false;

  if (msg.type === "IGP_SYNC_ALARM") {
    syncAlarm().then(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg.type === "IGP_SEND_EMAIL") {
    sendWebhookEmail(msg.webhookUrl, msg.payload).then(sendResponse);
    return true;
  }

  if (msg.type === "IGP_RUN_AUTO_SCAN_NOW") {
    runScheduledAutoScan(true).then(sendResponse);
    return true;
  }

  if (msg.type === "IGP_OPEN_PANEL") {
    (async () => {
      try {
        const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (activeTab && activeTab.url && activeTab.url.startsWith("https://www.instagram.com/")) {
          await chrome.tabs.sendMessage(activeTab.id, { type: "IGP_TOGGLE_PANEL", open: true });
          sendResponse({ ok: true });
          return;
        }
        const igTabs = await chrome.tabs.query({ url: "https://www.instagram.com/*" });
        if (igTabs.length > 0) {
          await chrome.tabs.update(igTabs[0].id, { active: true });
          await chrome.tabs.sendMessage(igTabs[0].id, { type: "IGP_TOGGLE_PANEL", open: true });
          sendResponse({ ok: true });
          return;
        }
        const newTab = await chrome.tabs.create({ url: "https://www.instagram.com/", active: true });
        await waitForTabLoaded(newTab.id);
        await chrome.tabs.sendMessage(newTab.id, { type: "IGP_TOGGLE_PANEL", open: true });
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({ ok: false, error: String(err && err.message ? err.message : err) });
      }
    })();
    return true;
  }

  return false;
});
