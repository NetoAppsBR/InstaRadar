/* global chrome, InstaRadarCore */
(function () {
  "use strict";
  if (window.__INSTARADAR_LOADED__) return;
  window.__INSTARADAR_LOADED__ = true;

  const Core = window.InstaRadarCore || window.InstaGuardCore;
  const C = Core.CONSTANTS;

  const webSessionId = [0, 0, 0]
    .map(() => Math.random().toString(36).slice(2, 8).padEnd(6, "0"))
    .join(":");

  let wwwClaim = null;
  let cachedTokens = null;

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  function getCookie(name) {
    const value = `; ${document.cookie}`;
    const parts = value.split(`; ${name}=`);
    if (parts.length !== 2) return null;
    return parts.pop().split(";").shift() || null;
  }

  function getWwwClaim() {
    if (wwwClaim === null) {
      try {
        wwwClaim = sessionStorage.getItem("www-claim-v2") || "0";
      } catch {
        wwwClaim = "0";
      }
    }
    return wwwClaim;
  }

  function rememberWwwClaim(res) {
    const claim = res.headers.get("x-ig-set-www-claim");
    if (claim) {
      wwwClaim = claim;
      try {
        sessionStorage.setItem("www-claim-v2", claim);
      } catch {
        // Ignora se sessionStorage não estiver disponível
      }
    }
  }

  function apiHeaders(extra = {}) {
    const csrftoken = getCookie("csrftoken") || "";
    const headers = Object.assign(
      {
        "X-IG-App-ID": C.INSTAGRAM_WEB_APP_ID,
        "X-ASBD-ID": C.INSTAGRAM_ASBD_ID,
        "X-IG-WWW-Claim": getWwwClaim(),
        "X-Web-Session-ID": webSessionId,
        "X-Requested-With": "XMLHttpRequest",
        Accept: "*/*",
      },
      extra
    );
    if (csrftoken) headers["X-CSRFToken"] = csrftoken;
    return headers;
  }

  function tokensFromHtml(html) {
    const fbDtsg =
      (/"DTSGInitialData",\[\],\{"token":"([^"]+)"/.exec(html) || [])[1] ||
      (/"dtsg":\{"token":"([^"]+)"/.exec(html) || [])[1];
    const lsd = (/"LSD",\[\],\{"token":"([^"]+)"/.exec(html) || [])[1];
    if (!fbDtsg || !lsd) return null;
    const rev = (/"client_revision":(\d+)/.exec(html) || [])[1];
    return { fbDtsg, lsd, revision: rev };
  }

  async function getWebSessionTokens() {
    if (cachedTokens) return cachedTokens;
    cachedTokens = tokensFromHtml(document.documentElement.innerHTML);
    if (!cachedTokens) {
      try {
        const res = await fetch("https://www.instagram.com/", { credentials: "same-origin" });
        cachedTokens = tokensFromHtml(await res.text());
      } catch {
        cachedTokens = null;
      }
    }
    return cachedTokens;
  }

  function findFriendshipStatus(node) {
    if (!node || typeof node !== "object") return undefined;
    if (node.friendship_status && typeof node.friendship_status === "object") {
      return node.friendship_status;
    }
    for (const val of Object.values(node)) {
      const found = findFriendshipStatus(val);
      if (found !== undefined) return found;
    }
    return undefined;
  }

  async function fetchFriendshipsPage(viewerId, kind, maxId, count) {
    const base = `https://www.instagram.com/api/v1/friendships/${viewerId}/${kind}/?count=${count || 50}&search_surface=follow_list_page`;
    const url = maxId ? `${base}&max_id=${encodeURIComponent(maxId)}` : base;
    const res = await fetch(url, {
      credentials: "same-origin",
      headers: apiHeaders(),
    });
    rememberWwwClaim(res);
    const text = await res.text().catch(() => "");
    const classified = Core.classifyApiResponse(
      res.status,
      text,
      res.headers.get("content-type")
    );
    return classified;
  }

  async function isStillFollowing(viewerId, user) {
    const url = `https://www.instagram.com/api/v1/friendships/${viewerId}/following/?count=12&query=${encodeURIComponent(user.username)}&search_surface=follow_list_page`;
    try {
      const res = await fetch(url, { credentials: "same-origin", headers: apiHeaders() });
      rememberWwwClaim(res);
      const text = await res.text().catch(() => "");
      const classified = Core.classifyApiResponse(res.status, text, res.headers.get("content-type"));
      if (!classified.ok) return null;
      const target = user.username.toLowerCase();
      return (classified.data.users || []).some((u) => {
        const { ids, username } = Core.extractUserIdentities(u);
        return ids.includes(user.id) || username === target;
      });
    } catch {
      return null;
    }
  }

  async function unfollowUser(viewerId, user) {
    const csrftoken = getCookie("csrftoken");
    if (!csrftoken) {
      return { outcome: "session_expired", detail: "Token de sessão ausente. Faça login novamente." };
    }
    const tokens = await getWebSessionTokens();
    if (!tokens) {
      return { outcome: "failed", detail: "Não foi possível obter os tokens da página. Recarregue o Instagram." };
    }

    const body = new URLSearchParams({
      container_module: "profile",
      nav_chain: "PolarisProfilePostsTabRoot:profilePage:1:via_cold_start",
      user_id: user.id,
      jazoest: Core.jazoest(tokens.fbDtsg),
      fb_dtsg: tokens.fbDtsg,
    });

    const extra = {
      "Content-Type": "application/x-www-form-urlencoded",
      "X-CSRFToken": csrftoken,
    };
    if (tokens.revision) extra["X-Instagram-AJAX"] = tokens.revision;

    const res = await fetch(`https://www.instagram.com/api/v1/friendships/destroy/${user.id}/`, {
      method: "POST",
      credentials: "same-origin",
      headers: apiHeaders(extra),
      body: body.toString(),
    });
    rememberWwwClaim(res);
    const text = await res.text().catch(() => "");
    const classified = Core.classifyApiResponse(res.status, text, res.headers.get("content-type"));

    if (!classified.ok) {
      if (classified.kind === "rate_limit" || classified.kind === "not_json") {
        return { outcome: "blocked", detail: classified.detail };
      }
      if (classified.kind === "session_expired") {
        return { outcome: "session_expired", detail: classified.detail };
      }
      return { outcome: "failed", detail: classified.detail };
    }

    const fs = findFriendshipStatus(classified.data);
    if (fs && (fs.following === true || fs.outgoing_request === true)) {
      return { outcome: "failed", detail: "O Instagram manteve o perfil na lista de seguindo." };
    }
    if (fs && fs.following === false) {
      return { outcome: "unfollowed", detail: "Confirmado" };
    }

    const still = await isStillFollowing(viewerId, user);
    if (still === false) return { outcome: "unfollowed", detail: "Confirmado" };
    return { outcome: "failed", detail: "Não foi possível confirmar o unfollow." };
  }

  // ── Storage Helpers (escopados por conta ds_user_id) ────────────────────────
  function scopedKey(prefix, viewerId) {
    return `${prefix}_${viewerId || "default"}`;
  }

  async function loadSettings() {
    const res = await chrome.storage.local.get("igp_settings");
    return Object.assign({}, C.DEFAULT_SETTINGS, res.igp_settings || {});
  }

  async function saveSettings(settings) {
    await chrome.storage.local.set({ igp_settings: settings });
    chrome.runtime.sendMessage({ type: "IGP_SYNC_ALARM" });
  }

  async function loadAccountData(viewerId) {
    const kSnap = scopedKey("igp_snapshot", viewerId);
    const kPrev = scopedKey("igp_prev_followers", viewerId);
    const kWhite = scopedKey("igp_whitelist", viewerId);
    const kResume = scopedKey("igp_resume", viewerId);
    const kBlocked = scopedKey("igp_blocked_until", viewerId);
    const kDaily = scopedKey("igp_daily_unfollows", viewerId);
    const res = await chrome.storage.local.get([kSnap, kPrev, kWhite, kResume, kBlocked, kDaily]);
    return {
      snapshot: res[kSnap] || null,
      prevFollowers: res[kPrev] || [],
      whitelist: res[kWhite] || [],
      resume: res[kResume] || null,
      blockedUntil: Number(res[kBlocked] || 0),
      dailyUnfollows: res[kDaily] || null,
    };
  }

  async function saveWhitelist(viewerId, list) {
    const deduped = Core.deduplicateUsers(list);
    await chrome.storage.local.set({ [scopedKey("igp_whitelist", viewerId)]: deduped });
    return deduped;
  }

  async function setBlockedUntil(viewerId, ts) {
    await chrome.storage.local.set({ [scopedKey("igp_blocked_until", viewerId)]: ts });
  }

  async function saveResumeState(viewerId, resumeObj) {
    const key = scopedKey("igp_resume", viewerId);
    if (!resumeObj) {
      await chrome.storage.local.remove(key);
    } else {
      await chrome.storage.local.set({ [key]: resumeObj });
    }
  }

  // ── Motor de Escaneamento (suporta modo interativo e modo silencioso semanal) ─
  let activeAbort = false;
  let activePaused = false;

  async function executeScan({ silent = false, resumeData = null, onProgress = () => {} } = {}) {
    const viewerId = getCookie("ds_user_id");
    if (!viewerId) {
      return {
        ok: false,
        kind: "session_expired",
        error: "Você não está logado no Instagram neste navegador.",
      };
    }

    const settings = await loadSettings();
    const accountData = await loadAccountData(viewerId);

    if (accountData.blockedUntil > Date.now()) {
      const mins = Math.ceil((accountData.blockedUntil - Date.now()) / 60000);
      return {
        ok: false,
        kind: "rate_limit",
        error: `Pausa de proteção ativa (${mins} min restantes) devido a alerta recente do Instagram.`,
      };
    }

    activeAbort = false;
    activePaused = false;

    let phase = (resumeData && resumeData.phase) || "followers";
    let maxId = (resumeData && resumeData.maxId) || undefined;
    const followers = resumeData && Array.isArray(resumeData.followers) ? [...resumeData.followers] : [];
    const following = resumeData && Array.isArray(resumeData.following) ? [...resumeData.following] : [];
    let requestsSinceLongSleep = 0;

    async function walkList(kind, targetArr, pageLimit) {
      let pages = 0;
      while (true) {
        if (activeAbort) return { ok: false, kind: "aborted", error: "Escaneamento cancelado pelo usuário." };
        while (activePaused && !activeAbort) {
          onProgress({ phase: kind, count: targetArr.length, paused: true });
          await sleep(800);
        }
        if (getCookie("ds_user_id") !== viewerId) {
          return { ok: false, kind: "account_changed", error: "A conta do Instagram foi trocada durante a leitura." };
        }

        const res = await fetchFriendshipsPage(viewerId, kind, maxId, settings.usersPerSearchCycle || 50);
        if (!res.ok) {
          // Freio de emergência imediato: salva ponto de retomada e ativa cooldown se for limite
          await saveResumeState(viewerId, {
            phase: kind,
            maxId,
            followers,
            following,
            savedAt: Date.now(),
          });
          if (res.kind === "rate_limit" || res.kind === "not_json") {
            await setBlockedUntil(viewerId, Date.now() + C.BLOCKED_COOLDOWN_MS);
          }
          return { ok: false, kind: res.kind, error: res.detail };
        }

        const page = res.data;
        const users = (page.users || []).map(Core.normalizeUser);
        targetArr.push(...users);

        onProgress({
          phase: kind,
          count: targetArr.length,
          paused: false,
        });

        const hasMore = Boolean(page.next_max_id) && page.has_more !== false;
        if (!hasMore || users.length === 0) {
          maxId = undefined;
          return { ok: true };
        }

        pages++;
        if (pages >= pageLimit || page.next_max_id === maxId) {
          return { ok: false, kind: "cursor_limit", error: "Limite de segurança de páginas atingido." };
        }

        maxId = page.next_max_id;

        // Salva ponto de retomada a cada 3 páginas
        if (pages % 3 === 0) {
          await saveResumeState(viewerId, {
            phase: kind,
            maxId,
            followers,
            following,
            savedAt: Date.now(),
          });
        }

        requestsSinceLongSleep++;
        if (requestsSinceLongSleep >= C.CHECKS_BEFORE_LONG_SLEEP) {
          requestsSinceLongSleep = 0;
          const longWait = Core.humanDelayMs(settings.timeToWaitAfterLongCycle || 12000, 0.25);
          onProgress({
            phase: kind,
            count: targetArr.length,
            note: `Pausa de segurança (${Math.round(longWait / 1000)}s)...`,
          });
          await sleep(longWait);
        } else {
          await sleep(Core.humanDelayMs(settings.timeBetweenSearchCycles || 1500, 0.35));
        }
      }
    }

    if (phase === "followers") {
      const r1 = await walkList("followers", followers, C.FOLLOWERS_PAGE_SAFETY_LIMIT);
      if (!r1.ok) return r1;
      phase = "following";
      maxId = undefined;
    }

    const r2 = await walkList("following", following, C.FOLLOWING_PAGE_SAFETY_LIMIT);
    if (!r2.ok) return r2;

    // Limpa checkpoint de retomada pois terminou 100%
    await saveResumeState(viewerId, null);

    const analysis = Core.analyzeRelationships(followers, following);
    const previousBaseline =
      accountData.snapshot && Array.isArray(accountData.snapshot.followers)
        ? accountData.snapshot.followers
        : accountData.prevFollowers;

    const diff = Core.computeFollowerDiff(previousBaseline, analysis.followers);

    const newSnapshot = {
      timestamp: Date.now(),
      previousTimestamp: accountData.snapshot ? accountData.snapshot.timestamp : null,
      followersCount: analysis.followersCount,
      followingCount: analysis.followingCount,
      mutualsCount: analysis.mutualsCount,
      nonFollowers: analysis.nonFollowers,
      fans: analysis.fans,
      followers: analysis.followers,
      hasBaseline: diff.hasBaseline,
      recentUnfollowers: diff.recentUnfollowers,
      newFollowers: diff.newFollowers,
    };

    await chrome.storage.local.set({
      [scopedKey("igp_snapshot", viewerId)]: newSnapshot,
      [scopedKey("igp_prev_followers", viewerId)]: analysis.followers,
    });

    if (!silent && settings.webhookUrl && !settings.emailOnlyOnChanges) {
      // No modo manual, o usuário também tem botão dedicado para enviar relatório por e-mail
    }

    return {
      ok: true,
      accountId: viewerId,
      followersCount: analysis.followersCount,
      followingCount: analysis.followingCount,
      nonFollowersCount: analysis.nonFollowers.length,
      fansCount: analysis.fans.length,
      hasBaseline: diff.hasBaseline,
      recentUnfollowers: diff.recentUnfollowers,
      newFollowers: diff.newFollowers,
      snapshot: newSnapshot,
    };
  }

  // ── Interface do Painel Injetado (PT-BR) ───────────────────────────────────
  const uiState = {
    open: false,
    tab: "non_followers", // non_followers | recent_unfollowers | new_followers | fans | whitelist
    search: "",
    page: 1,
    sortBy: "az", // az | za | nopic_first | verified_first | private_first
    quickFilter: "all", // all | only_nopic | only_private | only_verified
    filters: {
      showVerified: true,
      showPrivate: true,
      showNoPic: true,
    },
    selectedIds: new Set(),
    lastClickedId: null,
    confirmUnfollowId: null,
    confirmUnfollowTimer: null,
    unfollowingUserId: null,
    scanning: false,
    unfollowing: false,
    progressText: "",
    progressPct: 0,
    snapshot: null,
    whitelist: [],
    resume: null,
    settings: Object.assign({}, C.DEFAULT_SETTINGS),
    dailyUnfollows: null,
    blockedUntil: 0,
    showSettings: false,
    toast: "",
    toastTimer: null,
  };

  function updateToastDom() {
    const root = document.getElementById("igp-root");
    if (!root) return;
    let el = root.querySelector(".igp-toast");
    if (!uiState.toast) {
      if (el) el.remove();
      return;
    }
    if (!el) {
      el = document.createElement("div");
      el.className = "igp-toast";
      root.appendChild(el);
    }
    el.textContent = uiState.toast;
  }

  function showToast(msg, duration = 4500) {
    uiState.toast = msg;
    if (uiState.toastTimer) clearTimeout(uiState.toastTimer);
    updateToastDom();
    uiState.toastTimer = setTimeout(() => {
      uiState.toast = "";
      updateToastDom();
    }, duration);
  }

  function clearConfirmUnfollow() {
    if (uiState.confirmUnfollowTimer) {
      clearTimeout(uiState.confirmUnfollowTimer);
      uiState.confirmUnfollowTimer = null;
    }
    uiState.confirmUnfollowId = null;
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function downloadText(content, filename, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  function getFilteredList() {
    const snap = uiState.snapshot;
    const whiteIndex = Core.buildUserIndex(uiState.whitelist);
    let source = [];

    if (uiState.tab === "whitelist") {
      source = uiState.whitelist;
    } else if (!snap) {
      source = [];
    } else if (uiState.tab === "non_followers") {
      source = (snap.nonFollowers || []).filter((u) => !Core.isInIndex(whiteIndex, u));
    } else if (uiState.tab === "recent_unfollowers") {
      source = snap.recentUnfollowers || [];
    } else if (uiState.tab === "new_followers") {
      source = snap.newFollowers || [];
    } else if (uiState.tab === "fans") {
      source = snap.fans || [];
    }

    const q = uiState.search.trim().toLowerCase();
    const filtered = source.filter((u) => {
      if (!uiState.filters.showVerified && u.is_verified) return false;
      if (!uiState.filters.showPrivate && u.is_private) return false;
      if (!uiState.filters.showNoPic && Core.isWithoutProfilePicture(u)) return false;
      if (uiState.quickFilter === "only_nopic" && !Core.isWithoutProfilePicture(u)) return false;
      if (uiState.quickFilter === "only_private" && !u.is_private) return false;
      if (uiState.quickFilter === "only_verified" && !u.is_verified) return false;
      if (q) {
        const match =
          u.username.toLowerCase().includes(q) ||
          (u.full_name || "").toLowerCase().includes(q);
        if (!match) return false;
      }
      return true;
    });

    return Core.sortUsers(filtered, uiState.sortBy);
  }

  async function refreshStateFromStorage() {
    const viewerId = getCookie("ds_user_id");
    uiState.settings = await loadSettings();
    const acc = await loadAccountData(viewerId);
    uiState.snapshot = acc.snapshot;
    uiState.whitelist = acc.whitelist;
    uiState.resume = acc.resume;
    uiState.blockedUntil = acc.blockedUntil;
    uiState.dailyUnfollows = acc.dailyUnfollows;
  }

  async function startUiScan(useResume = false) {
    if (uiState.scanning || uiState.unfollowing) return;
    uiState.scanning = true;
    uiState.progressPct = 5;
    uiState.progressText = useResume ? "Retomando escaneamento salvo..." : "Lendo lista de seguidores...";
    render();

    const res = await executeScan({
      silent: false,
      resumeData: useResume ? uiState.resume : null,
      onProgress: (info) => {
        if (info.paused) {
          uiState.progressText = `Pausado (${info.count} contas lidas até agora)...`;
        } else if (info.note) {
          uiState.progressText = info.note;
        } else if (info.phase === "followers") {
          uiState.progressPct = Math.min(48, Math.round(50 * (1 - 1 / (1 + info.count / 150))));
          uiState.progressText = `Etapa 1/2 — Lendo seus seguidores: ${info.count} encontrados...`;
        } else {
          uiState.progressPct = Math.min(98, 50 + Math.round(50 * (1 - 1 / (1 + info.count / 150))));
          uiState.progressText = `Etapa 2/2 — Conferindo quem você segue: ${info.count} verificados...`;
        }
        render();
      },
    });

    uiState.scanning = false;
    await refreshStateFromStorage();

    if (!res.ok) {
      uiState.progressText = "";
      showToast(`Interrompido com segurança: ${res.error}`, 7000);
      render();
      return;
    }

    uiState.progressPct = 100;
    uiState.progressText = "";
    uiState.selectedIds.clear();
    uiState.page = 1;

    if (res.hasBaseline && res.recentUnfollowers.length > 0) {
      showToast(
        `Escaneamento concluído! ${res.recentUnfollowers.length} pessoa(s) deixaram de seguir desde a última checagem.`,
        6000
      );
    } else {
      showToast("Escaneamento concluído com sucesso!", 4500);
    }
    render();
  }

  async function startBatchUnfollow() {
    if (uiState.scanning || uiState.unfollowing) return;
    const viewerId = getCookie("ds_user_id");
    if (!viewerId) {
      showToast("Faça login no Instagram primeiro.");
      return;
    }

    const list = getFilteredList().filter((u) => uiState.selectedIds.has(u.id));
    if (list.length === 0) {
      showToast("Selecione pelo menos uma conta na lista.");
      return;
    }

    const remaining = Core.getRemainingDailyUnfollows(
      uiState.dailyUnfollows,
      uiState.settings.dailyUnfollowLimit || 20
    );
    if (remaining <= 0) {
      showToast(
        `Limite diário de segurança (${uiState.settings.dailyUnfollowLimit || 20} unfollows/dia) já atingido hoje. Volte amanhã ou ajuste nas Configurações.`,
        6000
      );
      return;
    }

    const toProcess = list.slice(0, remaining);
    const msg =
      toProcess.length < list.length
        ? `Você selecionou ${list.length} contas, mas seu limite diário restante hoje é ${remaining}. Deseja deixar de seguir essas ${toProcess.length} contas agora?`
        : `Deseja deixar de seguir ${toProcess.length} conta(s) selecionada(s)?`;

    if (!window.confirm(msg)) return;

    uiState.unfollowing = true;
    activeAbort = false;
    let done = 0;
    let succeeded = 0;
    const removedIds = new Set();

    for (const user of toProcess) {
      if (activeAbort) break;
      done++;
      uiState.progressPct = Math.round((done / toProcess.length) * 100);
      uiState.progressText = `Deixando de seguir @${user.username} (${done}/${toProcess.length})...`;
      render();

      const res = await unfollowUser(viewerId, user);
      if (res.outcome === "unfollowed") {
        succeeded++;
        removedIds.add(user.id);
        uiState.selectedIds.delete(user.id);
        uiState.dailyUnfollows = Core.incrementDailyUnfollows(uiState.dailyUnfollows, 1);
        await chrome.storage.local.set({
          [scopedKey("igp_daily_unfollows", viewerId)]: uiState.dailyUnfollows,
        });
      } else if (res.outcome === "blocked") {
        await setBlockedUntil(viewerId, Date.now() + C.BLOCKED_COOLDOWN_MS);
        showToast(`FREIO DE EMERGÊNCIA ATIVADO: ${res.detail}. Processo parado para proteger sua conta.`, 8000);
        break;
      } else if (res.outcome === "session_expired") {
        showToast(res.detail, 6000);
        break;
      }

      if (done < toProcess.length && !activeAbort) {
        if (done % 5 === 0) {
          const wait = uiState.settings.timeToWaitAfterFiveUnfollows || 240000;
          uiState.progressText = `Pausa longa de segurança (${Math.round(wait / 60000)} min) após 5 ações...`;
          render();
          await sleep(wait);
        } else {
          await sleep(Core.humanDelayMs(uiState.settings.timeBetweenUnfollows || 5000, 0.3));
        }
      }
    }

    // Atualiza snapshot local removendo quem foi deixado de seguir
    if (uiState.snapshot && removedIds.size > 0) {
      uiState.snapshot.nonFollowers = (uiState.snapshot.nonFollowers || []).filter(
        (u) => !removedIds.has(u.id)
      );
      uiState.snapshot.followingCount = Math.max(0, (uiState.snapshot.followingCount || 0) - removedIds.size);
      await chrome.storage.local.set({
        [scopedKey("igp_snapshot", viewerId)]: uiState.snapshot,
      });
    }

    uiState.unfollowing = false;
    uiState.progressText = "";
    showToast(`Finalizado: ${succeeded} de ${done} conta(s) deixadas de seguir.`, 5000);
    render();
  }

  async function unfollowSingleUser(user) {
    if (uiState.scanning || uiState.unfollowing || uiState.unfollowingUserId) return;
    const viewerId = getCookie("ds_user_id");
    if (!viewerId) {
      showToast("Faça login no Instagram primeiro.");
      return;
    }
    if (uiState.blockedUntil > Date.now()) {
      const mins = Math.ceil((uiState.blockedUntil - Date.now()) / 60000);
      showToast(`Pausa de proteção ativa (${mins} min restantes).`, 5000);
      return;
    }
    const remaining = Core.getRemainingDailyUnfollows(
      uiState.dailyUnfollows,
      uiState.settings.dailyUnfollowLimit || 20
    );
    if (remaining <= 0) {
      showToast(
        `Limite diário de segurança (${uiState.settings.dailyUnfollowLimit || 20} unfollows/dia) já atingido hoje.`,
        6000
      );
      return;
    }

    clearConfirmUnfollow();
    uiState.unfollowingUserId = user.id;
    const root = document.getElementById("igp-root");
    if (root) syncSingleUnfollowButtons(root);

    const res = await unfollowUser(viewerId, user);
    uiState.unfollowingUserId = null;

    if (res.outcome === "unfollowed") {
      uiState.selectedIds.delete(user.id);
      uiState.dailyUnfollows = Core.incrementDailyUnfollows(uiState.dailyUnfollows, 1);
      await chrome.storage.local.set({
        [scopedKey("igp_daily_unfollows", viewerId)]: uiState.dailyUnfollows,
      });
      if (uiState.snapshot) {
        uiState.snapshot.nonFollowers = (uiState.snapshot.nonFollowers || []).filter(
          (u) => u.id !== user.id
        );
        uiState.snapshot.followingCount = Math.max(0, (uiState.snapshot.followingCount || 0) - 1);
        await chrome.storage.local.set({
          [scopedKey("igp_snapshot", viewerId)]: uiState.snapshot,
        });
      }
      showToast(`Você deixou de seguir @${user.username}.`, 4000);
      render();
      return;
    }

    if (res.outcome === "blocked") {
      await setBlockedUntil(viewerId, Date.now() + C.BLOCKED_COOLDOWN_MS);
      uiState.blockedUntil = Date.now() + C.BLOCKED_COOLDOWN_MS;
      showToast(`FREIO DE EMERGÊNCIA ATIVADO: ${res.detail}.`, 8000);
      render();
      return;
    }

    showToast(`Não foi possível deixar de seguir @${user.username}: ${res.detail}`, 6000);
    const rootAfter = document.getElementById("igp-root");
    if (rootAfter) syncSingleUnfollowButtons(rootAfter);
  }

  function syncSelectionUI(root) {
    if (!root) return;
    const count = uiState.selectedIds.size;
    root.querySelectorAll(".igp-user-row[data-row-id]").forEach((row) => {
      const id = row.dataset.rowId;
      const checked = uiState.selectedIds.has(id);
      row.classList.toggle("selected", checked);
      const cb = row.querySelector("[data-sel-id]");
      if (cb && cb.checked !== checked) cb.checked = checked;
    });

    const clearBtn = root.querySelector("#igp-clear-sel");
    if (clearBtn) {
      clearBtn.disabled = count === 0;
      clearBtn.textContent = `Limpar (${count})`;
    }
    const bulkProtect = root.querySelector("#igp-bulk-protect");
    if (bulkProtect) bulkProtect.disabled = count === 0;
    const unfollowBtn = root.querySelector("#igp-unfollow-btn");
    if (unfollowBtn) {
      unfollowBtn.disabled = count === 0 || uiState.unfollowing || uiState.scanning;
      unfollowBtn.textContent = `Deixar de seguir (${count})`;
    }

    const floatingBar = root.querySelector("#igp-floating-bar");
    if (floatingBar) {
      floatingBar.classList.toggle("hidden", count === 0);
      const floatCount = floatingBar.querySelector("#igp-float-count");
      if (floatCount) {
        floatCount.textContent = `${count} selecionado${count === 1 ? "" : "s"}`;
      }
      const floatUnfollow = floatingBar.querySelector("#igp-float-unfollow");
      if (floatUnfollow) {
        floatUnfollow.disabled = count === 0 || uiState.unfollowing || uiState.scanning;
        floatUnfollow.textContent = `Deixar de seguir (${count})`;
      }
    }
  }

  function syncSingleUnfollowButtons(root) {
    if (!root) return;
    root.querySelectorAll("[data-unfollow-one-id]").forEach((btn) => {
      const id = btn.dataset.unfollowOneId;
      const isBusy = uiState.unfollowingUserId === id;
      const isConfirming = uiState.confirmUnfollowId === id;
      btn.disabled = uiState.unfollowing || uiState.scanning || Boolean(uiState.unfollowingUserId);
      btn.classList.toggle("igp-btn-danger", isConfirming);
      btn.classList.toggle("igp-btn-danger-outline", !isConfirming);
      btn.textContent = isBusy
        ? "Removendo..."
        : isConfirming
          ? "Tem certeza? Sim"
          : "Deixar de seguir";
    });
  }

  async function toggleWhitelistUser(user) {
    const viewerId = getCookie("ds_user_id");
    const exists = uiState.whitelist.some((w) => w.id === user.id || w.username === user.username);
    const next = exists
      ? uiState.whitelist.filter((w) => w.id !== user.id && w.username !== user.username)
      : [...uiState.whitelist, user];
    uiState.whitelist = await saveWhitelist(viewerId, next);
    uiState.selectedIds.delete(user.id);
    showToast(exists ? `@${user.username} removido da Lista de Proteção.` : `@${user.username} protegido na Lista de Proteção.`);
    render();
  }

  async function bulkAddSelectedToWhitelist() {
    const viewerId = getCookie("ds_user_id");
    const selected = getFilteredList().filter((u) => uiState.selectedIds.has(u.id));
    if (selected.length === 0) {
      showToast("Selecione as contas que deseja proteger primeiro.");
      return;
    }
    uiState.whitelist = await saveWhitelist(viewerId, [...uiState.whitelist, ...selected]);
    uiState.selectedIds.clear();
    showToast(`${selected.length} conta(s) adicionada(s) à Lista de Proteção.`);
    render();
  }

  async function sendManualEmailReport(isTest = false) {
    const url = uiState.settings.webhookUrl;
    if (!url) {
      showToast("Configure a URL do Google Apps Script nas Configurações primeiro.", 5000);
      return;
    }
    const snap = uiState.snapshot;
    const payload = Core.buildEmailPayload({
      accountId: getCookie("ds_user_id") || "teste",
      scanDateIso: new Date().toISOString(),
      followersCount: snap ? snap.followersCount : 120,
      followingCount: snap ? snap.followingCount : 100,
      nonFollowersCount: snap && snap.nonFollowers ? snap.nonFollowers.length : 5,
      fansCount: snap && snap.fans ? snap.fans.length : 25,
      recentUnfollowers: isTest
        ? [{ username: "exemplo_teste", full_name: "Conta de Teste" }]
        : (snap && snap.recentUnfollowers) || [],
      newFollowers: isTest
        ? [{ username: "novo_seguidor_teste", full_name: "Novo Seguidor Teste" }]
        : (snap && snap.newFollowers) || [],
      isTest,
    });

    showToast(isTest ? "Enviando e-mail de teste..." : "Enviando relatório para o seu e-mail...");
    chrome.runtime.sendMessage({ type: "IGP_SEND_EMAIL", webhookUrl: url, payload }, (res) => {
      if (res && res.ok) {
        showToast("E-mail enviado com sucesso! Confira sua caixa de entrada.", 5000);
      } else {
        showToast(`Erro ao enviar e-mail: ${(res && res.error) || "verifique a URL"}`, 7000);
      }
    });
  }

  function renderSettingsModal() {
    const s = uiState.settings;
    return `
      <div class="igp-modal-backdrop" id="igp-modal-backdrop">
        <div class="igp-modal">
          <h2>⚙️ Configurações do InstaRadar</h2>

          <div class="igp-section-title">Agendamento Automático e E-mail (Gmail)</div>
          <div class="igp-field">
            <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
              <input type="checkbox" id="igp-set-sched" ${s.scheduleEnabled ? "checked" : ""} />
              Ativar verificação periódica automática em segundo plano
            </label>
          </div>

          <div class="igp-grid-2">
            <div class="igp-field">
              <label>Frequência automática</label>
              <select id="igp-set-days">
                <option value="7" ${Number(s.scheduleIntervalDays) === 7 ? "selected" : ""}>Semanal (a cada 7 dias) — Recomendado</option>
                <option value="14" ${Number(s.scheduleIntervalDays) === 14 ? "selected" : ""}>Quinzenal (a cada 14 dias)</option>
                <option value="30" ${Number(s.scheduleIntervalDays) === 30 ? "selected" : ""}>Mensal (a cada 30 dias)</option>
                <option value="1" ${Number(s.scheduleIntervalDays) === 1 ? "selected" : ""}>Diário (a cada 1 dia)</option>
              </select>
            </div>
            <div class="igp-field">
              <label>Limite diário de unfollows</label>
              <input type="number" id="igp-set-daily" min="1" max="100" value="${s.dailyUnfollowLimit || 20}" />
            </div>
          </div>

          <div class="igp-field">
            <label>Link do Google Apps Script (para receber no seu Gmail)</label>
            <input type="url" id="igp-set-webhook" placeholder="https://script.google.com/macros/s/.../exec" value="${escapeHtml(s.webhookUrl || "")}" />
          </div>

          <div class="igp-field" style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <label style="display:flex;align-items:center;gap:8px;margin:0;cursor:pointer;">
              <input type="checkbox" id="igp-set-onlychanges" ${s.emailOnlyOnChanges ? "checked" : ""} />
              Enviar e-mail apenas quando houver novos unfollows
            </label>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <button class="igp-btn" id="igp-copy-gas-btn">📋 Copiar código Gmail</button>
              <button class="igp-btn" id="igp-test-email-btn">✉️ Testar e-mail</button>
            </div>
          </div>

          <hr style="border:none;border-top:1px solid #262c3f;margin:14px 0;" />

          <div class="igp-section-title">Tempos de Segurança (Anti-Bloqueio)</div>
          <div class="igp-grid-2">
            <div class="igp-field">
              <label>Pausa entre páginas (ms)</label>
              <input type="number" id="igp-set-searchms" min="800" max="10000" value="${s.timeBetweenSearchCycles}" />
            </div>
            <div class="igp-field">
              <label>Pausa entre unfollows (ms)</label>
              <input type="number" id="igp-set-unfollowms" min="3000" max="30000" value="${s.timeBetweenUnfollows}" />
            </div>
          </div>

          <hr style="border:none;border-top:1px solid #262c3f;margin:14px 0;" />

          <div class="igp-section-title">Lista de Proteção (Whitelist em massa)</div>
          <div class="igp-field">
            <label>Cole vários @usuários (um por linha ou separados por vírgula)</label>
            <textarea id="igp-bulk-whitelist" rows="3" placeholder="@amigo1&#10;@familia2"></textarea>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px;">
            <button class="igp-btn" id="igp-add-bulk-white">Adicionar à proteção</button>
            <button class="igp-btn" id="igp-export-white">Exportar JSON</button>
            <button class="igp-btn" id="igp-import-white-btn">Importar JSON</button>
            <input type="file" id="igp-import-white-file" accept=".json" style="display:none;" />
          </div>

          <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:10px;">
            <button class="igp-btn" id="igp-close-settings">Cancelar</button>
            <button class="igp-btn igp-btn-primary" id="igp-save-settings">Salvar Configurações</button>
          </div>
        </div>
      </div>
    `;
  }

  function render(options = {}) {
    let root = document.getElementById("igp-root");
    if (!uiState.open) {
      if (root) root.remove();
      return;
    }
    let prevListScroll = 0;
    let prevSidebarScroll = 0;
    if (root && !options.resetScroll) {
      const lw = root.querySelector(".igp-list-wrap");
      const sb = root.querySelector(".igp-sidebar");
      if (lw) prevListScroll = lw.scrollTop;
      if (sb) prevSidebarScroll = sb.scrollTop;
    }
    if (!root) {
      root = document.createElement("div");
      root.id = "igp-root";
      document.body.appendChild(root);
    }

    const snap = uiState.snapshot;
    const filtered = getFilteredList();
    const perPage = C.USERS_PER_PAGE;
    const maxPage = Math.max(1, Math.ceil(filtered.length / perPage));
    if (uiState.page > maxPage) uiState.page = maxPage;
    const pageUsers = filtered.slice((uiState.page - 1) * perPage, uiState.page * perPage);

    const whiteIndex = Core.buildUserIndex(uiState.whitelist);
    const nonFollowersCount = snap
      ? (snap.nonFollowers || []).filter((u) => !Core.isInIndex(whiteIndex, u)).length
      : 0;
    const recentCount = snap ? (snap.recentUnfollowers || []).length : 0;
    const newFollowersCount = snap ? (snap.newFollowers || []).length : 0;
    const fansCount = snap ? (snap.fans || []).length : 0;
    const remainingDaily = Core.getRemainingDailyUnfollows(
      uiState.dailyUnfollows,
      uiState.settings.dailyUnfollowLimit || 20
    );

    const tabTitles = {
      non_followers: "Não seguem de volta",
      recent_unfollowers: "Deixaram de seguir recentemente",
      new_followers: "Novos seguidores",
      fans: "Fãs (te seguem, você não segue)",
      whitelist: "Lista de proteção",
    };

    const canUnfollowTab = uiState.tab === "non_followers" || uiState.tab === "recent_unfollowers";
    const selCount = uiState.selectedIds.size;

    root.innerHTML = `
      <div class="igp-header">
        <div class="igp-brand">
          <img class="igp-brand-icon" src="${escapeHtml(chrome.runtime.getURL("icons/icon48.png"))}" alt="InstaRadar" />
          <span>InstaRadar</span>
          <span style="font-size:11.5px;color:#9ca3af;font-weight:400;">PT-BR</span>
        </div>
        <div class="igp-header-actions">
          ${
            uiState.resume && !uiState.scanning
              ? `<button class="igp-btn igp-btn-success" id="igp-resume-btn">▶ Retomar escaneamento</button>`
              : ""
          }
          <button class="igp-btn igp-btn-primary" id="igp-scan-btn" ${uiState.scanning || uiState.unfollowing ? "disabled" : ""}>
            ${uiState.scanning ? "Escaneando..." : "🔍 Escanear Agora"}
          </button>
          ${
            uiState.scanning
              ? `<button class="igp-btn" id="igp-pause-btn">${activePaused ? "▶ Continuar" : "⏸ Pausar"}</button>
                 <button class="igp-btn igp-btn-danger" id="igp-abort-btn">Parar</button>`
              : ""
          }
          ${
            uiState.unfollowing
              ? `<button class="igp-btn igp-btn-danger" id="igp-abort-btn">Parar Unfollows</button>`
              : ""
          }
          <button class="igp-btn" id="igp-email-now-btn" ${!snap ? "disabled" : ""}>✉️ Enviar Relatório</button>
          <button class="igp-btn" id="igp-settings-btn">⚙️ Configurações</button>
          <button class="igp-btn" id="igp-close-btn" title="Fechar (Esc)">✕ Fechar</button>
        </div>
      </div>

      ${
        uiState.scanning || uiState.unfollowing
          ? `
        <div class="igp-progress-wrap">
          <div style="display:flex;justify-content:space-between;font-size:12.5px;">
            <span>${escapeHtml(uiState.progressText)}</span>
            <strong>${uiState.progressPct}%</strong>
          </div>
          <div class="igp-progress-bar">
            <div class="igp-progress-fill" style="width:${uiState.progressPct}%"></div>
          </div>
        </div>`
          : ""
      }

      <div class="igp-body">
        <aside class="igp-sidebar">
          <div>
            <div class="igp-section-title">Filtros</div>
            <label class="igp-filter-item">
              <input type="checkbox" id="igp-f-verified" ${uiState.filters.showVerified ? "checked" : ""} />
              Mostrar verificados
            </label>
            <label class="igp-filter-item">
              <input type="checkbox" id="igp-f-private" ${uiState.filters.showPrivate ? "checked" : ""} />
              Mostrar contas privadas
            </label>
            <label class="igp-filter-item">
              <input type="checkbox" id="igp-f-nopic" ${uiState.filters.showNoPic ? "checked" : ""} />
              Mostrar sem foto de perfil
            </label>
          </div>

          <div>
            <div class="igp-section-title">Proteção Diária</div>
            <div class="igp-banner info" style="margin-bottom:0;">
              Restam <strong>${remainingDaily}</strong> de ${uiState.settings.dailyUnfollowLimit || 20} unfollows seguros hoje.<br/>
              <span style="opacity:0.85;">Agendamento: ${
                uiState.settings.scheduleEnabled
                  ? `Ativo (a cada ${uiState.settings.scheduleIntervalDays || 7} dias)`
                  : "Desligado"
              }</span>
            </div>
          </div>

          <div>
            <div class="igp-section-title">Exportar Aba Atual</div>
            <div style="display:flex;flex-direction:column;gap:8px;">
              <button class="igp-btn" id="igp-export-csv" ${filtered.length === 0 ? "disabled" : ""}>📊 Baixar Planilha (CSV)</button>
              <button class="igp-btn" id="igp-copy-list" ${filtered.length === 0 ? "disabled" : ""}>📋 Copiar @usuários</button>
            </div>
          </div>

          <div>
            <div class="igp-section-title">Atalhos</div>
            <div class="igp-shortcuts-box">
              <div><span class="igp-kbd">Esc</span> Fechar painel / modal</div>
              <div><span class="igp-kbd">/</span> Buscar @usuário</div>
              <div><span class="igp-kbd">Shift</span> + Clique: selecionar intervalo</div>
            </div>
          </div>

          ${
            snap
              ? `<div style="font-size:11.5px;color:#9ca3af;">
                  Último scan: ${new Date(snap.timestamp).toLocaleString("pt-BR")}
                </div>`
              : ""
          }
        </aside>

        <section class="igp-main">
          <div class="igp-stats-bar">
            <div class="igp-stat-card">
              <div class="igp-stat-label">Seguidores</div>
              <div class="igp-stat-val">${snap ? snap.followersCount : "—"}</div>
            </div>
            <div class="igp-stat-card">
              <div class="igp-stat-label">Seguindo</div>
              <div class="igp-stat-val">${snap ? snap.followingCount : "—"}</div>
            </div>
            <div class="igp-stat-card clickable" data-goto-tab="non_followers" title="Abrir aba Não seguem de volta">
              <div class="igp-stat-label">Não seguem de volta</div>
              <div class="igp-stat-val accent">${snap ? nonFollowersCount : "—"}</div>
            </div>
            <div class="igp-stat-card clickable" data-goto-tab="recent_unfollowers" title="Abrir aba Deixaram de seguir">
              <div class="igp-stat-label">Unfollows recentes</div>
              <div class="igp-stat-val accent">${snap ? recentCount : "—"}</div>
            </div>
            <div class="igp-stat-card clickable" data-goto-tab="new_followers" title="Abrir aba Novos seguidores">
              <div class="igp-stat-label">Novos seguidores</div>
              <div class="igp-stat-val green">${snap ? `+${newFollowersCount}` : "—"}</div>
            </div>
            <div class="igp-stat-card clickable" data-goto-tab="fans" title="Abrir aba Fãs">
              <div class="igp-stat-label">Fãs</div>
              <div class="igp-stat-val blue">${snap ? fansCount : "—"}</div>
            </div>
          </div>

          <div class="igp-tabs">
            <button class="igp-tab ${uiState.tab === "non_followers" ? "active" : ""}" data-tab="non_followers">
              Não seguem de volta <span class="igp-pill">${nonFollowersCount}</span>
            </button>
            <button class="igp-tab ${uiState.tab === "recent_unfollowers" ? "active" : ""}" data-tab="recent_unfollowers">
              Deixaram de seguir <span class="igp-pill">${recentCount}</span>
            </button>
            <button class="igp-tab ${uiState.tab === "new_followers" ? "active" : ""}" data-tab="new_followers">
              Novos seguidores <span class="igp-pill">${newFollowersCount}</span>
            </button>
            <button class="igp-tab ${uiState.tab === "fans" ? "active" : ""}" data-tab="fans">
              Fãs <span class="igp-pill">${fansCount}</span>
            </button>
            <button class="igp-tab ${uiState.tab === "whitelist" ? "active" : ""}" data-tab="whitelist">
              Lista de proteção <span class="igp-pill">${uiState.whitelist.length}</span>
            </button>
          </div>

          <div class="igp-toolbar">
            <div class="igp-toolbar-row">
              <div class="igp-toolbar-group" style="flex:1;min-width:240px;">
                <input type="text" class="igp-search" id="igp-search-input" placeholder="Buscar por @usuário ou nome... (atalho /)" value="${escapeHtml(uiState.search)}" />
                <select class="igp-select" id="igp-sort-select" title="Ordenar lista">
                  <option value="az" ${uiState.sortBy === "az" ? "selected" : ""}>Ordenar: A → Z</option>
                  <option value="za" ${uiState.sortBy === "za" ? "selected" : ""}>Ordenar: Z → A</option>
                  <option value="nopic_first" ${uiState.sortBy === "nopic_first" ? "selected" : ""}>Sem foto primeiro</option>
                  <option value="verified_first" ${uiState.sortBy === "verified_first" ? "selected" : ""}>Verificados primeiro</option>
                  <option value="private_first" ${uiState.sortBy === "private_first" ? "selected" : ""}>Privados primeiro</option>
                </select>
              </div>
              <div class="igp-chips">
                <button class="igp-chip ${uiState.quickFilter === "all" ? "active" : ""}" data-qfilter="all">Todos</button>
                <button class="igp-chip ${uiState.quickFilter === "only_nopic" ? "active" : ""}" data-qfilter="only_nopic">Só sem foto</button>
                <button class="igp-chip ${uiState.quickFilter === "only_private" ? "active" : ""}" data-qfilter="only_private">Só privados</button>
                <button class="igp-chip ${uiState.quickFilter === "only_verified" ? "active" : ""}" data-qfilter="only_verified">Só verificados</button>
              </div>
            </div>
            <div class="igp-toolbar-row">
              <div class="igp-toolbar-group">
                <button class="igp-btn" id="igp-sel-page" ${pageUsers.length === 0 ? "disabled" : ""}>Selecionar página</button>
                <button class="igp-btn" id="igp-sel-all" ${filtered.length === 0 ? "disabled" : ""}>Selecionar todos (${filtered.length})</button>
                ${
                  canUnfollowTab
                    ? `<button class="igp-btn" id="igp-sel-limit" ${filtered.length === 0 || remainingDaily <= 0 ? "disabled" : ""}>Até o limite (${remainingDaily})</button>`
                    : ""
                }
                <button class="igp-btn" id="igp-clear-sel" ${selCount === 0 ? "disabled" : ""}>Limpar (${selCount})</button>
              </div>
              <div class="igp-toolbar-group">
                ${
                  uiState.tab !== "whitelist"
                    ? `<button class="igp-btn" id="igp-bulk-protect" ${selCount === 0 ? "disabled" : ""}>🛡️ Proteger selecionados</button>`
                    : ""
                }
                ${
                  canUnfollowTab
                    ? `<button class="igp-btn igp-btn-danger" id="igp-unfollow-btn" ${selCount === 0 || uiState.unfollowing || uiState.scanning ? "disabled" : ""}>
                        Deixar de seguir (${selCount})
                      </button>`
                    : ""
                }
              </div>
            </div>
          </div>

          <div class="igp-list-wrap">
            ${
              uiState.blockedUntil > Date.now()
                ? `<div class="igp-banner danger">
                    <strong>Freio de emergência ativo:</strong> O Instagram pediu calma há pouco. Aguarde ${Math.ceil((uiState.blockedUntil - Date.now()) / 60000)} minuto(s) antes de novas ações.
                  </div>`
                : ""
            }
            ${
              (uiState.tab === "recent_unfollowers" || uiState.tab === "new_followers") && snap && !snap.hasBaseline
                ? `<div class="igp-banner info">
                    Este foi o seu <strong>primeiro escaneamento salvo</strong>. A partir do próximo escaneamento (manual ou semanal automático), as mudanças de seguidores aparecerão aqui!
                  </div>`
                : ""
            }
            ${
              !snap && uiState.tab !== "whitelist"
                ? `<div class="igp-empty">
                    <h3>Pronto para começar</h3>
                    <p>Clique em <strong>🔍 Escanear Agora</strong> lá em cima para ler seus seguidores com segurança.</p>
                  </div>`
                : pageUsers.length === 0
                  ? `<div class="igp-empty">
                      <h3>Nenhuma conta nesta aba</h3>
                      <p>Tente limpar a busca/filtros ou conferir outra aba.</p>
                    </div>`
                  : pageUsers
                      .map((u) => {
                        const isWhite = Core.isInIndex(whiteIndex, u);
                        const checked = uiState.selectedIds.has(u.id);
                        const isConfirming = uiState.confirmUnfollowId === u.id;
                        const isBusy = uiState.unfollowingUserId === u.id;
                        const profilePath = `/${encodeURIComponent(u.username)}/`;
                        return `
                          <div class="igp-user-row ${checked ? "selected" : ""}" data-row-id="${escapeHtml(u.id)}">
                            <div class="igp-user-left">
                              <input type="checkbox" class="igp-check" data-sel-id="${escapeHtml(u.id)}" ${checked ? "checked" : ""} aria-label="Selecionar @${escapeHtml(u.username)}" />
                              <a class="igp-avatar-link" href="${profilePath}" target="_blank" rel="noopener noreferrer" title="Abrir perfil de @${escapeHtml(u.username)}">
                                <img class="igp-avatar ${isWhite ? "whitelisted" : ""}" src="${escapeHtml(u.profile_pic_url)}" alt="" />
                              </a>
                              <div class="igp-user-meta">
                                <div class="igp-username-line">
                                  <a class="igp-username" href="${profilePath}" target="_blank" rel="noopener noreferrer">@${escapeHtml(u.username)}</a>
                                  <span class="igp-tags">
                                    ${u.is_verified ? `<span class="igp-tag verified">Verificado</span>` : ""}
                                    ${u.is_private ? `<span class="igp-tag private">Privado</span>` : ""}
                                  </span>
                                </div>
                                <div class="igp-fullname">${escapeHtml(u.full_name)}</div>
                              </div>
                              <div class="igp-protect-group">
                                <button type="button" class="igp-btn igp-btn-protect ${isWhite ? "protected" : ""}" data-white-id="${escapeHtml(u.id)}">
                                  ${isWhite ? "🛡️ Protegido" : "🛡️ Proteger"}
                                </button>
                                <span class="igp-help-wrap">
                                  <button type="button" class="igp-help-icon" aria-label="O que significa proteger?">?</button>
                                  <span class="igp-tooltip" role="tooltip">
                                    Adiciona este perfil à <strong>Lista de Proteção</strong> para nunca deixar de seguir por engano (ele sai da aba "Não seguem de volta").
                                  </span>
                                </span>
                              </div>
                            </div>
                            <div class="igp-user-actions">
                              ${
                                canUnfollowTab
                                  ? `<button type="button" class="igp-btn ${isConfirming ? "igp-btn-danger" : "igp-btn-danger-outline"} igp-btn-unfollow-one" data-unfollow-one-id="${escapeHtml(u.id)}" ${uiState.unfollowing || uiState.scanning || Boolean(uiState.unfollowingUserId) ? "disabled" : ""}>
                                      ${isBusy ? "Removendo..." : isConfirming ? "Tem certeza? Sim" : "Deixar de seguir"}
                                    </button>`
                                  : ""
                              }
                            </div>
                          </div>
                        `;
                      })
                      .join("")
            }
          </div>

          <div class="igp-floating-bar ${selCount === 0 ? "hidden" : ""}" id="igp-floating-bar">
            <span class="igp-floating-count" id="igp-float-count">${selCount} selecionado${selCount === 1 ? "" : "s"}</span>
            ${
              uiState.tab !== "whitelist"
                ? `<button type="button" class="igp-btn" id="igp-float-protect">🛡️ Proteger selecionados</button>`
                : ""
            }
            ${
              canUnfollowTab
                ? `<button type="button" class="igp-btn igp-btn-danger" id="igp-float-unfollow" ${uiState.unfollowing || uiState.scanning ? "disabled" : ""}>Deixar de seguir (${selCount})</button>`
                : ""
            }
            <button type="button" class="igp-btn" id="igp-float-clear">Limpar</button>
          </div>

          <div class="igp-pagination">
            <button class="igp-btn" id="igp-prev-page" ${uiState.page <= 1 ? "disabled" : ""}>← Anterior</button>
            <span style="font-size:13px;color:#cbd5e1;">Página ${uiState.page} de ${maxPage} (${filtered.length} contas)</span>
            <button class="igp-btn" id="igp-next-page" ${uiState.page >= maxPage ? "disabled" : ""}>Próxima →</button>
          </div>
        </section>
      </div>

      ${uiState.showSettings ? renderSettingsModal() : ""}
      ${uiState.toast ? `<div class="igp-toast">${escapeHtml(uiState.toast)}</div>` : ""}
    `;

    if (!options.resetScroll) {
      const lwNext = root.querySelector(".igp-list-wrap");
      const sbNext = root.querySelector(".igp-sidebar");
      if (lwNext) lwNext.scrollTop = prevListScroll;
      if (sbNext) sbNext.scrollTop = prevSidebarScroll;
    }

    bindEvents(root, pageUsers, filtered, tabTitles[uiState.tab], remainingDaily);
  }

  function getGmailScriptCode() {
    return [
      "/**",
      " * InstaRadar — Script Gratuito de Envio de E-mail (Google Apps Script)",
      " * 1. Acesse script.google.com e clique em Novo projeto.",
      " * 2. Apague o código inicial, cole TODO este código e salve.",
      " * 3. Clique em Implantar -> Nova implantação -> tipo App da Web.",
      " * 4. Executar como: Eu (seu e-mail) | Quem pode acessar: Qualquer pessoa.",
      " * 5. Autorize, copie a URL gerada e cole nas Configurações do InstaRadar.",
      " */",
      "function doPost(e) {",
      "  try {",
      "    var raw = (e && e.postData && e.postData.contents) ? e.postData.contents : \"{}\";",
      "    var data = JSON.parse(raw);",
      "    var recipient = Session.getActiveUser().getEmail();",
      "    var summary = data.summary || {};",
      "    var unfollowers = data.recentUnfollowers || [];",
      "    var newFollowers = data.newFollowers || [];",
      "    var isTest = Boolean(data.isTest);",
      "    var dateFormatted = Utilities.formatDate(new Date(data.scanDate || new Date().toISOString()), \"America/Sao_Paulo\", \"dd/MM/yyyy 'às' HH:mm\");",
      "    var subject = isTest ? \"[InstaRadar] E-mail de teste funcionando!\" : \"[InstaRadar] Relatório: \" + unfollowers.length + \" pessoa(s) deixaram de seguir\";",
      "    var unfollowItemsHtml = unfollowers.length > 0 ? unfollowers.map(function (u) {",
      "      var name = u.full_name ? \" (\" + escapeHtml_(u.full_name) + \")\" : \"\";",
      "      return '<li style=\"margin-bottom:6px;\"><a href=\"' + escapeHtml_(u.url) + '\" style=\"color:#ec4899;font-weight:bold;text-decoration:none;\">@' + escapeHtml_(u.username) + '</a>' + name + '</li>';",
      "    }).join(\"\") : '<li style=\"color:#6b7280;\">Ninguém deixou de seguir desde a última checagem.</li>';",
      "    var newFollowerItemsHtml = newFollowers.length > 0 ? newFollowers.slice(0, 30).map(function (u) {",
      "      var name = u.full_name ? \" (\" + escapeHtml_(u.full_name) + \")\" : \"\";",
      "      return '<li style=\"margin-bottom:4px;\"><a href=\"' + escapeHtml_(u.url) + '\" style=\"color:#059669;font-weight:bold;text-decoration:none;\">@' + escapeHtml_(u.username) + '</a>' + name + '</li>';",
      "    }).join(\"\") : '<li style=\"color:#6b7280;\">Nenhum novo seguidor neste período.</li>';",
      "    var htmlBody = '<div style=\"font-family:Arial,sans-serif;max-width:580px;margin:0 auto;color:#1f2937;background:#ffffff;border:1px solid #e5e7eb;border-radius:12px;overflow:hidden;\">' +",
      "      '<div style=\"background:linear-gradient(135deg,#6366f1,#ec4899);padding:18px 22px;color:#ffffff;\">' +",
      "      '<h2 style=\"margin:0;font-size:19px;\">InstaRadar — Relatório de Seguidores</h2>' +",
      "      '<p style=\"margin:4px 0 0;font-size:12px;opacity:0.9;\">Verificação em ' + dateFormatted + (isTest ? \" (MODO TESTE)\" : \"\") + '</p></div>' +",
      "      '<div style=\"padding:20px 22px;\">' +",
      "      '<table style=\"width:100%;border-collapse:collapse;margin-bottom:18px;font-size:13px;\">' +",
      "      '<tr><td style=\"padding:8px;background:#f9fafb;border:1px solid #e5e7eb;\"><strong>Seguidores:</strong> ' + (summary.followersCount || 0) + '</td><td style=\"padding:8px;background:#f9fafb;border:1px solid #e5e7eb;\"><strong>Seguindo:</strong> ' + (summary.followingCount || 0) + '</td></tr>' +",
      "      '<tr><td style=\"padding:8px;background:#f9fafb;border:1px solid #e5e7eb;\"><strong>Não seguem de volta:</strong> ' + (summary.nonFollowersCount || 0) + '</td><td style=\"padding:8px;background:#f9fafb;border:1px solid #e5e7eb;\"><strong>Fãs:</strong> ' + (summary.fansCount || 0) + '</td></tr></table>' +",
      "      '<h3 style=\"font-size:15px;margin:0 0 8px;color:#be185d;\">Deixaram de seguir (' + unfollowers.length + ')</h3><ul style=\"padding-left:18px;margin:0 0 18px;font-size:14px;\">' + unfollowItemsHtml + '</ul>' +",
      "      '<h3 style=\"font-size:15px;margin:0 0 8px;color:#047857;\">Novos seguidores (' + newFollowers.length + ')</h3><ul style=\"padding-left:18px;margin:0;font-size:14px;\">' + newFollowerItemsHtml + '</ul>' +",
      "      '</div></div>';",
      "    GmailApp.sendEmail(recipient, subject, \"Veja o relatório do InstaRadar em HTML.\", { htmlBody: htmlBody, name: \"InstaRadar\" });",
      "    return ContentService.createTextOutput(JSON.stringify({ ok: true })).setMimeType(ContentService.MimeType.JSON);",
      "  } catch (err) {",
      "    return ContentService.createTextOutput(JSON.stringify({ ok: false, error: String(err) })).setMimeType(ContentService.MimeType.JSON);",
      "  }",
      "}",
      "function escapeHtml_(str) {",
      "  return String(str || \"\").replace(/&/g, \"&amp;\").replace(/</g, \"&lt;\").replace(/>/g, \"&gt;\").replace(/\"/g, \"&quot;\");",
      "}",
    ].join("\n");
  }

  function bindEvents(root, pageUsers, filtered, tabLabel, remainingDaily) {
    const on = (id, ev, fn) => {
      const el = root.querySelector(`#${id}`);
      if (el) el.addEventListener(ev, fn);
    };

    function switchTab(nextTab) {
      if (!nextTab || uiState.tab === nextTab) return;
      uiState.tab = nextTab;
      uiState.page = 1;
      uiState.selectedIds.clear();
      uiState.lastClickedId = null;
      clearConfirmUnfollow();
      render({ resetScroll: true });
    }

    on("igp-close-btn", "click", () => {
      clearConfirmUnfollow();
      uiState.open = false;
      render();
    });

    on("igp-scan-btn", "click", () => startUiScan(false));
    on("igp-resume-btn", "click", () => startUiScan(true));
    on("igp-pause-btn", "click", () => {
      activePaused = !activePaused;
      render();
    });
    on("igp-abort-btn", "click", () => {
      activeAbort = true;
      showToast("Interrompendo operação...");
    });

    on("igp-email-now-btn", "click", () => sendManualEmailReport(false));

    on("igp-settings-btn", "click", () => {
      uiState.showSettings = true;
      render();
    });

    on("igp-f-verified", "change", (e) => {
      uiState.filters.showVerified = e.target.checked;
      uiState.page = 1;
      render();
    });
    on("igp-f-private", "change", (e) => {
      uiState.filters.showPrivate = e.target.checked;
      uiState.page = 1;
      render();
    });
    on("igp-f-nopic", "change", (e) => {
      uiState.filters.showNoPic = e.target.checked;
      uiState.page = 1;
      render();
    });

    on("igp-sort-select", "change", (e) => {
      uiState.sortBy = e.target.value;
      uiState.page = 1;
      render({ resetScroll: true });
    });

    root.querySelectorAll("[data-qfilter]").forEach((chip) => {
      chip.addEventListener("click", () => {
        uiState.quickFilter = chip.dataset.qfilter;
        uiState.page = 1;
        render({ resetScroll: true });
      });
    });

    const searchInput = root.querySelector("#igp-search-input");
    if (searchInput) {
      searchInput.addEventListener("input", (e) => {
        uiState.search = e.target.value;
        uiState.page = 1;
        render();
        const nextInput = document.querySelector("#igp-search-input");
        if (nextInput) {
          nextInput.focus();
          nextInput.setSelectionRange(nextInput.value.length, nextInput.value.length);
        }
      });
    }

    root.querySelectorAll(".igp-tab").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

    root.querySelectorAll("[data-goto-tab]").forEach((card) => {
      card.addEventListener("click", () => switchTab(card.dataset.gotoTab));
    });

    // Seleção rápida sem recriar o DOM (zero pulo de scroll)
    on("igp-sel-page", "click", () => {
      pageUsers.forEach((u) => uiState.selectedIds.add(u.id));
      syncSelectionUI(root);
      showToast(`${pageUsers.length} conta(s) desta página selecionadas.`, 2500);
    });

    on("igp-sel-all", "click", () => {
      filtered.forEach((u) => uiState.selectedIds.add(u.id));
      syncSelectionUI(root);
      showToast(`Todas as ${filtered.length} conta(s) desta aba foram selecionadas.`, 3000);
    });

    on("igp-sel-limit", "click", () => {
      const cap = Math.max(0, Number(remainingDaily || 0));
      if (cap <= 0) {
        showToast("Seu limite diário de unfollows já foi atingido hoje.");
        return;
      }
      uiState.selectedIds.clear();
      const slice = filtered.slice(0, cap);
      slice.forEach((u) => uiState.selectedIds.add(u.id));
      syncSelectionUI(root);
      showToast(`${slice.length} conta(s) selecionadas (até o limite seguro de hoje).`, 3000);
    });

    const clearSelection = () => {
      uiState.selectedIds.clear();
      uiState.lastClickedId = null;
      syncSelectionUI(root);
    };
    on("igp-clear-sel", "click", clearSelection);
    on("igp-float-clear", "click", clearSelection);

    on("igp-bulk-protect", "click", () => bulkAddSelectedToWhitelist());
    on("igp-float-protect", "click", () => bulkAddSelectedToWhitelist());
    on("igp-unfollow-btn", "click", () => startBatchUnfollow());
    on("igp-float-unfollow", "click", () => startBatchUnfollow());

    on("igp-export-csv", "click", () => {
      const csv = Core.buildCsvContent(filtered, tabLabel);
      downloadText(csv, `instaradar_${uiState.tab}_${Core.getTodayKey()}.csv`, "text/csv;charset=utf-8");
      showToast("Planilha CSV baixada com sucesso!");
    });

    on("igp-copy-list", "click", async () => {
      const text = filtered.map((u) => `@${u.username}`).join("\n");
      await navigator.clipboard.writeText(text);
      showToast(`${filtered.length} @usuários copiados para a área de transferência!`);
    });

    on("igp-prev-page", "click", () => {
      if (uiState.page > 1) {
        uiState.page--;
        uiState.lastClickedId = null;
        render({ resetScroll: true });
      }
    });
    on("igp-next-page", "click", () => {
      uiState.page++;
      uiState.lastClickedId = null;
      render({ resetScroll: true });
    });

    const userMap = new Map(pageUsers.map((u) => [u.id, u]));
    const pageIds = pageUsers.map((u) => u.id);

    function applySelectionToggle(targetId, desiredChecked, shiftKey) {
      if (shiftKey && uiState.lastClickedId && pageIds.includes(uiState.lastClickedId)) {
        const fromIdx = pageIds.indexOf(uiState.lastClickedId);
        const toIdx = pageIds.indexOf(targetId);
        if (fromIdx !== -1 && toIdx !== -1) {
          const start = Math.min(fromIdx, toIdx);
          const end = Math.max(fromIdx, toIdx);
          for (let i = start; i <= end; i++) {
            if (desiredChecked) uiState.selectedIds.add(pageIds[i]);
            else uiState.selectedIds.delete(pageIds[i]);
          }
        }
      } else {
        if (desiredChecked) uiState.selectedIds.add(targetId);
        else uiState.selectedIds.delete(targetId);
      }
      uiState.lastClickedId = targetId;
      syncSelectionUI(root);
    }

    // Clique na caixinha de seleção (com suporte a Shift+Clique, sem recriar DOM)
    root.querySelectorAll("[data-sel-id]").forEach((el) => {
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        applySelectionToggle(el.dataset.selId, el.checked, e.shiftKey);
      });
    });

    // Clique na área vazia da linha inteira marca/desmarca (com Shift+Clique)
    root.querySelectorAll(".igp-user-row[data-row-id]").forEach((row) => {
      row.addEventListener("click", (e) => {
        if (e.target.closest("a, button, input, .igp-help-wrap")) return;
        const id = row.dataset.rowId;
        const nextChecked = !uiState.selectedIds.has(id);
        applySelectionToggle(id, nextChecked, e.shiftKey);
      });
    });

    // Botão Proteger / Protegido
    root.querySelectorAll("[data-white-id]").forEach((el) => {
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        const u = userMap.get(el.dataset.whiteId);
        if (u) toggleWhitelistUser(u);
      });
    });

    // Unfollow individual em 2 cliques no canto direito da linha (sem recriar DOM no 1º clique)
    root.querySelectorAll("[data-unfollow-one-id]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const id = btn.dataset.unfollowOneId;
        const user = userMap.get(id);
        if (!user || uiState.unfollowingUserId) return;

        if (uiState.confirmUnfollowId === id) {
          unfollowSingleUser(user);
          return;
        }

        clearConfirmUnfollow();
        uiState.confirmUnfollowId = id;
        syncSingleUnfollowButtons(root);
        uiState.confirmUnfollowTimer = setTimeout(() => {
          uiState.confirmUnfollowId = null;
          uiState.confirmUnfollowTimer = null;
          const r = document.getElementById("igp-root");
          if (r) syncSingleUnfollowButtons(r);
        }, 5000);
      });
    });

    // Eventos do modal de Configurações
    if (uiState.showSettings) {
      on("igp-modal-backdrop", "click", (e) => {
        if (e.target.id === "igp-modal-backdrop") {
          uiState.showSettings = false;
          render();
        }
      });
      on("igp-close-settings", "click", () => {
        uiState.showSettings = false;
        render();
      });
      on("igp-save-settings", "click", async () => {
        const next = Object.assign({}, uiState.settings, {
          scheduleEnabled: root.querySelector("#igp-set-sched").checked,
          scheduleIntervalDays: Number(root.querySelector("#igp-set-days").value) || 7,
          dailyUnfollowLimit: Math.max(1, Number(root.querySelector("#igp-set-daily").value) || 20),
          webhookUrl: root.querySelector("#igp-set-webhook").value.trim(),
          emailOnlyOnChanges: root.querySelector("#igp-set-onlychanges").checked,
          timeBetweenSearchCycles: Math.max(800, Number(root.querySelector("#igp-set-searchms").value) || 1500),
          timeBetweenUnfollows: Math.max(3000, Number(root.querySelector("#igp-set-unfollowms").value) || 5000),
        });
        uiState.settings = next;
        await saveSettings(next);
        uiState.showSettings = false;
        showToast("Configurações salvas!");
        render();
      });

      on("igp-copy-gas-btn", "click", async () => {
        try {
          await navigator.clipboard.writeText(getGmailScriptCode());
          showToast("Código do Google Apps Script copiado! Cole em script.google.com.", 5000);
        } catch {
          showToast("Não foi possível copiar automaticamente. Use o arquivo enviar_email_unfollow.gs.", 5000);
        }
      });

      on("igp-test-email-btn", "click", async () => {
        const currentUrl = root.querySelector("#igp-set-webhook").value.trim();
        uiState.settings.webhookUrl = currentUrl;
        await saveSettings(uiState.settings);
        sendManualEmailReport(true);
      });

      on("igp-add-bulk-white", "click", async () => {
        const raw = root.querySelector("#igp-bulk-whitelist").value;
        const names = Core.parseBulkUsernames(raw);
        if (names.length === 0) {
          showToast("Nenhum @usuário válido encontrado.");
          return;
        }
        const viewerId = getCookie("ds_user_id");
        const added = names.map((un) => ({
          id: `manual_${un}`,
          username: un,
          full_name: "Adicionado manualmente",
          profile_pic_url: "",
          is_private: false,
          is_verified: false,
        }));
        uiState.whitelist = await saveWhitelist(viewerId, [...uiState.whitelist, ...added]);
        root.querySelector("#igp-bulk-whitelist").value = "";
        showToast(`${names.length} conta(s) adicionada(s) à Lista de Proteção!`);
        render();
      });

      on("igp-export-white", "click", () => {
        downloadText(
          JSON.stringify(uiState.whitelist, null, 2),
          `instaradar_protegidos_${Core.getTodayKey()}.json`,
          "application/json"
        );
        showToast("Backup da Lista de Proteção baixado!");
      });

      on("igp-import-white-btn", "click", () => {
        root.querySelector("#igp-import-white-file").click();
      });

      on("igp-import-white-file", "change", async (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        try {
          const parsed = JSON.parse(await file.text());
          if (!Array.isArray(parsed)) throw new Error("Formato inválido");
          const viewerId = getCookie("ds_user_id");
          uiState.whitelist = await saveWhitelist(viewerId, [...uiState.whitelist, ...parsed]);
          showToast(`Lista de Proteção importada (${uiState.whitelist.length} contas no total).`);
          render();
        } catch {
          showToast("Arquivo JSON inválido.");
        }
      });
    }
  }

  // ── Atalhos de Teclado Globais (Esc fecha painel/modal, / foca na busca) ───
  window.addEventListener("keydown", (e) => {
    if (!uiState.open) return;

    if (e.key === "Escape") {
      e.preventDefault();
      if (uiState.showSettings) {
        uiState.showSettings = false;
        render();
      } else if (uiState.confirmUnfollowId) {
        clearConfirmUnfollow();
        const r = document.getElementById("igp-root");
        if (r) syncSingleUnfollowButtons(r);
      } else {
        uiState.open = false;
        render();
      }
      return;
    }

    if (e.key === "/" && !uiState.showSettings) {
      const tag = (document.activeElement && document.activeElement.tagName) || "";
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      const searchEl = document.getElementById("igp-search-input");
      if (searchEl) {
        e.preventDefault();
        searchEl.focus();
        searchEl.select();
      }
    }
  });

  // ── Listener de Mensagens do Background / Popup ────────────────────────────
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.type) return false;

    if (msg.type === "IGP_TOGGLE_PANEL") {
      uiState.open = msg.open !== undefined ? Boolean(msg.open) : !uiState.open;
      refreshStateFromStorage().then(() => {
        render();
        sendResponse({ ok: true });
      });
      return true;
    }

    if (msg.type === "IGP_RUN_SILENT_SCAN") {
      executeScan({ silent: true }).then(sendResponse);
      return true;
    }

    return false;
  });
})();