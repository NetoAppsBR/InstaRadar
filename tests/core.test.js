const assert = require("node:assert/strict");
const test = require("node:test");
const Core = require("../extension/core.js");

test("analyzeRelationships calcula não-seguidores, fãs e mútuos sem falsos positivos", () => {
  const followers = [
    { pk: 1, username: "ana", full_name: "Ana Silva" },
    { pk_id: "2", username: "Bruno", full_name: "Bruno Costa" },
    { pk: 3, username: "carla_fa", full_name: "Carla Fã" },
  ];
  const following = [
    { pk: "1", username: "ana", full_name: "Ana Silva" },
    { pk: 999, username: "bruno", full_name: "Bruno Costa" },
    { pk: 4, username: "diego_nao_segue", full_name: "Diego" },
  ];

  const res = Core.analyzeRelationships(followers, following);
  assert.equal(res.followersCount, 3);
  assert.equal(res.followingCount, 3);
  assert.equal(res.mutualsCount, 2);
  assert.deepEqual(res.nonFollowers.map((u) => u.username), ["diego_nao_segue"]);
  assert.deepEqual(res.fans.map((u) => u.username), ["carla_fa"]);
});

test("computeFollowerDiff detecta unfollows recentes e novos seguidores", () => {
  const week1 = [
    { id: "10", username: "joao" },
    { id: "11", username: "maria" },
    { id: "12", username: "pedro" },
  ];
  const week2 = [
    { id: "10", username: "joao" },
    { id: "12", username: "pedro" },
    { id: "13", username: "luiza_nova" },
  ];

  const diff = Core.computeFollowerDiff(week1, week2);
  assert.equal(diff.hasBaseline, true);
  assert.deepEqual(diff.recentUnfollowers.map((u) => u.username), ["maria"]);
  assert.deepEqual(diff.newFollowers.map((u) => u.username), ["luiza_nova"]);

  const firstRun = Core.computeFollowerDiff([], week2);
  assert.equal(firstRun.hasBaseline, false);
  assert.equal(firstRun.recentUnfollowers.length, 0);
});

test("sortUsers ordena por A-Z, Z-A, sem foto, verificados e privados", () => {
  const list = [
    { id: "1", username: "carlos", profile_pic_url: "pic1", is_verified: false, is_private: true },
    { id: "2", username: "ana", profile_pic_url: "", is_verified: false, is_private: false },
    { id: "3", username: "bruno", profile_pic_url: "pic3", is_verified: true, is_private: false },
  ];

  assert.deepEqual(Core.sortUsers(list, "az").map((u) => u.username), ["ana", "bruno", "carlos"]);
  assert.deepEqual(Core.sortUsers(list, "za").map((u) => u.username), ["carlos", "bruno", "ana"]);
  assert.deepEqual(Core.sortUsers(list, "nopic_first").map((u) => u.username), ["ana", "bruno", "carlos"]);
  assert.deepEqual(Core.sortUsers(list, "verified_first").map((u) => u.username), ["bruno", "ana", "carlos"]);
  assert.deepEqual(Core.sortUsers(list, "private_first").map((u) => u.username), ["carlos", "ana", "bruno"]);
});

test("classifyApiResponse aciona freio de emergência em 429, feedback_required, 401 e HTML", () => {
  const r429 = Core.classifyApiResponse(429, '{"message":"Please wait a few minutes"}', "application/json");
  assert.equal(r429.ok, false);
  assert.equal(r429.kind, "rate_limit");
  assert.equal(r429.hardStop, true);

  const rFeedback = Core.classifyApiResponse(400, '{"message":"feedback_required","spam":true}', "application/json");
  assert.equal(rFeedback.kind, "rate_limit");
  assert.equal(rFeedback.hardStop, true);

  const r401 = Core.classifyApiResponse(401, '{"message":"login_required"}', "application/json");
  assert.equal(r401.kind, "session_expired");
  assert.equal(r401.hardStop, true);

  const rHtml = Core.classifyApiResponse(200, "<html><body>Login</body></html>", "text/html");
  assert.equal(rHtml.kind, "not_json");
  assert.equal(rHtml.hardStop, true);

  const rOk = Core.classifyApiResponse(200, '{"users":[],"status":"ok"}', "application/json; charset=utf-8");
  assert.equal(rOk.ok, true);
});

test("buildCsvContent inclui BOM UTF-8, separador PT-BR e protege contra injeção de fórmulas", () => {
  const csv = Core.buildCsvContent(
    [{ id: "1", username: "=cmd", full_name: 'Ana "Teste"', is_verified: true, is_private: false }],
    "Não seguem"
  );
  assert.ok(csv.startsWith("\ufeffusuario;nome_completo;link_perfil"));
  assert.ok(csv.includes(`"'=cmd"`));
  assert.ok(csv.includes(`"Ana ""Teste"""`));
});

test("parseBulkUsernames limpa @, vírgulas e duplicados", () => {
  const list = Core.parseBulkUsernames("@Fulano, ciclano.br\n@fulano\n beltrano_99");
  assert.deepEqual(list, ["fulano", "ciclano.br", "beltrano_99"]);
});

test("limite diário de unfollows, agendamento e payload de e-mail do InstaRadar funcionam corretamente", () => {
  const now = Date.UTC(2026, 11, 15, 15, 0, 0);
  assert.equal(Core.getRemainingDailyUnfollows(null, 20, now), 20);
  const log1 = Core.incrementDailyUnfollows(null, 5, now);
  assert.equal(Core.getRemainingDailyUnfollows(log1, 20, now), 15);

  const sixDaysAgo = now - 6 * 24 * 60 * 60 * 1000;
  const eightDaysAgo = now - 8 * 24 * 60 * 60 * 1000;
  const settings = { scheduleEnabled: true, scheduleIntervalDays: 7 };
  assert.equal(Core.isScheduledScanDue(settings, sixDaysAgo, now), false);
  assert.equal(Core.isScheduledScanDue(settings, eightDaysAgo, now), true);
  assert.equal(Core.isScheduledScanDue({ scheduleEnabled: false, scheduleIntervalDays: 7 }, eightDaysAgo, now), false);

  const payload = Core.buildEmailPayload({
    accountId: "123",
    followersCount: 100,
    followingCount: 90,
    nonFollowersCount: 10,
    fansCount: 20,
    recentUnfollowers: [{ username: "teste", full_name: "Teste" }],
    newFollowers: [],
    isTest: false,
  });
  assert.equal(payload.app, "InstaRadar");
  assert.equal(payload.summary.recentUnfollowersCount, 1);
});

test("jazoest gera checksum esperado", () => {
  assert.equal(Core.jazoest("AB"), `2${65 + 66}`);
});
