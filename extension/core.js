/* global module */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.InstaRadarCore = api;
    root.InstaGuardCore = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  // Constantes de API do Instagram Web
  const CONSTANTS = {
    APP_NAME: "InstaRadar",
    INSTAGRAM_HOSTNAME: "www.instagram.com",
    INSTAGRAM_WEB_APP_ID: "936619743392459",
    INSTAGRAM_ASBD_ID: "359341",
    FOLLOWING_PAGE_SAFETY_LIMIT: 2000,
    FOLLOWERS_PAGE_SAFETY_LIMIT: 2000,
    CHECKS_BEFORE_LONG_SLEEP: 12,
    USERS_PER_PAGE: 50,
    BLOCKED_COOLDOWN_MS: 15 * 60 * 1000, // 15 min de pausa obrigatória após alerta
    WITHOUT_PROFILE_PICTURE_URL_IDS: [
      "44884218_345707102882519_2446069589734326272_n",
      "464760996_1254146839119862_3605321457742435801_n",
    ],
    DEFAULT_SETTINGS: {
      lang: "pt-BR",
      timeBetweenSearchCycles: 1500, // ms
      timeToWaitAfterLongCycle: 12000, // ms
      timeBetweenUnfollows: 5000, // ms
      timeToWaitAfterFiveUnfollows: 240000, // 4 min
      usersPerSearchCycle: 50,
      dailyUnfollowLimit: 20,
      scheduleEnabled: false,
      scheduleIntervalDays: 7, // Semanal por padrão
      webhookUrl: "",
      emailOnlyOnChanges: true,
    },
  };

  /**
   * Extrai todas as identidades possíveis de um usuário retornado pela API do Instagram.
   */
  function extractUserIdentities(user) {
    const ids = [];
    if (user && user.pk !== undefined && user.pk !== null) {
      const s = String(user.pk).trim();
      if (s) ids.push(s);
    }
    if (user && user.pk_id) {
      const s = String(user.pk_id).trim();
      if (s && !ids.includes(s)) ids.push(s);
    }
    if (user && user.id !== undefined && user.id !== null) {
      const s = String(user.id).trim();
      if (s && !ids.includes(s)) ids.push(s);
    }
    const username = String((user && user.username) || "").trim().toLowerCase();
    return { ids, username };
  }

  /**
   * Normaliza usuário bruto da API do Instagram para formato enxuto.
   */
  function normalizeUser(raw) {
    return {
      id: String(raw.pk_id ?? raw.pk ?? raw.id ?? ""),
      username: String(raw.username || "").trim(),
      full_name: String(raw.full_name || "").trim(),
      profile_pic_url: String(raw.profile_pic_url || ""),
      is_private: Boolean(raw.is_private),
      is_verified: Boolean(raw.is_verified),
    };
  }

  /**
   * Remove duplicados mantendo o primeiro registro por ID (ou username se sem ID).
   */
  function deduplicateUsers(users) {
    const seenIds = new Set();
    const seenUsernames = new Set();
    const out = [];
    for (const u of users || []) {
      const { ids, username } = extractUserIdentities(u);
      const primaryId = ids[0] || "";
      if (primaryId && seenIds.has(primaryId)) continue;
      if (!primaryId && username && seenUsernames.has(username)) continue;
      if (primaryId) seenIds.add(primaryId);
      if (username) seenUsernames.add(username);
      out.push(normalizeUser(u));
    }
    return out;
  }

  /**
   * Cria índice duplo (IDs + usernames em minúsculas) para evitar falsos positivos.
   */
  function buildUserIndex(users) {
    const ids = new Set();
    const usernames = new Set();
    for (const u of users || []) {
      const info = extractUserIdentities(u);
      for (const id of info.ids) ids.add(id);
      if (info.username) usernames.add(info.username);
    }
    return { ids, usernames };
  }

  function isInIndex(index, user) {
    const { ids, username } = extractUserIdentities(user);
    if (ids.some((id) => index.ids.has(id))) return true;
    if (username && index.usernames.has(username)) return true;
    return false;
  }

  /**
   * Calcula:
   * - nonFollowers: quem você segue, mas não te segue de volta
   * - fans: quem te segue, mas você não segue de volta
   * - mutualsCount: seguidores mútuos
   */
  function analyzeRelationships(followersList, followingList) {
    const followers = deduplicateUsers(followersList);
    const following = deduplicateUsers(followingList);

    const followerIndex = buildUserIndex(followers);
    const followingIndex = buildUserIndex(following);

    const nonFollowers = [];
    let mutualsCount = 0;
    for (const u of following) {
      if (isInIndex(followerIndex, u)) {
        mutualsCount++;
      } else {
        nonFollowers.push(u);
      }
    }

    const fans = [];
    for (const u of followers) {
      if (!isInIndex(followingIndex, u)) {
        fans.push(u);
      }
    }

    nonFollowers.sort((a, b) => a.username.localeCompare(b.username));
    fans.sort((a, b) => a.username.localeCompare(b.username));

    return {
      followersCount: followers.length,
      followingCount: following.length,
      mutualsCount,
      nonFollowers,
      fans,
      followers,
      following,
    };
  }

  /**
   * Compara o retrato anterior de seguidores com o retrato atual.
   * Retorna:
   * - recentUnfollowers: estavam em previousFollowers e sumiram em currentFollowers
   * - newFollowers: não estavam em previousFollowers e apareceram em currentFollowers
   */
  function computeFollowerDiff(previousFollowers, currentFollowers) {
    if (!Array.isArray(previousFollowers) || previousFollowers.length === 0) {
      return {
        hasBaseline: false,
        recentUnfollowers: [],
        newFollowers: [],
      };
    }

    const prevNorm = deduplicateUsers(previousFollowers);
    const currNorm = deduplicateUsers(currentFollowers);

    const prevIndex = buildUserIndex(prevNorm);
    const currIndex = buildUserIndex(currNorm);

    const recentUnfollowers = prevNorm
      .filter((u) => !isInIndex(currIndex, u))
      .sort((a, b) => a.username.localeCompare(b.username));

    const newFollowers = currNorm
      .filter((u) => !isInIndex(prevIndex, u))
      .sort((a, b) => a.username.localeCompare(b.username));

    return {
      hasBaseline: true,
      recentUnfollowers,
      newFollowers,
    };
  }

  /**
   * Detecta se um usuário está sem foto de perfil.
   */
  function isWithoutProfilePicture(user) {
    if (!user || !user.profile_pic_url) return true;
    return CONSTANTS.WITHOUT_PROFILE_PICTURE_URL_IDS.some((id) =>
      user.profile_pic_url.includes(id)
    );
  }

  /**
   * Ordena uma lista de usuários conforme o critério escolhido.
   * Modos: "az" | "za" | "nopic_first" | "verified_first" | "private_first"
   */
  function sortUsers(users, sortMode) {
    const arr = Array.isArray(users) ? [...users] : [];
    const byAz = (a, b) => (a.username || "").localeCompare(b.username || "");
    switch (sortMode) {
      case "za":
        return arr.sort((a, b) => (b.username || "").localeCompare(a.username || ""));
      case "nopic_first":
        return arr.sort((a, b) => {
          const diff = Number(isWithoutProfilePicture(b)) - Number(isWithoutProfilePicture(a));
          return diff !== 0 ? diff : byAz(a, b);
        });
      case "verified_first":
        return arr.sort((a, b) => {
          const diff = Number(Boolean(b.is_verified)) - Number(Boolean(a.is_verified));
          return diff !== 0 ? diff : byAz(a, b);
        });
      case "private_first":
        return arr.sort((a, b) => {
          const diff = Number(Boolean(b.is_private)) - Number(Boolean(a.is_private));
          return diff !== 0 ? diff : byAz(a, b);
        });
      case "az":
      default:
        return arr.sort(byAz);
    }
  }

  /**
   * Freio de emergência (Circuit Breaker): identifica respostas de bloqueio,
   * limite de requisições (429), sessão expirada (401/403) ou redirecionamento HTML.
   */
  function classifyApiResponse(status, text, contentType) {
    const ct = String(contentType || "");
    const raw = String(text || "");
    let data = null;
    try {
      data = JSON.parse(raw.replace(/^for \(;;\);/, ""));
    } catch {
      data = null;
    }

    if (status === 401 || status === 403) {
      return {
        ok: false,
        kind: "session_expired",
        hardStop: true,
        detail: `Sessão expirada (HTTP ${status}). Faça login novamente no Instagram.`,
        data,
      };
    }

    const errorBlob =
      JSON.stringify((data && (data.errors || data.error)) || "") +
      " " +
      String((data && data.message) || "") +
      " " +
      String((data && data.errorSummary) || "");

    const isRateLimited =
      status === 429 ||
      (data && data.spam === true) ||
      /feedback_required|checkpoint|action_blocked|try again later|rate limit|please wait|challenge_required/i.test(
        errorBlob
      );

    if (isRateLimited) {
      return {
        ok: false,
        kind: "rate_limit",
        hardStop: true,
        detail: `Alerta de limite do Instagram (HTTP ${status}): ${errorBlob.trim() || "Rate limit"}`,
        data,
      };
    }

    if (status < 200 || status >= 300) {
      return {
        ok: false,
        kind: "http_error",
        hardStop: false,
        detail: `Erro HTTP ${status}`,
        data,
      };
    }

    if (!/json/i.test(ct) || data === null) {
      return {
        ok: false,
        kind: "not_json",
        hardStop: true,
        detail: "O Instagram devolveu HTML em vez de dados (possível limite temporário ou sessão desconectada).",
        data: null,
      };
    }

    if (data.status === "fail" || (!data.users && data.message && data.status !== "ok")) {
      return {
        ok: false,
        kind: "api_fail",
        hardStop: /wait|limit|block|checkpoint|login/i.test(String(data.message || "")),
        detail: String(data.message || "Falha na resposta da API"),
        data,
      };
    }

    return { ok: true, kind: "ok", hardStop: false, detail: "ok", data };
  }

  /**
   * Gera CSV seguro (com BOM UTF-8 para Excel em Português e proteção contra fórmulas).
   */
  function csvCell(value) {
    const text = value === null || value === undefined ? "" : String(value);
    const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
    return `"${safe.replace(/"/g, '""')}"`;
  }

  function buildCsvContent(users, categoryLabel) {
    const headers = [
      "usuario",
      "nome_completo",
      "link_perfil",
      "verificado",
      "privado",
      "categoria",
      "id",
    ];
    const rows = (users || []).map((u) =>
      [
        u.username,
        u.full_name || "",
        `https://www.instagram.com/${u.username}/`,
        u.is_verified ? "Sim" : "Não",
        u.is_private ? "Sim" : "Não",
        categoryLabel || "",
        u.id || "",
      ]
        .map(csvCell)
        .join(";")
    );
    // Usa ponto-e-vírgula (padrão do Excel em PT-BR) + BOM UTF-8
    return "\ufeff" + headers.join(";") + "\r\n" + rows.join("\r\n");
  }

  /**
   * Analisa texto colado em massa na Lista de Proteção (aceita @usuario, URLs ou linhas).
   */
  function parseBulkUsernames(rawText) {
    if (!rawText) return [];
    const tokens = String(rawText)
      .split(/[\s,;]+/)
      .map((t) => t.trim())
      .filter(Boolean);
    const clean = [];
    const seen = new Set();
    for (let tok of tokens) {
      tok = tok
        .replace(/^https?:\/\/(www\.)?instagram\.com\//i, "")
        .replace(/\/.*$/, "")
        .replace(/^@+/, "")
        .trim()
        .toLowerCase();
      if (tok && /^[a-z0-9._]{1,30}$/.test(tok) && !seen.has(tok)) {
        seen.add(tok);
        clean.push(tok);
      }
    }
    return clean;
  }

  /**
   * Controla o teto diário de unfollows (chave por data local YYYY-MM-DD).
   */
  function getTodayKey(nowMs) {
    const d = new Date(nowMs || Date.now());
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}`;
  }

  function getRemainingDailyUnfollows(dailyLog, limit, nowMs) {
    const today = getTodayKey(nowMs);
    const used = dailyLog && dailyLog.date === today ? Number(dailyLog.count || 0) : 0;
    return Math.max(0, Number(limit || 20) - used);
  }

  function incrementDailyUnfollows(dailyLog, amount, nowMs) {
    const today = getTodayKey(nowMs);
    const current = dailyLog && dailyLog.date === today ? Number(dailyLog.count || 0) : 0;
    return { date: today, count: current + (amount || 1) };
  }

  /**
   * Verifica se está na hora de disparar a checagem automática periódica.
   */
  function isScheduledScanDue(settings, lastAutoScanAt, nowMs) {
    if (!settings || !settings.scheduleEnabled) return false;
    const days = Math.max(1, Number(settings.scheduleIntervalDays || 7));
    const intervalMs = days * 24 * 60 * 60 * 1000;
    const now = nowMs || Date.now();
    if (!lastAutoScanAt) return true;
    return now - Number(lastAutoScanAt) >= intervalMs;
  }

  /**
   * Calcula tempo com variação humana (jitter) entre min e max.
   */
  function humanDelayMs(baseMs, jitterRatio) {
    const base = Math.max(500, Number(baseMs || 1500));
    const ratio = jitterRatio !== undefined ? jitterRatio : 0.35;
    const delta = base * ratio;
    return Math.round(base + (Math.random() * 2 - 1) * delta);
  }

  /**
   * Monta o payload JSON enviado ao Google Apps Script para disparo de e-mail.
   */
  function buildEmailPayload(params) {
    const {
      accountId,
      scanDateIso,
      followersCount,
      followingCount,
      nonFollowersCount,
      fansCount,
      recentUnfollowers,
      newFollowers,
      isTest,
    } = params;

    return {
      app: "InstaRadar",
      isTest: Boolean(isTest),
      accountId: String(accountId || ""),
      scanDate: scanDateIso || new Date().toISOString(),
      summary: {
        followersCount: Number(followersCount || 0),
        followingCount: Number(followingCount || 0),
        nonFollowersCount: Number(nonFollowersCount || 0),
        fansCount: Number(fansCount || 0),
        recentUnfollowersCount: (recentUnfollowers || []).length,
        newFollowersCount: (newFollowers || []).length,
      },
      recentUnfollowers: (recentUnfollowers || []).map((u) => ({
        username: u.username,
        full_name: u.full_name || "",
        url: `https://www.instagram.com/${u.username}/`,
      })),
      newFollowers: (newFollowers || []).map((u) => ({
        username: u.username,
        full_name: u.full_name || "",
        url: `https://www.instagram.com/${u.username}/`,
      })),
    };
  }

  /**
   * Checksum jazoest exigido pela API web do Instagram no unfollow.
   */
  function jazoest(fbDtsg) {
    let sum = 0;
    for (let i = 0; i < fbDtsg.length; i++) {
      sum += fbDtsg.charCodeAt(i);
    }
    return `2${sum}`;
  }

  return {
    CONSTANTS,
    extractUserIdentities,
    normalizeUser,
    deduplicateUsers,
    buildUserIndex,
    isInIndex,
    analyzeRelationships,
    computeFollowerDiff,
    isWithoutProfilePicture,
    sortUsers,
    classifyApiResponse,
    buildCsvContent,
    parseBulkUsernames,
    getTodayKey,
    getRemainingDailyUnfollows,
    incrementDailyUnfollows,
    isScheduledScanDue,
    humanDelayMs,
    buildEmailPayload,
    jazoest,
  };
});
