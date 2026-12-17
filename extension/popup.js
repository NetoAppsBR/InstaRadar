/* global chrome, InstaRadarCore */
(async function () {
  const lastScanEl = document.getElementById("lastScan");
  const emailStatusEl = document.getElementById("emailStatus");
  const lastResultEl = document.getElementById("lastResult");
  const scheduleToggle = document.getElementById("scheduleToggle");
  const intervalSub = document.getElementById("intervalSub");
  const openPanelBtn = document.getElementById("openPanelBtn");
  const runNowBtn = document.getElementById("runNowBtn");
  const statusMsg = document.getElementById("statusMsg");

  function formatDate(ts) {
    if (!ts) return "Nunca";
    return new Date(ts).toLocaleString("pt-BR", {
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  async function refresh() {
    const data = await chrome.storage.local.get([
      "igp_settings",
      "igp_last_auto_scan",
      "igp_last_auto_status",
    ]);
    const settings = Object.assign(
      {},
      InstaRadarCore.CONSTANTS.DEFAULT_SETTINGS,
      data.igp_settings || {}
    );

    scheduleToggle.checked = Boolean(settings.scheduleEnabled);
    intervalSub.textContent = `A cada ${settings.scheduleIntervalDays || 7} dia(s) (navegador aberto)`;

    lastScanEl.textContent = formatDate(data.igp_last_auto_scan);
    if (settings.webhookUrl && settings.webhookUrl.trim()) {
      emailStatusEl.textContent = "Ativo";
      emailStatusEl.className = "badge ok";
    } else {
      emailStatusEl.textContent = "Pendente";
      emailStatusEl.className = "badge warn";
    }

    if (data.igp_last_auto_status && data.igp_last_auto_status.message) {
      lastResultEl.textContent = data.igp_last_auto_status.message;
    }
  }

  scheduleToggle.addEventListener("change", async () => {
    const data = await chrome.storage.local.get("igp_settings");
    const settings = Object.assign(
      {},
      InstaRadarCore.CONSTANTS.DEFAULT_SETTINGS,
      data.igp_settings || {},
      { scheduleEnabled: scheduleToggle.checked }
    );
    await chrome.storage.local.set({ igp_settings: settings });
    chrome.runtime.sendMessage({ type: "IGP_SYNC_ALARM" });
    statusMsg.textContent = scheduleToggle.checked
      ? "Checagem automática ativada!"
      : "Checagem automática pausada.";
  });

  openPanelBtn.addEventListener("click", () => {
    statusMsg.textContent = "Abrindo painel no Instagram...";
    chrome.runtime.sendMessage({ type: "IGP_OPEN_PANEL" }, (res) => {
      if (res && res.ok) {
        window.close();
      } else {
        statusMsg.textContent = (res && res.error) || "Abra o instagram.com e tente novamente.";
      }
    });
  });

  runNowBtn.addEventListener("click", () => {
    runNowBtn.disabled = true;
    statusMsg.textContent = "Iniciando checagem silenciosa em segundo plano...";
    chrome.runtime.sendMessage({ type: "IGP_RUN_AUTO_SCAN_NOW" }, (res) => {
      runNowBtn.disabled = false;
      if (res && res.ok) {
        statusMsg.textContent = "Checagem concluída! Veja os detalhes no painel.";
      } else {
        statusMsg.textContent = (res && res.error) || "Falha na checagem.";
      }
      refresh();
    });
  });

  await refresh();
})();
