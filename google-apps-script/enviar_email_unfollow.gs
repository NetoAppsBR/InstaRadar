/**
 * InstaRadar — Script Gratuito de Envio de E-mail (Google Apps Script)
 *
 * Como usar:
 * 1. Acesse https://script.google.com/ e clique em "Novo projeto".
 * 2. Apague o código que vier aberto e cole TODO este arquivo.
 * 3. Clique em "Implantar" -> "Nova implantação" -> tipo "App da Web".
 * 4. Em "Executar como", deixe "Eu (seu e-mail)".
 * 5. Em "Quem pode acessar", escolha "Qualquer pessoa".
 * 6. Clique em "Implantar", autorize o acesso ao seu Gmail e copie a URL gerada.
 * 7. Cole essa URL nas Configurações da extensão InstaRadar.
 */

function doPost(e) {
  try {
    var raw = (e && e.postData && e.postData.contents) ? e.postData.contents : "{}";
    var data = JSON.parse(raw);

    var recipient = Session.getActiveUser().getEmail();
    var summary = data.summary || {};
    var unfollowers = data.recentUnfollowers || [];
    var newFollowers = data.newFollowers || [];
    var isTest = Boolean(data.isTest);

    var dateFormatted = Utilities.formatDate(
      new Date(data.scanDate || new Date().toISOString()),
      "America/Sao_Paulo",
      "dd/MM/yyyy 'às' HH:mm"
    );

    var subject = isTest
      ? "[InstaRadar] E-mail de teste funcionando!"
      : "[InstaRadar] Relatório: " + unfollowers.length + " pessoa(s) deixaram de seguir";

    var unfollowItemsHtml = unfollowers.length > 0
      ? unfollowers.map(function (u) {
          var name = u.full_name ? " (" + escapeHtml_(u.full_name) + ")" : "";
          return (
            '<li style="margin-bottom:6px;">' +
            '<a href="' + escapeHtml_(u.url) + '" style="color:#ec4899;font-weight:bold;text-decoration:none;">@' +
            escapeHtml_(u.username) + "</a>" + name + "</li>"
          );
        }).join("")
      : '<li style="color:#6b7280;">Ninguém deixou de seguir desde a última checagem.</li>';

    var newFollowerItemsHtml = newFollowers.length > 0
      ? newFollowers.slice(0, 30).map(function (u) {
          var name = u.full_name ? " (" + escapeHtml_(u.full_name) + ")" : "";
          return (
            '<li style="margin-bottom:4px;">' +
            '<a href="' + escapeHtml_(u.url) + '" style="color:#059669;font-weight:bold;text-decoration:none;">@' +
            escapeHtml_(u.username) + "</a>" + name + "</li>"
          );
        }).join("")
      : '<li style="color:#6b7280;">Nenhum novo seguidor neste período.</li>';

    var htmlBody =
      '<div style="font-family:Arial,sans-serif;max-width:580px;margin:0 auto;color:#1f2937;background:#ffffff;border:1px solid #e5e7eb;border-radius:12px;overflow:hidden;">' +
        '<div style="background:linear-gradient(135deg,#6366f1,#ec4899);padding:18px 22px;color:#ffffff;">' +
          '<h2 style="margin:0;font-size:19px;">InstaRadar — Relatório de Seguidores</h2>' +
          '<p style="margin:4px 0 0;font-size:12px;opacity:0.9;">Verificação em ' + dateFormatted + (isTest ? " (MODO TESTE)" : "") + "</p>" +
        "</div>" +
        '<div style="padding:20px 22px;">' +
          '<table style="width:100%;border-collapse:collapse;margin-bottom:18px;font-size:13px;">' +
            '<tr>' +
              '<td style="padding:8px;background:#f9fafb;border:1px solid #e5e7eb;"><strong>Seguidores:</strong> ' + (summary.followersCount || 0) + '</td>' +
              '<td style="padding:8px;background:#f9fafb;border:1px solid #e5e7eb;"><strong>Seguindo:</strong> ' + (summary.followingCount || 0) + '</td>' +
            '</tr>' +
            '<tr>' +
              '<td style="padding:8px;background:#f9fafb;border:1px solid #e5e7eb;"><strong>Não seguem de volta:</strong> ' + (summary.nonFollowersCount || 0) + '</td>' +
              '<td style="padding:8px;background:#f9fafb;border:1px solid #e5e7eb;"><strong>Fãs:</strong> ' + (summary.fansCount || 0) + '</td>' +
            '</tr>' +
          '</table>' +
          '<h3 style="font-size:15px;margin:0 0 8px;color:#be185d;">Deixaram de seguir (' + unfollowers.length + ')</h3>' +
          '<ul style="padding-left:18px;margin:0 0 18px;font-size:14px;">' + unfollowItemsHtml + '</ul>' +
          '<h3 style="font-size:15px;margin:0 0 8px;color:#047857;">Novos seguidores (' + newFollowers.length + ')</h3>' +
          '<ul style="padding-left:18px;margin:0;font-size:14px;">' + newFollowerItemsHtml + '</ul>' +
        "</div>" +
      "</div>";

    GmailApp.sendEmail(recipient, subject, "Veja o relatório do InstaRadar em HTML.", {
      htmlBody: htmlBody,
      name: "InstaRadar",
    });

    return ContentService.createTextOutput(JSON.stringify({ ok: true }))
      .setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({ ok: false, error: String(err) }))
      .setMimeType(ContentService.MimeType.JSON);
  }
}

function escapeHtml_(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
