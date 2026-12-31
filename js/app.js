// CF Master · app do coach (white label: o nome e o logo em destaque são os do box, em config.js).
// Lê o arquivo criptografado `dados` (e `checkins`, quando existir), guarda no IndexedDB
// e mostra a turma da hora. O formato dos dados está em docs/formato-dados.md.
import * as C from "./cripto.js";
import * as A from "./armazenamento.js";
import * as CFG from "./config.js";
import * as M from "./modo.js";
import { norm, nomeExibicao, indiceNomes, montarTurma, fichasDoDia } from "./turma.js";

const FORMATO_DADOS = "cfmaster/dados@1";
const FORMATO_CHECKINS = "cfmaster/checkins@1";
// Arquivos gerados pela versão anterior (Periodiza) têm o mesmo conteúdo com outro nome de formato.
const ehDados = (o) => !!o && (o.formato === FORMATO_DADOS || o.formato === "periodiza/dados@1");
const ehCheckins = (o) => !!o && (o.formato === FORMATO_CHECKINS || o.formato === "periodiza/checkins@1");
const DEV = M.DEV;
const DAY = 864e5;
const LB2KG = 0.45359237;
const root = document.getElementById("app");

// ---------- estado ----------
const S = {
  tela: "carregando",        // carregando | login | app | erro
  erro: "",
  dados: null, checkins: null,
  hashDados: null, hashCheckins: null,
  chave: null,               // {salt, iter, chave}
  origem: "rede",            // rede | cache | dev
  offline: false,
  agoraSim: null,            // Date, só no modo de desenvolvimento
  simDaUrl: null,            // texto da simulação quando veio da URL (?data=…&hora=…)
  agoraSalvo: null,          // simulação guardada na tela DEV (ISO), preservada enquanto vale a da URL
  ui: { tab: ["periodo", "treino"].includes(new URLSearchParams(location.search).get("tab")) ? new URLSearchParams(location.search).get("tab") : "aula", rolar: new URLSearchParams(location.search).get("tab") === "treino" ? "treino" : null, menu: false, wodAberto: {}, dia: null, off: 0, sel: null, added: {}, onlyAlert: false, q: "", acIdx: 0, showHidden: false, toast: null, win: 4, pat: "M", fechado: {} },
  ultimaConf: { dados: 0, checkins: 0 },
};
let IX = null; // índices montados a partir de S.dados

// ---------- utilidades ----------
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const agora = () => S.agoraSim ? new Date(S.agoraSim) : new Date();
const pad = (n) => String(n).padStart(2, "0");
const isoDia = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const deIso = (s) => { const [y, m, d] = s.slice(0, 10).split("-").map(Number); return new Date(y, m - 1, d, 12); };
const dd = (d) => pad(d.getDate()) + "/" + pad(d.getMonth() + 1);
const DOW = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
const diaTxt = (s) => { const d = deIso(s); return `${DOW[d.getDay()]} ${dd(d)}`; };
const minutos = (hhmm) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };
const ageDays = (s) => Math.round((deIso(isoDia(agora())) - deIso(s)) / DAY);
const kg = (lb) => Math.round(lb * LB2KG);
const fmt = (x) => (Math.round(x * 10) / 10).toLocaleString("pt-BR", { maximumFractionDigits: 1 });
const lbr = (lo, hi) => lo === hi ? fmt(lo) : `${fmt(lo)}–${fmt(hi)}`;
const kgr = (lo, hi) => kg(lo) === kg(hi) ? `${kg(lo)} kg` : `${kg(lo)}–${kg(hi)} kg`;
const nAl = (n) => `${n} ${n === 1 ? "aluno" : "alunos"}`;
// Descrição do WOD: o texto guarda as quebras de linha como foram escritas. A versão
// compacta junta as linhas com " · " só na hora de mostrar.
const compacto = (t) => String(t || "").split(/\n+/).map((x) => x.trim()).filter(Boolean).join(" · ");
const descricaoWod = (w) => `<div class="wod-txt">${esc(String(w.descricao || "").replace(/\n{3,}/g, "\n\n").trim())}</div>`;
// **negrito** em textos explicativos que vêm prontos nos dados.
const rico = (t) => esc(t).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>");
// A unidade escreve um único WOD por dia: "WOD 1" aparece só como "WOD".
const tituloWod = (t) => String(t || "WOD").replace(/^WOD\s*\d+\b/i, "WOD");
const label = nomeExibicao;
const BASES = { M: "Monoestrutural", G: "Ginástica", W: "Levantamento de peso" };
// Nome oficial da modalidade (06_03_CF_Template.pdf p. 2, Table 1; L1 p. 79–81).
const BASES_EN = { M: "Monostructural", G: "Gymnastics", W: "Weightlifting" };
const ORDER = ["M", "G", "W"];
// Tipos de dia do modelo do CrossFit (TPL p. 3–4, Table 3): single, couplet, triplet.
const ELEM = ["", "single", "couplet", "triplet"];
const structTxt = (st) => `${st.join(" | ")} · ${ELEM[st.length] || ""}`;

// ---------- taxonomia W, M, G (taxonomia/tabela-base-WMG-v2.md) ----------
// Sem Swimming/Natação: o box não tem essa submodalidade (JP, 19/11/2026).
// As 10 capacidades físicas gerais nos termos do L1 em português (L1 p. 19–20), com o termo em inglês.
const CAP_EN = { "resistência cardiorrespiratória": "cardiovascular/respiratory endurance", "resistência muscular": "stamina", "força": "strength", "flexibilidade": "flexibility", "potência": "power", "velocidade": "speed", "coordenação": "coordination", "agilidade": "agility", "equilíbrio": "balance", "precisão": "accuracy" };
// `kw`: trechos procurados no nome do movimento (sem acento, minúsculo), em ordem: o primeiro que casar vence.
// `antigo`: o padrão da versão anterior dos dados que corresponde a esta subcategoria sem ambiguidade.
const TAXONOMIA = {
  M: [
    { en: "Running", pt: "Corrida", cap: ["resistência cardiorrespiratória", "resistência muscular", "velocidade"], kw: ["shuttle", "run", "corrida", "sprint"], antigo: ["Corrida"] },
    { en: "Rowing", pt: "Remo", cap: ["resistência cardiorrespiratória", "resistência muscular", "potência"], kw: ["row", "remo"], antigo: ["Remo"] },
    { en: "Biking", pt: "Bike", cap: ["resistência cardiorrespiratória", "resistência muscular"], kw: ["bike", "assault", "echo", "bicicleta"] },
    { en: "Jump Rope", pt: "Corda", cap: ["coordenação", "precisão", "resistência muscular"], kw: ["under", "pular corda", "jump rope", "corda"], antigo: ["Corda"] },
    { en: "Skiing", pt: "Esqui", cap: ["resistência cardiorrespiratória", "resistência muscular", "potência"], kw: ["ski", "esqui"] },
    { en: "Swimming", pt: "Natação", cap: ["resistência cardiorrespiratória", "resistência muscular"], kw: ["swim", "natacao", "nado"] },
  ],
  G: [
    { en: "Shapes & Support", pt: "Isometria estática", cap: ["equilíbrio", "precisão", "força", "coordenação"], kw: ["hollow", "arch", "plank", "prancha", "ring support", "l-sit", "l sit", "superman"] },
    { en: "Pull + Push (Muscle-up)", pt: "Transição combinada", cap: ["força", "coordenação", "agilidade", "potência"], kw: ["muscle-up", "muscle up", "muscleup"] },
    { en: "Vertical Pull", pt: "Puxada vertical", cap: ["força", "resistência muscular", "coordenação"], kw: ["pull-up", "pull up", "pullup", "chest-to-bar", "chest to bar", "c2b", "rope climb", "subida na corda", "barra fixa"], antigo: ["Tração"] },
    { en: "Horizontal Pull", pt: "Puxada horizontal", cap: ["força", "resistência muscular"], kw: ["ring row", "remada"] },
    { en: "Inverted & Hand Balancing", pt: "Inversão e equilíbrio nas mãos", cap: ["equilíbrio", "precisão", "coordenação", "força"], kw: ["wall walk", "handstand walk", "handstand hold", "shoulder tap", "headstand", "pirouette", "press to handstand", "parada de mao", "hs walk"] },
    { en: "Vertical Push", pt: "Empurrada vertical", cap: ["força", "resistência muscular", "equilíbrio"], kw: ["hspu", "handstand push", "pike push", "dip"] },
    { en: "Horizontal Push", pt: "Empurrada horizontal", cap: ["força", "resistência muscular"], kw: ["push-up", "push up", "pushup", "flexao de braco"] },
    { en: "Trunk Flexion", pt: "Core e flexão de tronco", cap: ["força", "coordenação", "precisão"], kw: ["toes to bar", "toes-to-bar", "t2b", "knees to elbow", "knees-to-elbow", "k2e", "knee raise", "sit-up", "sit up", "situp", "v-up", "v up", "abdominal"], antigo: ["Core e flexão de tronco"] },
    { en: "Hip & Back Extension", pt: "Extensão de quadril e lombar", cap: ["força", "flexibilidade"], kw: ["hip extension", "back extension", "hip-and-back", "hip and back"] },
    { en: "Lower Body & Jumps", pt: "Membros inferiores e saltos", cap: ["força", "potência", "equilíbrio", "flexibilidade"], kw: ["box jump", "burpee", "pistol", "air squat", "lunge", "afundo", "step-up", "step up", "broad jump", "salto", "agachamento livre"], antigo: ["Membros inferiores e saltos"] },
    { en: "Straight-Arm Strength", pt: "Força com braços estendidos", cap: ["força", "equilíbrio", "precisão"], kw: ["lever", "planche", "frog stand", "ball-up", "pass-through", "pass through"] },
  ],
  W: [
    { en: "Medicine-Ball Drills & Throws", pt: "Medicine ball e arremessos", cap: ["potência", "coordenação", "precisão", "resistência muscular"], kw: ["wall ball", "wallball", "medicine", "med ball", "medball", "slam ball", "mb "] },
    { en: "Kettlebell", pt: "Kettlebells", cap: ["potência", "resistência muscular", "coordenação", "equilíbrio"], kw: ["kettlebell", "kb ", "kb-", "swing", "turkish"] },
    { en: "Dumbbell", pt: "Dumbbells", cap: ["força", "potência", "coordenação", "equilíbrio"], kw: ["dumbbell", "db ", "db-", "devil press", "halter"] },
    { en: "Clean & Jerk", pt: "Clean e jerk", cap: ["potência", "velocidade", "coordenação", "agilidade", "equilíbrio", "precisão", "flexibilidade"], kw: ["clean"] },
    { en: "Snatch", pt: "Arranque", cap: ["potência", "velocidade", "coordenação", "agilidade", "equilíbrio", "precisão", "flexibilidade"], kw: ["snatch", "arranque"] },
    { en: "Presses", pt: "Empurradas de ombro", cap: ["força", "potência", "precisão"], kw: ["jerk", "press", "desenvolvimento"], antigo: ["Força de membros superiores"] },
    { en: "Squats", pt: "Agachamentos", cap: ["força", "flexibilidade", "equilíbrio"], kw: ["squat", "thruster", "goblet", "lunge", "agachamento"], antigo: ["Força de membros inferiores"] },
    { en: "Deadlifts", pt: "Levantamentos de chão", cap: ["força", "potência", "coordenação"], kw: ["deadlift", "sdhp", "sumo", "rdl", "good morning", "terra"], antigo: ["Força de cadeia posterior"] },
  ],
};
// Subcategoria de um movimento: `subcategoria` nos dados (nome em inglês ou português), senão pelo nome
// do movimento, senão pelo `padrao` antigo. Devolve null quando não dá para decidir (ex.: "Calorias" sem o
// ergômetro). Os trechos de `kw` casam no início de uma palavra: "row" casa "row" e "rowing", não "arrow".
const palavras = (t) => " " + norm(t).replace(/[^a-z0-9]+/g, " ").trim() + " ";
function subcatDe(m) {
  const lista = TAXONOMIA[m.base]; if (!lista) return null;
  if (m.subcategoria) { const s = lista.find((x) => norm(x.en) === norm(m.subcategoria) || norm(x.pt) === norm(m.subcategoria)); if (s) return s.en; }
  const n = palavras(m.nome);
  for (const s of lista) if (s.kw.some((k) => n.includes(palavras(k).trimEnd()))) return s.en;
  const ant = lista.find((s) => (s.antigo || []).includes(m.padrao)); return ant ? ant.en : null;
}
// Subcategoria de um nome de exercício sem a modalidade (ex.: troca "Wall walk → Remo (cal)").
function subcatQualquer(nome) {
  for (const b of ORDER) { const en = subcatDe({ base: b, nome }); if (en) return TAXONOMIA[b].find((s) => s.en === en); }
  return null;
}
// Índices de força do modelo por grupo muscular, mostrados pela subcategoria de W da tabela base
// (exemplos tirados dela).
const FORCA_SUB = {
  "membros inferiores": { en: "Squats", ex: "Front Squat, Back Squat, Overhead Squat, Thruster" },
  "cadeia posterior": { en: "Deadlifts", ex: "Deadlift, Sumo Deadlift High Pull, Romanian Deadlift" },
  "membros superiores": { en: "Presses", ex: "Shoulder Press, Push Press, Push Jerk, Bench Press" },
};
function forcaSub(m) {
  const f = FORCA_SUB[norm(m.nome)] || (m.subcategoria && { en: m.subcategoria, ex: m.exemplos });
  if (!f) return null;
  const s = TAXONOMIA.W.find((x) => x.en === f.en);
  return s ? { pt: s.pt, en: s.en, ex: f.ex || "" } : null;
}
const MODN = { F: "Foundation", Sc: "Scale", Rx: "Rx", AD: "Adaptado" };
const NIVEL = { dor: "dor", atencao: "warn", info: "info" };
// "pos": informação positiva (ex.: frequência alta), mostrada em verde e fora de "Atenção hoje".
const SEVRANK = { dor: 0, warn: 1, pos: 2, info: 2, "": 3 };

const ICON = {
  alert: '<svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.5 15 14H1z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M8 6v3.6M8 11.6v.4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  swap: '<svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true"><path d="M2 5h10l-3-3M14 11H4l3 3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  left: '<svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3 5 8l5 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  right: '<svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true"><path d="m6 3 5 5-5 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  x: '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  search: '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><circle cx="7" cy="7" r="4.8" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="m10.5 10.5 3.5 3.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  ratio: '<svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true"><path d="M2 13h4V4H2zM10 13h4V9h-4z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>',
  back: '<svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8a5 5 0 1 0 1.5-3.5M3 2v3h3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  load: '<svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true"><path d="M2 13h3V8H2zM6.5 13h3V5h-3zM11 13h3V2h-3z" fill="currentColor"/></svg>',
  new: '<svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M8 5v6M5 8h6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  steth: '<svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 1.8v4a3 3 0 0 0 6 0v-4M3 1.8h1.2M9 1.8H7.8M6 8.8v1.7a3.2 3.2 0 0 0 6.4 0V9" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/><circle cx="12.4" cy="7.4" r="1.6" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>',
  freq: '<svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="3" width="12" height="11" rx="2" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M2 6.5h12M5.5 1.6v2.6M10.5 1.6v2.6M5.6 10l1.7 1.6 3.2-3.2" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  star: '<svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true"><path d="m8 1.8 1.9 4 4.3.5-3.2 3 .9 4.3L8 11.4l-3.9 2.2.9-4.3-3.2-3 4.3-.5z" fill="currentColor"/></svg>',
  clock: '<svg width="11" height="11" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M8 4.6V8l2.4 1.6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  menu: '<svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 4h11M2.5 8h11M2.5 12h11" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  install: '<svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2v8m0 0-3-3m3 3 3-3M3 12.5h10" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  code: '<svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true"><path d="M5.5 4 2 8l3.5 4M10.5 4 14 8l-3.5 4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};
// Ícone de cada tipo de alerta (campo `icone` em docs/formato-dados.md).
const ICONE_ALERTA = { alerta: "alert", comparacao: "ratio", retorno: "back", volume: "load", novo: "new", recorde: "star", troca: "swap" };
const REGIAO = { quadril: "Quadril", joelho: "Joelho", lombar: "Lombar", tornozelo: "Tornozelo", aquiles: "Tendão calcâneo", ombro: "Ombro", punho: "Punho", cotovelo: "Cotovelo", cervical: "Cervical" };
const regiaoTxt = (r) => REGIAO[r] || (r ? r[0].toUpperCase() + r.slice(1) : "");
// Como cada alerta aparece. Sem quantificar dor e sem conduta: o coach decide o que fazer.
// - dor: "Dor: Lombar", ícone de atenção em vermelho (a pessoa pergunta como o aluno está).
// - região sem dor (cirurgia, restrição, limitação): estetoscópio e a descrição.
// - frequência alta: positivo, em verde, para valorizar a presença do aluno.
// - aluno novo: conta as aulas que já apareceram na lousa (não dá para saber a 1ª aula real).
function tipoAlerta(o) {
  const reg = o.regiao ? regiaoTxt(o.regiao) : "";
  if (o.nivel === "dor") { const t = `Dor: ${o.titulo || reg}`; return { lv: "dor", ic: "alert", t, tit: t, txt: o.texto }; }
  if (o.regiao) return { lv: "warn", ic: "steth", t: `${o.titulo || reg}: ${o.curto || o.texto || ""}`.replace(/: $/, ""), tit: o.titulo || reg, txt: o.texto };
  if (o.icone === "volume") { const t = `Frequência alta: ${String(o.titulo || "").replace(" nos últimos ", " em ")}`; return { lv: "pos", ic: "freq", t, tit: `Frequência alta: ${o.titulo || ""}`, txt: "" }; }
  if (o.icone === "novo") { const m = String(o.titulo || "").match(/^Novo:?\s*(.+)$/i); const t = m ? `Novo · ${m[1]} registrada` : o.titulo; return { lv: "info", ic: "new", t, tit: t, txt: "O histórico do aluno começa na primeira lousa com o nome dele." }; }
  // Retorno e outros: só o fato (título), sem a orientação que vinha no texto.
  const lv = NIVEL[o.nivel] || "info", ic = ICONE_ALERTA[o.icone] || "alert";
  const txt = o.icone === "retorno" ? "" : o.texto;
  return { lv, ic, t: o.curto || o.titulo || o.texto || "", tit: o.titulo || o.texto || "", txt };
}
const big = (s) => s.replace(/width="13" height="13"/, 'width="18" height="18"');

// ---------- índices ----------
function indexar(d) {
  const alunos = Object.fromEntries((d.alunos || []).map((a) => [a.id, a]));
  const wods = Object.fromEntries((d.wods || []).map((w) => [w.id, w]));
  // Dias da aba Aula: também os que só têm WOD programado, ainda sem alunos.
  const datas = [...new Set([...(d.dias || []), ...(d.aulas || []), ...(d.wods || [])].map((x) => x.data).filter(Boolean))].sort();
  let hor = (d.horarios || []).slice();
  if (!hor.length) hor = [...new Set((d.aulas || []).map((a) => a.turma))].sort().map((t) => ({ turma: t, inicio: t.replace("h", "") .padStart(2, "0") + ":00", fim: t.replace("h", "").padStart(2, "0") + ":50" }));
  hor.sort((a, b) => minutos(a.inicio) - minutos(b.inicio));
  if (CFG.HORARIOS_VISIVEIS.length && !(DEV && !M.PRD)) hor = hor.filter((h) => CFG.HORARIOS_VISIVEIS.includes(h.turma));
  const nomes = indiceNomes(d.alunos);
  return { alunos, wods, datas, hor, nomes };
}

const diaDe = (data) => (S.dados.dias || []).find((x) => x.data === data);
// Turmas do dia: as de `dias[].horarios` quando o dia tem horário especial (ex.: feriado), senão as de sempre.
// Num dia especial todas as turmas dele aparecem, e a lista vem só do check-in (sem estimar pela turma habitual).
function horDo(data) {
  const esp = diaDe(data)?.horarios; if (!esp?.length) return IX.hor;
  const pm = (t) => { const [h, m = "00"] = t.split("h"); return `${h.padStart(2, "0")}:${(m || "00").padStart(2, "0")}`; };
  return esp.map((t) => (S.dados.horarios || []).find((h) => h.turma === t) || { turma: t, inicio: pm(t), fim: ((m) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`)(minutos(pm(t)) + 50) })
    .sort((a, b) => minutos(a.inicio) - minutos(b.inicio));
}
const semCheckinDo = (data) => diaDe(data)?.horarios?.length ? [] : CFG.LISTA_SEM_CHECKIN;
// dias[data].fichas: as fichas de `dados` mais quem está em cada turma do dia (js/turma.js). Refeito quando algo muda.
let cacheFichas = {};
function fichasDe(data) {
  const c = cacheFichas, hoje = isoDia(agora());
  if (c.data !== data || c.hoje !== hoje || c.dados !== S.dados || c.checkins !== S.checkins)
    cacheFichas = { data, hoje, dados: S.dados, checkins: S.checkins, fichas: fichasDoDia({ dados: S.dados, checkins: S.checkins, nomes: IX.nomes, data, turmas: horDo(data).map((h) => h.turma), hoje: isoDia(agora()), semCheckin: semCheckinDo(data) }) };
  return cacheFichas.fichas;
}
const fichaDe = (data, id) => fichasDe(data)[id] || {};
const wodsDoDia = (data) => {
  const ids = diaDe(data)?.wods || [...new Set((S.dados.aulas || []).filter((a) => a.data === data).flatMap((a) => a.wods || []))];
  const lista = ids.length ? ids.map((i) => IX.wods[i]).filter(Boolean) : (S.dados.wods || []).filter((w) => w.data === data);
  return lista;
};

const fonteDaAula = (data, turma) => montarTurma({ dados: S.dados, checkins: S.checkins, nomes: IX.nomes, data, turma, hoje: isoDia(agora()), semCheckin: semCheckinDo(data) });
// Lista de quem vem: de js/turma.js (dia passado: lousa; senão check-in), mais quem o coach adicionou.
function listaDaAula(data, turma) {
  const { itens } = fonteDaAula(data, turma);
  const base = (S.dados.aulas || []).find((a) => a.data === data && a.turma === turma);
  const porId = Object.fromEntries((base?.alunos || []).map((e) => [e.aluno, e]));
  const ja = new Set(itens.map((e) => e.aluno).filter(Boolean));
  const extras = (S.ui.added[data + "|" + turma] || []).filter((id) => !ja.has(id)).map((id) => ({ ...(porId[id] || {}), aluno: id, extra: true }));
  return itens.concat(extras);
}

// ---------- relógio / dia / turma ----------
function diaPadrao() {
  const hoje = isoDia(agora());
  if (IX.datas.includes(hoje)) return hoje;
  return IX.datas.find((d) => d > hoje) || IX.datas[IX.datas.length - 1] || hoje;
}
function autoIndex(data) {
  const n = agora().getHours() * 60 + agora().getMinutes();
  if (data !== isoDia(agora())) return { i: 0, live: false, hoje: false };
  const H = horDo(data);
  for (let i = 0; i < H.length; i++) if (n < minutos(H[i].fim)) return { i, live: n >= minutos(H[i].inicio), hoje: true };
  return { i: H.length - 1, live: false, hoje: true, acabou: true };
}
function turmaIdx() {
  const a = autoIndex(S.ui.dia);
  return { ...a, idx: Math.max(0, Math.min(horDo(S.ui.dia).length - 1, a.i + S.ui.off)) };
}
const clockText = () => { const d = agora(); return pad(d.getHours()) + ":" + pad(d.getMinutes()); };

// ---------- gráfico de 1RM ----------
function lineChart(pts) {
  const W = 420, H = 170, L = 34, R = 58, T = 14, B = 24;
  const xs = pts.map((p) => p.date.getTime()), ys = pts.map((p) => p.est);
  const x0 = Math.min(...xs), x1 = Math.max(agora().getTime(), Math.max(...xs) + DAY);
  const step = (Math.max(...ys) - Math.min(...ys)) > 60 ? 20 : 10;
  const y0 = Math.floor((Math.min(...ys) - 6) / step) * step, y1 = Math.ceil((Math.max(...ys) + 6) / step) * step;
  const X = (v) => L + (v - x0) / (x1 - x0) * (W - L - R), Y = (v) => T + (1 - (v - y0) / (y1 - y0)) * (H - T - B);
  let g = "";
  for (let v = y0; v <= y1; v += step) g += `<line class="gl" x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}"/><text class="ax" x="${L - 6}" y="${Y(v) + 3}" text-anchor="end">${v}</text>`;
  const MES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
  for (let d = new Date(new Date(x0).getFullYear(), new Date(x0).getMonth() + 1, 1); d.getTime() <= x1; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) g += `<text class="ax" x="${X(d.getTime())}" y="${H - 6}" text-anchor="middle">${MES[d.getMonth()]}</text>`;
  let segs = "";
  for (let i = 1; i < pts.length; i++) { const a = pts[i - 1], b = pts[i]; segs += `<path class="ln${(a.fs || b.fs) ? " dash" : ""}" d="M${X(a.date.getTime()).toFixed(1)} ${Y(a.est).toFixed(1)}L${X(b.date.getTime()).toFixed(1)} ${Y(b.est).toFixed(1)}"/>`; }
  const path = pts.map((p, i) => (i ? "L" : "M") + X(p.date.getTime()).toFixed(1) + " " + Y(p.est).toFixed(1)).join("");
  const area = path + `L${X(xs[xs.length - 1]).toFixed(1)} ${Y(y0)}L${X(xs[0]).toFixed(1)} ${Y(y0)}Z`;
  const last = pts[pts.length - 1];
  const dots = pts.map((p, i) => `<circle class="pt${p.fs ? " est" : ""}" r="${i === pts.length - 1 ? 5 : 3.6}" cx="${X(p.date.getTime())}" cy="${Y(p.est)}"><title>${dd(p.date)}: ${esc(p.desc || "")} → ${p.fs ? "≈ " : ""}${fmt(Math.round(p.est))} lb (${kg(p.est)} kg)</title></circle>`).join("");
  const lx = X(last.date.getTime()) + 8, ly = Y(last.est);
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="1RM de ${Math.round(pts[0].est)} a ${Math.round(last.est)} lb">${g}<path class="ar" d="${area}"/>${segs}${dots}<text class="lb" x="${lx}" y="${ly + 1}">${last.fs ? "≈" : ""}${Math.round(last.est)} lb</text><text class="lbk" x="${lx}" y="${ly + 13}">${kg(last.est)} kg</text></svg>`;
}

// ---------- M | G | W ----------
function balance(blocks) {
  const fimHoje = deIso(isoDia(agora()));
  const res = ORDER.map((b) => { const hit = blocks.filter((x) => x.st.includes(b)); const feitos = hit.filter((x) => x.date <= fimHoje); return { b, c: hit.length, last: feitos.length ? feitos[feitos.length - 1].date : null, prox: hit.find((x) => x.date > fimHoje)?.date || null }; });
  const tot = res.reduce((a, x) => a + x.c, 0) || 1;
  res.forEach((x) => { x.p = x.c / tot; x.status = x.p < .22 ? "pouco" : x.p > .45 ? "muito" : "equilibrado"; x.since = x.last ? ageDays(isoDia(x.last)) : null; });
  const least = res.slice().sort((a, b) => a.c - b.c || (b.since ?? 999) - (a.since ?? 999))[0];
  return { res, least, tot };
}
// `semStatus`: na aba Período não há rótulo de equilíbrio. O objetivo ali é ver o foco do período,
// que pode concentrar uma modalidade de propósito.
function mgwTiles(bal, semStatus) {
  return `<div class="mgw">${bal.res.map((x) => `<div class="mgw-t${!semStatus && x.status === "pouco" ? " low" : ""}">
    <div class="L"><b>${x.b}</b><span>${BASES[x.b]}</span></div>
    <div class="ct tnum">${x.c} ${x.c === 1 ? "bloco" : "blocos"} · ${Math.round(x.p * 100)}%</div>
    <div class="sh"><span style="width:${Math.round(x.p * 100)}%"></span></div>
    ${semStatus ? "" : `<div class="st">${x.status}</div>`}
    <div class="ls">${x.last ? `<span class="ult" title="último bloco">${ICON.clock}<span class="sr">último:</span> ${dd(x.last)} (${x.since === 0 ? "hoje" : `há ${x.since} d`})</span>` : x.prox ? `<span class="ult" title="próximo bloco programado">próximo: ${dd(x.prox)}</span>` : "nenhum no mês"}</div></div>`).join("")}</div>`;
}

// ---------- telas ----------
function kind() { return window.innerWidth >= 900 ? "tablet" : "phone"; }

function render() {
  const focusQ = document.activeElement && document.activeElement.id === "q";
  const caret = focusQ ? document.activeElement.selectionStart : null;
  // Guarda a rolagem das áreas que rolam, para um toque não levar a tela de volta ao topo.
  const rolagem = [".per", ".listwrap", ".side"].map((q) => [q, root.querySelector(q)?.scrollTop || 0]);
  if (S.tela === "carregando") root.innerHTML = `<div class="login"><p>Carregando…</p></div>`;
  else if (S.tela === "login") root.innerHTML = loginView();
  else if (S.tela === "erro") root.innerHTML = `<div class="login"><form>${marcaLogin()}<p>${esc(S.erro)}</p><button type="button" class="dev-link" data-act="recarregar">Tentar de novo</button>${DEV ? `<button type="button" class="dev-link" data-act="dev">Carregar arquivo (desenvolvimento)</button>` : ""}${rodapeLogin()}</form></div>`;
  else root.innerHTML = S.ui.tab === "periodo" ? periodoView() : aulaView();
  if (S.ui.menu && root.firstElementChild) root.firstElementChild.insertAdjacentHTML("beforeend", menuView());
  if (S.ui.ios && root.firstElementChild) root.firstElementChild.insertAdjacentHTML("beforeend", instalarIosView());
  if (S.ui.toast && root.firstElementChild) root.firstElementChild.insertAdjacentHTML("beforeend", `<div class="toast" role="status">${esc(S.ui.toast)}</div>`);
  for (const [q, y] of rolagem) { const el = root.querySelector(q); if (el && y) el.scrollTop = y; }
  rolarAula();
  if (focusQ) { const i = root.querySelector("#q"); if (i) { i.focus(); i.setSelectionRange(caret, caret); } }
}

// Treino e Aula são a mesma tela: a aba Treino só rola até o "Treino do dia" e a Aula volta ao topo.
// Ao abrir um dia passado ou futuro pelo "Ver treino", começa na primeira turma com alunos (hoje, na turma atual).
function offPrimeiraTurma(dia) {
  const a = autoIndex(dia); if (a.hoje) return 0;
  const i = horDo(dia).findIndex((h) => listaDaAula(dia, h.turma).length);
  return i < 0 ? 0 : i - a.i;
}
function rolarAula() {
  const lw = S.ui.rolar && root.querySelector(".listwrap"); if (!lw) return;
  const alvo = S.ui.rolar === "treino" ? root.querySelector(".aula-tr") : null;
  const y = alvo ? lw.scrollTop + alvo.getBoundingClientRect().top - lw.getBoundingClientRect().top - 6 : S.ui.rolar === "aula" ? 0 : null;
  // Um render no meio da rolagem suave a interrompe: o pedido vale até ela terminar.
  clearTimeout(rolarAula.t); rolarAula.t = setTimeout(() => { S.ui.rolar = null; }, 900);
  if (y != null) lw.scrollTo({ top: y, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
}

// ---------- marca do box (white label) ----------
const nomeBox = () => CFG.BOX.nome || S.dados?.box?.nome || "Box";
// O logo também é a entrada escondida do modo DEV: 5 toques seguidos (ver toqueLogo).
const logoBox = (cls) => CFG.BOX.logo ? `<span class="logo ${cls || ""}" data-act="logo"><img src="${esc(CFG.BOX.logo)}" alt="" width="40" height="40"></span>` : "";
const marcaLogin = () => `<div class="login-marca">${logoBox("grande")}<h1>${esc(nomeBox())}</h1></div>`;
const rodapeLogin = () => `<div class="login-rodape">${esc(CFG.PRODUTO)}${DEV ? ` · <b>modo DEV</b> · <button type="button" class="dev-link mini" data-act="modo">voltar ao modo produção</button>` : ""}</div>`;

function loginView() {
  return `<div class="login"><form id="login" autocomplete="on">
    ${marcaLogin()}
    <p>Digite a senha do box para abrir os dados das turmas. Ela fica guardada neste aparelho.</p>
    <label>Senha do box<input type="password" name="senha" autocomplete="current-password" required></label>
    <div class="erro" role="alert">${esc(S.erro)}</div>
    <button type="submit">Entrar</button>
    ${DEV ? `<button type="button" class="dev-link" data-act="dev">Carregar arquivo (desenvolvimento)</button>` : ""}
    ${rodapeLogin()}
  </form></div>`;
}

function topo(k) {
  const tabs = `<div class="tabs" role="tablist"><button role="tab" data-tab="treino" aria-selected="${S.ui.tab === "treino"}">Treino</button><button role="tab" data-tab="aula" aria-selected="${S.ui.tab === "aula"}">Aula</button><button role="tab" data-tab="periodo" aria-selected="${S.ui.tab === "periodo"}">Panorama</button></div>`;
  const brand = `<span class="brand">${logoBox()}<span class="brand-n">${esc(nomeBox())}</span></span>`;
  const meta = `<span class="meta">${S.offline ? `<span class="offline" title="Sem conexão: mostrando a última cópia guardada">offline</span>` : ""}<span class="tnum">${clockText()}</span>${DEV ? `<button class="ico-btn dev" data-act="dev" aria-label="Ferramentas de desenvolvimento">DEV</button>` : ""}<button class="ico-btn menu-btn" data-act="menu" aria-label="Menu" aria-expanded="${S.ui.menu}">${ICON.menu}</button></span>`;
  return k === "tablet"
    ? `<div class="brandrow">${brand}${tabs}${meta}</div>`
    : `<div class="brandrow">${brand}${meta}</div>${tabs}`;
}

// Tema: "sistema" segue o aparelho (prefers-color-scheme); "light"/"dark" fixam pelo
// atributo data-theme do <html>, que o CSS já respeita. Guardado neste navegador; o
// index.html aplica a escolha antes do primeiro desenho.
const CHAVE_TEMA = "cfmaster.tema";
function temaAtual() { const t = document.documentElement.dataset.theme; return t === "light" || t === "dark" ? t : "sistema"; }
function trocarTema(t) {
  if (t === "light" || t === "dark") document.documentElement.dataset.theme = t;
  else delete document.documentElement.dataset.theme;
  try { if (t === "light" || t === "dark") localStorage.setItem(CHAVE_TEMA, t); else localStorage.removeItem(CHAVE_TEMA); } catch { /* navegação privada: vale só nesta visita */ }
  render();
}

// Menu: instalar, tema, modo DEV/produção, sair.
function menuView() {
  const inst = PWA.instalado ? `<div class="mi-nota">App instalado neste aparelho.</div>`
    : PWA.prompt ? `<button class="mi" data-act="instalar">${ICON.install}<span>Instalar o app<small>Abre em tela cheia, com ícone na tela inicial e sem internet</small></span></button>`
    : PWA.ios ? `<button class="mi" data-act="instalar-ios">${ICON.install}<span>Instalar o app<small>Veja como pôr o app na Tela de Início do iPhone ou iPad</small></span></button>`
    : `<div class="mi-nota">${ICON.install}<span>Para instalar, use o menu do navegador e escolha <b>Instalar app</b> ou <b>Adicionar à tela inicial</b>.</span></div>`;
  return `<div class="scrim menu-scrim" data-act="menu"></div><div class="menu" role="menu" aria-label="Menu">
    <div class="menu-h">${logoBox()}<div><b>${esc(nomeBox())}</b><small>${esc(CFG.PRODUTO)} · modo ${DEV ? "DEV" : "produção"}</small></div></div>
    ${inst}
    <div class="mi-tema" role="group" aria-label="Tema"><span>Tema</span><div class="tema-seg">${[["sistema", "Sistema"], ["light", "Claro"], ["dark", "Escuro"]].map(([v, t]) => `<button data-tema="${v}" aria-pressed="${temaAtual() === v}">${t}</button>`).join("")}</div></div>
    ${DEV ? `<button class="mi" data-act="modo">${ICON.code}<span>Voltar ao modo produção<small>Usa só os dados publicados</small></span></button>` : ""}
    ${PWA.atualizacao ? `<button class="mi" data-act="atualizar-app">${ICON.back}<span>Atualizar o app<small>Há uma versão nova publicada</small></span></button>` : ""}
    <button class="mi perigo" data-act="sair">${ICON.x}<span>Sair<small>Apaga a senha e os dados deste aparelho</small></span></button>
  </div>`;
}

// iPhone/iPad não têm o botão de instalar do Android (beforeinstallprompt): a instalação
// é feita pelo próprio Safari. Esta página explica o caminho.
const COMPARTILHAR = '<svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 10V1.8M5.2 4.4 8 1.6l2.8 2.8M5 7H3.5v7.5h9V7H11" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const MAIS = '<svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3v10M3 8h10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><rect x="1.5" y="1.5" width="13" height="13" rx="3" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>';
function instalarIosView() {
  const passos = [
    `Abra este endereço no <b>Safari</b>. Em outro navegador o caminho é parecido, mas no Safari ele sempre funciona.`,
    `Toque em <b>Compartilhar</b> <span class="ios-ico">${COMPARTILHAR}</span> na barra do Safari. Se não aparecer, toque antes em <b>•••</b> ao lado do endereço.`,
    `Role a lista e toque em <b>Adicionar à Tela de Início</b> <span class="ios-ico">${MAIS}</span>.`,
    `Deixe ligado <b>Abrir como App Web</b>, se aparecer, e toque em <b>Adicionar</b>.`,
    `Pronto: abra pelo ícone <b>${esc(nomeBox())}</b> na Tela de Início. Ele abre em tela cheia e funciona sem internet.`,
  ];
  return `<div class="ios-pag" role="dialog" aria-modal="true" aria-label="Instalar no iPhone">
    <div class="ios-topo"><button class="ico-btn" data-act="fechar-ios" aria-label="Voltar">${ICON.left}</button><b>Instalar no iPhone</b></div>
    <div class="ios-corpo">
      <div class="ios-marca">${logoBox()}<div><b>${esc(nomeBox())}</b><small>No iPhone e no iPad o app é instalado pelo Safari, em poucos toques.</small></div></div>
      <ol class="ios-passos">${passos.map((p) => `<li>${p}</li>`).join("")}</ol>
      <button class="ios-ok" data-act="fechar-ios">Entendi</button>
    </div>
  </div>`;
}

function aulaView() {
  const k = kind();
  const H = horDo(S.ui.dia);
  if (!H.length) return `<div class="app ${k}"><div class="topbar">${topo(k)}</div><div class="empty">Os dados não têm turmas.</div></div>`;
  const T = turmaIdx(); const tk = H[T.idx].turma; const dia = S.ui.dia;
  let tag = "", tagc = "";
  if (T.hoje && S.ui.off === 0 && !T.acabou) tag = T.live ? "Agora" : "Próxima";
  else if (T.hoje && S.ui.off !== 0) { tag = S.ui.off < 0 ? "Anterior" : "Seguinte"; tagc = " other"; }
  const items = listaDaAula(dia, tk).map((e) => {
    const a = e.aluno ? IX.alunos[e.aluno] : null;
    const fi = a ? fichaDe(dia, a.id) : {};
    const fl = (fi.alertas || []).map((x) => ({ ...tipoAlerta(x), o: x }));
    if (e.extra && a) fl.push({ lv: "info", ic: "swap", t: `Costuma vir às ${a.turma_habitual || "?"}` });
    // Treino de força: tags "Conferir" (fora de DL ≥ BS ≥ SP, abaixo de 75% da referência) e referência imprecisa.
    for (const al of e.analise_forca?.alertas || []) fl.push({ lv: "warn", ic: "alert", t: al.texto });
    if (!e.resultado && a) for (const l of preAulaInfo(a.id, dia)) if (l.imprecisa) fl.push({ lv: "warn", ic: "alert", t: `Referência de carga imprecisa: ${l.mov}`, naLinha: true });
    const sv = fl.some((x) => x.lv === "dor") ? "dor" : fl.some((x) => x.lv === "warn") ? "warn" : fl.some((x) => x.lv === "pos") ? "pos" : fl.length ? "info" : "";
    return { e, a, fi, fl, sv, id: a ? a.id : "nc:" + e.nome, nome: a ? label(a) : e.nome };
  });
  items.sort((p, q) => SEVRANK[p.sv] - SEVRANK[q.sv] || p.nome.localeCompare(q.nome, "pt"));
  const isAttn = (x) => x.sv === "dor" || x.sv === "warn";
  const nAlert = items.filter(isAttn).length;
  const shown = S.ui.onlyAlert ? items.filter(isAttn) : items;
  if (k === "tablet" && (!S.ui.sel || !items.some((x) => x.id === S.ui.sel)) && items.length) S.ui.sel = items[0].id;
  const attn = shown.filter(isAttn), rest = shown.filter((x) => !isAttn(x));
  let list = "";
  if (attn.length) list += `<div class="sect attn">${ICON.alert} Atenção hoje · ${nAl(attn.length)}</div>` + attn.map(card).join("");
  // Título da lista diz de onde ela veio: estimativa (turma habitual), check-in do Tecnofit ou lousa.
  const fonte = fonteDaAula(dia, tk).fonte;
  const titTurma = fonte === "estimativa" ? "Turma estimada a partir do histórico" : fonte === "final" || fonte === "previa" ? "Turma check-in Tecnofit" : "Turma";
  if (rest.length) list += `<div class="sect">${titTurma} · ${nAl(rest.length)}</div>` + rest.map(card).join("");
  if (!items.length) list = `<div class="sect">Nenhum aluno na lista desta turma</div>`;
  else if (!shown.length) list = `<div class="sect">Nenhum aluno com alerta nesta turma</div>`;
  const iDia = IX.datas.indexOf(dia);
  const top = `<div class="topbar">${topo(k)}
    <div class="sess">
      <button class="arrow" data-act="prev" aria-label="Turma anterior" ${T.idx === 0 ? "disabled" : ""}>${ICON.left}</button>
      <div class="sess-mid"><div><span class="sess-hour tnum">${esc(tk)}</span>${tag ? `<span class="sess-tag${tagc}">${tag}</span>` : ""}</div>
        <div class="sess-sub"><span class="dia"><button data-act="dia-" aria-label="Dia anterior" ${iDia <= 0 ? "disabled" : ""}>${ICON.left}</button><span class="tnum">${diaTxt(dia)}</span><button data-act="dia+" aria-label="Próximo dia" ${iDia < 0 || iDia >= IX.datas.length - 1 ? "disabled" : ""}>${ICON.right}</button></span> · ${nAl(items.length)}${T.hoje && S.ui.off !== 0 ? ` · <button class="backnow" data-act="now">voltar para a turma atual</button>` : ""}${!T.hoje ? ` · <button class="backnow" data-act="hoje">ir para hoje</button>` : ""}</div></div>
      <button class="arrow" data-act="next" aria-label="Próxima turma" ${T.idx === H.length - 1 ? "disabled" : ""}>${ICON.right}</button>
    </div>
    <div class="tools">
      <div class="search">${ICON.search}<input id="q" type="text" autocomplete="off" placeholder="Adicionar aluno (nome ou apelido)…" aria-label="Adicionar aluno à turma" value="${esc(S.ui.q)}" role="combobox" aria-expanded="${S.ui.q ? "true" : "false"}">${S.ui.q ? acList(dia, tk) : ""}</div>
      <button class="filt" data-act="filt" aria-pressed="${S.ui.onlyAlert}" aria-label="Mostrar só quem pede atenção">${ICON.alert} ${nAlert}</button>
    </div>
  </div>`;
  const cnt = (m) => items.filter((x) => x.e.modalidade === m).length;
  const temRes = items.some((x) => x.e.resultado);
  const sum = !temRes ? "" : `<div class="summary">${["Rx", "Sc", "F", "AD"].map((m) => `<span><b>${cnt(m)}</b> ${MODN[m]}</span>`).join("·")}</div>`;
  const selItem = items.find((x) => x.id === S.ui.sel);
  const wsDia = wodsDoDia(dia);
  const metaT = wsDia.map((w) => metaTurmaHtml(w, tk)).join("");
  const treino = wsDia.length ? `<div class="aula-tr"><div class="sect">Treino do dia</div>${wsDia.map((w) => treinoCard(w)).join("")}</div>` : "";
  let html = `<div class="app ${k}">${top}<div class="body"><div class="listwrap">${sum}<div class="grid">${list}</div>${metaT ? `<div class="aula-mt">${metaT}</div>` : ""}${treino}<div class="rodape">Dados gerados em ${esc(fmtGerado(S.dados.gerado_em))}${S.origem === "dev" ? " · arquivo local (desenvolvimento)" : ""}${S.checkins?.gerado_em ? `<br>Check-ins atualizados em ${esc(fmtGerado(S.checkins.gerado_em))}` : ""}</div></div>`;
  if (k === "tablet") html += `<aside class="side" aria-label="Detalhe do aluno">${selItem ? detail(selItem, false) : `<div class="empty">Toque num aluno para ver os detalhes.</div>`}</aside>`;
  html += `</div>`;
  if (k === "phone" && selItem) html += `<div class="scrim" data-act="close"></div><div class="sheet" role="dialog" aria-label="${esc(selItem.nome)}"><div class="grab"></div>${detail(selItem, true)}</div>`;
  return html + `</div>`;
}

function fmtGerado(s) {
  if (!s) return "?";
  const d = new Date(s);
  return isNaN(d) ? s : `${dd(d)} às ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// Origem da carga, sem julgar se é antiga: o coach vê há quanto tempo foi definida.
// `resumo` vem como "deadlift · 20/08 · já com −10%": tira os ajustes, que eram recomendação.
const resumoCarga = (c) => String(c.resumo || "").split(" · ").filter((p) => !/já com|até \d+%/i.test(p)).join(" · ");
function srcChip(c) {
  const r = resumoCarga(c);
  if (c.origem === "antigo") return `<span class="src velho">${ICON.clock}definida há ${c.dias_registro || "?"} dias</span>${r ? `<span>${esc(r)}</span>` : ""}`;
  if (c.origem === "estimado") return `<span class="src est">Estimado</span>${r ? `<span>${esc(r.replace(/^via /, "a partir do "))}</span>` : ""}`;
  return `<span class="src bruto">Registrado</span>${r ? `<span>${esc(r)}</span>` : ""}`;
}
// Exercício do WOD que tem carga: o único W do dia, se houver só um.
function movCarga(data) {
  const ms = wodsDoDia(data).flatMap((w) => (w.movimentos || []).filter((m) => m.base === "W"));
  return ms.length === 1 ? ms[0].nome : "";
}
// Resultado da lousa. "115/155/165" com o score "(5,4,3)" no WOD vira 5, 4 e 3 repetições.
// O título vem do tipo de score (Tempo, Rounds + reps…). O nome do exercício só entra quando o score é carga:
// antes, um tempo no dia com um único W (02/12, Russian Kettlebell Swing) aparecia com o nome do exercício.
// Nome de cada parte do score quando a lousa traz uma carga por exercício (Heavy Day 03/12: as cores da lousa dizem
// qual número é DL, Back Squat ou Shoulder Press). Vem da coluna score_partes da aba wods, na ordem do resultado.
function partesScore(ws, n) {
  for (const w of ws) {
    const p = Array.isArray(w.score_partes) ? w.score_partes : String(w.score_partes || "").split("/").map((x) => x.trim()).filter(Boolean);
    if (p.length === n) return p;
  }
  return null;
}
function resultadoHtml(r, data) {
  const ws = wodsDoDia(data);
  const ehCarga = /^(lb|kg)$/i.test(r.unidade || "") || /lb/i.test(r.texto || "");
  const mov = ehCarga ? movCarga(data) : "";
  const partes = String(r.texto ?? r.valor ?? "").split("/").map((x) => x.trim()).filter(Boolean);
  const blocos = ws.map((w) => String(w.descricao || "").match(/\((\d+(?:\s*,\s*\d+)+)\)/)).find(Boolean)?.[1].split(",").map((x) => x.trim());
  const lb = r.unidade === "lb" || /lb/.test(r.texto || "");
  const num = (x) => /^\d+(?:[.,]\d+)?$/.test(x);
  if (partes.length > 1 && partes.some(num)) {
    const nomes = ehCarga ? partesScore(ws, partes.length) : null;
    return `<div class="c-mov">${esc(nomes ? "Maior carga" : mov || "Resultado")}${lb ? " · lb" : ""}</div><div class="c-reps">${partes.map((v, i) => `<div><small>${nomes ? esc(nomes[i]) : blocos && blocos.length === partes.length ? `${blocos[i]} reps` : `${i + 1}º`}</small><b class="tnum">${esc(v)}</b>${lb && num(v) ? `<span class="tnum">${kg(Number(v.replace(",", ".")))} kg</span>` : `<span>${v === "Ø" ? "sem carga" : "&nbsp;"}</span>`}</div>`).join("")}</div>`;
  }
  const n = Number(r.valor);
  const rot = ehCarga ? mov || "Carga" : UN_LOUSA[norm(r.unidade)] || "Resultado";
  return `<div class="c-mov">${esc(rot)}</div><div class="c-lb"><span class="c-big tnum">${esc(r.valor ?? r.texto)}</span>${r.unidade && r.valor != null ? `<span class="c-unit">${esc(r.unidade)}</span>` : ""}</div>${lb && n ? `<span class="c-kg tnum">${kg(n)} kg</span>` : ""}`;
}

// ---------- cargas nos treinos de força (analise_forca, de scripts/analises/carga-de-forca.py) ----------
// Uma caixa por parte do score: "125 lb" + kg; "94% do 1RM ≈ 133 lb"; com referência, a barra (linha verde = 1RM de
// referência, ponto = 1RM de hoje), a data da referência e a variação; "★ Novo PR" com borda verde quando passa a
// referência; sem referência, "1ª carga registrada" ou, se a anterior foi adaptada, "Ref. imprecisa".
function forcaHtml(af) {
  const ps = af.partes || [], mesmoMov = ps.length > 1 && ps.every((p) => p.movimento === ps[0].movimento);
  const conf = new Set((af.alertas || []).filter((a) => a.tipo === "padrao" || a.tipo === "abaixo_ref").flatMap((a) => a.movimentos));
  const caixa = (p) => {
    const tit = mesmoMov && p.reps ? `${p.reps}RM` : p.movimento;
    if (p.carga_lb == null) return `<div><small>${esc(tit)}</small><span class="hd-v tnum"><b>${esc(p.texto || "—")}</b></span><span class="hd-rf">${p.texto === "Ø" ? "sem carga" : "&nbsp;"}</span></div>`;
    let rm = `<span class="hd-rm">${p.pct_1rm}% do 1RM ≈ ${p.rm1} lb</span>`;
    if (p.ref) {
      const pct = p.var_pct + 100, X = (v) => Math.min(100, Math.max(0, (v - 60) / 55 * 100)), cl = p.var_lb > 0 ? "up" : p.var_lb < 0 ? "dn" : "";
      const sn = (v) => v > 0 ? "+" : v < 0 ? "−" : "";
      rm += `<i class="hd-tr" title="Referência: 1RM ≈ ${p.ref.rm1} lb (${p.ref.reps} × ${p.ref.carga_lb} lb em ${dd(deIso(p.ref.data))})"><i class="hd-ref" style="left:${X(100)}%"></i><b class="hd-pt" style="left:${X(pct)}%"></b></i>`
        + (p.pr ? `<span class="hd-pr" title="Novo PR: o 1RM estimado de hoje passa a referência">${ICON.star}Novo PR</span>` : "")
        + `<span class="hd-rf">${dd(deIso(p.ref.data))}: 1RM ≈ ${p.ref.rm1} lb <b class="${cl}">${sn(p.var_pct)}${Math.abs(p.var_pct)}% (${sn(p.var_lb)}${Math.abs(p.var_lb)} lb)</b></span>`;
    } else if (p.imprecisa) rm += `<span class="hd-im">${ICON.alert}Ref. imprecisa</span><span class="hd-rf">${dd(deIso(p.imprecisa.data))}: ${p.imprecisa.carga_lb} lb</span>`;
    else rm += `<span class="hd-rf">1ª carga registrada</span>`;
    return `<div class="${conf.has(p.movimento) && !mesmoMov ? "hd-q" : ""}${p.pr ? " hd-novo" : ""}"><small>${esc(tit)}</small><span class="hd-v tnum"><b>${esc(String(p.carga_lb))}</b><em>lb</em><i>${kg(p.carga_lb)} kg</i></span>${rm}</div>`;
  };
  return `<div class="c-mov">${mesmoMov ? esc(ps[0].movimento) : "Maior carga"}</div><div class="c-reps hd">${ps.map(caixa).join("")}</div>`;
}

// ---------- zona da meta de tempo (zona_meta, de scripts/analises/zona-da-meta.py) ----------
const mesmoMovN = (a, b) => norm(a) === norm(b);
function refRM(alunoId, mov, ate) {
  const a = IX.alunos[alunoId]; if (!a || !a.cargas_ref) return null;
  const xs = a.cargas_ref.filter((c) => c.data < ate && mesmoMovN(c.movimento, mov)).map((c) => ({ data: c.data, lb: c.carga_lb, reps: c.reps, rm1: c.rm1_estimado, duvida: c.duvida }));
  for (const c of [...xs].sort((p, q) => q.rm1 - p.rm1 || p.data.localeCompare(q.data))) {
    const velho = (deIso(ate) - deIso(c.data)) / 864e5 > 182, abaixo = xs.filter((x) => x.data > c.data && x.rm1 < c.rm1).length;
    if (!(velho && abaixo > 3)) return c;
  }
  return null;
}
function cargaImprecisa(alunoId, mov, ate) {
  const a = IX.alunos[alunoId]; if (!a || !a.cargas_imprecisas) return null;
  return a.cargas_imprecisas.filter((c) => c.data < ate && mesmoMovN(c.movimento, mov)).sort((p, q) => q.data.localeCompare(p.data))[0] || null;
}
const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;
// Zona do tempo: abaixo do piso ("rapido"), na zona ("ok"), acima do teto ("fora") ou depois do cap ("xcap").
function zonaDoWod(w) {
  const z = w && w.zona_meta; if (!z) return null;
  const lo = valorScore(z.piso, "tempo"), hi = valorScore(z.teto, "tempo"), cap = z.cap ? valorScore(z.cap, "tempo") : null;
  return lo != null && hi != null ? { lo, hi, cap, z } : null;
}
const zonaTempo = (v, Z) => v < Z.lo ? "rapido" : v <= Z.hi ? "ok" : Z.cap && v > Z.cap ? "xcap" : "fora";
// Barra no cartão: escala de 0 a 110% do cap (o que passa de 100% é o espaço de quem estourou o cap).
// Amarelo até 85% do piso, degradê até o verde no piso, verde até o teto, vermelho depois (no cap, sem degradê).
function barraAlunoHtml(e, data) {
  const Z = wodsDoDia(data).map(zonaDoWod).find(Boolean); if (!Z) return "";
  const v = valorScore(e.resultado?.texto, "tempo"); if (v == null) return "";
  const fim = (Z.cap || Z.hi) * 1.1, X = (t) => Math.min(100, Math.max(0, t / fim * 100));
  const verm = Z.cap && Z.hi >= Z.cap ? Z.cap : Math.min(Z.hi * 1.1, Z.cap || Infinity);
  const fundo = `linear-gradient(90deg, var(--z-rap) 0%, var(--z-rap) ${X(Z.lo * 0.85)}%, var(--z-ok) ${X(Z.lo)}%, var(--z-ok) ${X(Z.hi)}%, var(--z-cap) ${X(verm)}%, var(--z-cap) 100%)`;
  const st = zonaTempo(v, Z);
  const dif = { rapido: `${mmss(Z.lo - v)} abaixo da meta`, ok: "na meta", fora: `${mmss(v - Z.hi)} acima da meta`, xcap: isFinite(v) ? `${mmss(v - Z.hi)} acima da meta` : "acima da meta (não terminou no cap)" }[st];
  const pv = isFinite(v) ? X(v) : (X(Z.cap || Z.hi) + 100) / 2;
  return `<div class="ab" role="img" aria-label="Tempo ${esc(e.resultado.texto)}; meta ${esc(Z.z.piso)} a ${esc(Z.z.teto)}${Z.cap ? `; cap ${esc(Z.z.cap)}` : ""}">
    <div class="ab-tr" style="background:${fundo}"><i class="ab-min" style="left:${X(Z.lo)}%"></i>${Z.hi !== Z.cap ? `<i class="ab-min" style="left:${X(Z.hi)}%"></i>` : ""}${Z.cap ? `<i class="ab-cap" style="left:${X(Z.cap)}%"></i>` : ""}<b class="ab-pt" style="left:${pv}%"></b></div>
    <div class="ab-lb tnum"><span class="ab-ml" style="left:${X(Z.lo)}%">${esc(Z.z.piso)}</span>${Z.cap ? `<span class="ab-cl">cap ${esc(Z.z.cap)}</span>` : ""}</div>
    <div class="ab-st ${st}">${dif}</div>
  </div>`;
}

// ---------- aula programada (só check-in): carga de referência do W do dia ----------
// Referência de carga para o W do dia, nesta ordem (JP, 07/12): 1) histórico do próprio movimento; 2) o padrão de
// movimento mais próximo; 3) o movimento com mais pontos em comum (barra acima da cabeça → Shoulder Press, não Deadlift).
const PROXIMOS = { "power clean and jerk": ["Split Jerk", "Shoulder Press"], "split jerk": ["Power Clean And Jerk", "Shoulder Press"] };
// Estimativa por outro movimento: Front Squat ≈ 80–85% do Back Squat (faixa já usada no app; não está nos materiais L1).
const ESTIMA = { "front squat": { de: "Back Squat", faixa: [0.80, 0.85] } };
const tituloMov = (n) => n.split(" ").map((p) => p[0].toUpperCase() + p.slice(1)).join(" ");
// Reps do primeiro bloco do movimento no WOD ("21-15-9 front squat" → 21). null = treino de força (sem reps fixas).
function repsIniciais(w, nome) {
  const ch = norm(nome);
  for (const l of String(w.descricao || "").split("\n")) if (norm(l).includes(ch)) { const m = l.match(/^\s*(\d+)(?:-\d+)+\s+/); if (m) return +m[1]; }
  return null;
}
const r5 = (x) => Math.round(x / 5) * 5;
// Uma linha por W do dia: {mov, valor, unidade, propria, de, ref, imprecisa, motivo, detalhe}. Valor só de referência sem dúvida.
function preAulaInfo(id, dia) {
  // Dia com recomendação pontual gravada no dados.json (scripts/analises/recomendacao-do-dia.py): só ela vale.
  const rec = diaDe(dia)?.recomendacoes;
  if (rec) return (rec[id] || []).map((l) => ({ ...l, propria: !l.de }));
  const out = [];
  for (const w of wodsDoDia(dia)) for (const m of (w.movimentos || []).filter((x) => x.base === "W")) {
    const n = tituloMov(m.nome), reps = repsIniciais(w, n), forca = norm(w.unidade) === "lb";
    if (!forca && !reps) continue;
    let ref = refRM(id, n, dia), de = n, faixa = [1, 1];
    if (!ref && !forca && ESTIMA[norm(n)]) { const es = ESTIMA[norm(n)]; ref = refRM(id, es.de, dia); de = es.de; faixa = es.faixa; }
    if (!ref && forca) for (const r of PROXIMOS[norm(n)] || []) { ref = refRM(id, r, dia); if (ref) { de = r; break; } }
    const im = !ref ? cargaImprecisa(id, n, dia) : null;
    if (!ref && !im) continue;
    const ab = ABREV_M[de] || de, quando = (r) => dd(deIso(r.data));
    if (im) { out.push({ mov: n, imprecisa: true, de: n, motivo: `${ABREV_M[n] || n} ${quando(im)}: ${im.carga_lb} lb em todos os blocos (adaptada)`,
      detalhe: `${n} em ${quando(im)}: a lousa tem um valor só (${im.carga_lb} lb) num WOD de vários blocos, ou seja, a mesma carga em todos os blocos (carga adaptada). Não dá para estimar o 1RM a partir dela.` }); continue; }
    if (ref.duvida) {
      const padrao = /fora do padr/.test(ref.duvida);
      out.push({ mov: n, imprecisa: true, de, ref, motivo: padrao ? `${quando(ref)}: ${ref.duvida.replace(/, fora do padr.*$/, " (fora do padrão)")}` : `${ab} ${quando(ref)}: ${ref.duvida}`,
        detalhe: `A referência usada seria ${de} em ${quando(ref)}: ${ref.reps} × ${ref.lb} lb (1RM ≈ ${ref.rm1} lb). `
          + (padrao ? `Na lousa desse dia, ${ref.duvida}. Pode ser uma restrição do aluno ou cores trocadas na leitura da lousa.` : `A leitura da lousa tem dúvida: "${ref.duvida}".`)
          + ` Conferir a foto da lousa de ${quando(ref)} antes de usar essa carga.${ref.nota && !padrao ? "" : ""}` }); continue; }
    const rm = faixa.map((f) => ref.rm1 * f), v = rm.map((x) => r5(x / (forca ? 1 : 1 + reps / 30)));
    const fx = (a) => a[0] === a[1] ? `${a[0]}` : `${a[0]}–${a[1]}`;
    const detalhe = (de === n ? `${n}: 1RM ≈ ${ref.rm1} lb (${ref.reps} × ${ref.lb} lb em ${quando(ref)}).`
        : forca ? `Sem histórico de ${n}. Referência mais próxima: ${de}, 1RM ≈ ${ref.rm1} lb (${ref.reps} × ${ref.lb} lb em ${quando(ref)}).`
        : `Sem histórico de ${n}. Estimado pelo ${de}: 1RM ≈ ${ref.rm1} lb (${ref.reps} × ${ref.lb} lb em ${quando(ref)}) × ${faixa.map((f) => Math.round(f * 100)).join("–")}% = 1RM de ${n} ≈ ${fx(rm.map(Math.round))} lb.`)
      + (forca ? "" : ` Para ${reps} reps, ${Math.round(100 / (1 + reps / 30))}% do 1RM (Epley): ${fx(v)} lb.`);
    out.push({ mov: n, valor: fx(v), unidade: forca ? "lb 1RM" : `lb × ${reps}`, propria: de === n, de, ref, detalhe });
  }
  return out;
}
function preAulaHtml(e, dia) {
  if (!e.aluno) return "";
  return preAulaInfo(e.aluno, dia).map((l) => l.imprecisa
    ? `<div class="pa-l"><span class="pa-m">${esc(l.mov)}</span><span class="pa-im">${ICON.alert}Referência de carga imprecisa</span></div><div class="pa-why">${esc(l.motivo)}</div>`
    : l.cargas ? `<div class="pa-l"><span class="pa-m">${esc(l.mov)}</span>${tagEst(l)}</div>${volumesHtml(l)}`
    : `<div class="pa-l"><span class="pa-m">${esc(l.mov)}</span><span class="pa-v tnum"><b>${esc(l.valor)}</b> ${esc(l.unidade)}</span>${rm1Ref(l)}${tagEst(l)}</div>${l.texto ? `<div class="pa-why">${esc(l.texto)}</div>` : ""}`).join("");
}
// PR (1RM) do movimento ao lado, só como referência rápida, no padrão do CrossFit (JP, 10/12).
const rm1Ref = (l) => l.rm1 ? `<span class="pa-rm"><span class="ex-sep">|</span>PR: ${esc(l.rm1)} lb</span>` : "";
const tagEst = (l) => l.propria ? "" : `<span class="pa-t out" title="${esc(l.fonte || `Estimado a partir de ${l.de}`)}">Estimado · ${esc(ABREV_M[l.de] || l.de)}</span>`;
// Heavy Day: a carga de todos os volumes do esquema (3RM: … | 2RM: … | 1RM: … lb); na lousa vai a de 1 rep.
const volumesHtml = (l) => `<div class="pa-vol tnum">${l.cargas.map((c) => `<span><small>${c.reps}RM:</small> <b>${esc(c.valor)}</b></span>`).join(`<span class="ex-sep">|</span>`)}<em>lb</em></div>`;
// Detalhe do aluno na aula programada: a origem de cada carga e, nos imprecisos, o que há no histórico.
function preAulaDetalhe(x) {
  if (!x.a || x.e.resultado) return "";
  const ls = preAulaInfo(x.a.id, S.ui.dia); if (!ls.length) return "";
  return `<div class="pa-det"><div class="blk-h">Referência de carga para hoje</div>${ls.map((l) => `<div class="pa-dl${l.imprecisa ? " imp" : ""}"><div class="pa-l"><span class="pa-m">${esc(l.mov)}</span>${l.imprecisa ? `<span class="pa-im">${ICON.alert}Referência de carga imprecisa</span>` : l.cargas ? tagEst(l) : `<span class="pa-v tnum"><b>${esc(l.valor)}</b> ${esc(l.unidade)}</span>${rm1Ref(l)}${tagEst(l)}`}</div>${l.cargas && !l.imprecisa ? volumesHtml(l) : ""}${l.texto && !l.imprecisa ? `<div class="pa-why">${esc(l.texto)}</div>` : ""}<p>${String(l.detalhe || "").split("\n").map(esc).join("<br>")}</p></div>`).join("")}</div>`;
}
const ABREV_M = { "Back Squat": "BS", Deadlift: "DL", "Shoulder Press": "SP", "Front Squat": "FS", "Split Jerk": "SJ" };
// Nome da lousa: o apelido; no cadastro ele às vezes vem entre parênteses no nome ("Leticia (Lê L.)" → "Lê L.").
const apelidoDe = (a) => a.apelido || String(a.nome || "").match(/\(([^)]+)\)/)?.[1] || a.nome || label(a);
// Nome do check-in sem cadastro, sem a observação da reserva ("Dayonara … ( Reserva Totalpass )").
const nomeCheckin = (n) => String(n || "").replace(/\s*\(\s*reserva[^)]*\)\s*/i, "").trim();

// Cartão do aluno: nome (apelido) e nível no topo. Embaixo, duas colunas: a carga da sessão
// (com o exercício) e as tags do dia.
function card(x) {
  const e = x.e, c = x.fi.carga;
  if (!e.resultado && !e.analise_forca) {
    const pa = preAulaHtml(e, S.ui.dia), fl0 = x.fl.filter((f) => !f.naLinha).slice(0, 3).map((f) => `<span class="flag ${f.lv}">${ICON[f.ic]}${esc(f.t)}</span>`).join("");
    const nome = x.a ? apelidoDe(x.a) : nomeCheckin(x.nome);
    return `<button class="card pa ${x.sv ? "s-" + x.sv : ""}" data-id="${esc(x.id)}" aria-current="${S.ui.sel === x.id}">
      <div class="c-top"><span class="c-name">${esc(nome)}</span>${e.extra ? `<span class="extra-tag">fora do horário</span>` : ""}${e.semCadastro ? `<span class="semcad">sem cadastro</span>` : ""}</div>${pa}${fl0 ? `<div class="flags hd-fl">${fl0}</div>` : ""}
    </button>`;
  }
  let load = "";
  if (e.analise_forca) load = forcaHtml(e.analise_forca);
  else if (e.resultado) load = resultadoHtml(e.resultado, S.ui.dia);
  else if (c && c.faixa_lb) {
    const est = c.origem === "estimado";
    load = `<div class="c-mov">${esc(c.movimento || "Carga")}</div><div class="c-lb"><span class="c-big tnum${est ? " est" : ""}">${est ? "≈" : ""}${lbr(c.faixa_lb[0], c.faixa_lb[1])}</span><span class="c-unit">lb</span><span class="c-kg tnum">${kgr(c.faixa_lb[0], c.faixa_lb[1])}</span></div><div class="c-meta tnum">${srcChip(c)}</div>`;
  } else if (c && c.sem_dado) {
    load = `<div class="c-mov">${esc(c.movimento || "Carga")}</div><div class="c-alt">Sem carga registrada</div>`;
  }
  const fl = x.fl.slice(0, 3).map((f) => `<span class="flag ${f.lv}">${ICON[f.ic]}${esc(f.t)}</span>`).join("");
  // Com resultado e sem nível na lousa: "Pen" (pendente) no lugar de Rx/Sc/F/AD.
  const mod = e.modalidade ? `<span class="mod ${esc(e.modalidade)}" title="Nível nesta aula: ${esc(MODN[e.modalidade] || e.modalidade)}">${esc(e.modalidade)}</span>`
    : e.resultado ? `<span class="mod Pen" title="Categoria pendente: a lousa não traz Rx, Scale, Foundation ou Adaptado">Pen</span>` : "";
  const barra = e.resultado ? barraAlunoHtml(e, S.ui.dia) : "";
  return `<button class="card ${x.sv ? "s-" + x.sv : ""}" data-id="${esc(x.id)}" aria-current="${S.ui.sel === x.id}">
    <div class="c-top"><span class="c-name">${esc(x.nome)}</span>${mod}${e.extra ? `<span class="extra-tag">fora do horário</span>` : ""}${e.semCadastro ? `<span class="semcad">sem cadastro</span>` : ""}</div>
    ${e.analise_forca ? `<div class="c-body"><div class="c-load">${load}</div>${fl ? `<div class="flags hd-fl">${fl}</div>` : ""}</div>` : barra && !fl ? `<div class="c-body tb"><div class="c-load">${load}</div>${barra}</div>` : load || fl ? `<div class="c-body${load && fl ? " two" : ""}">${load ? `<div class="c-load">${load}</div>` : ""}${fl ? `<div class="flags">${fl}</div>` : ""}</div>${barra}` : ""}
  </button>`;
}

function acList(dia, tk) {
  const inTurma = new Set(listaDaAula(dia, tk).map((e) => e.aluno).filter(Boolean));
  const q = norm(S.ui.q);
  const names = (a) => [a.nome_exibicao, a.nome_completo, a.nome, a.apelido, ...(a.nomes_busca || [])].filter(Boolean);
  const res = Object.values(IX.alunos).filter((a) => !inTurma.has(a.id) && names(a).some((n) => norm(n).startsWith(q) || norm(n).includes(" " + q))).slice(0, 6);
  if (!res.length) return `<div class="ac"><div class="none">Nenhum aluno com esse nome ou apelido no cadastro.</div></div>`;
  S.ui.acIdx = Math.min(S.ui.acIdx, res.length - 1);
  return `<div class="ac" role="listbox">${res.map((a, i) => {
    const hit = (a.nomes_busca || []).find((n) => norm(n).startsWith(q) && !norm(label(a)).includes(q));
    return `<button role="option" data-add="${esc(a.id)}" aria-selected="${i === S.ui.acIdx}"><span class="n">${esc(label(a))}${hit ? ` <span class="h">também: ${esc(hit)}</span>` : ""}</span><span class="h">${a.turma_habitual ? "costuma " + esc(a.turma_habitual) : ""}</span></button>`;
  }).join("")}</div>`;
}

// ---------- gráficos menores do detalhe ----------
function spark(vals) {
  const W = 96, H = 28, mn = Math.min(...vals) - 3, mx = Math.max(...vals) + 3;
  const X = (i) => 2 + i / (vals.length - 1) * (W - 6), Y = (v) => H - 2 - (v - mn) / (mx - mn) * (H - 4);
  const d = vals.map((v, i) => (i ? "L" : "M") + X(i).toFixed(1) + " " + Y(v).toFixed(1)).join("");
  return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" aria-hidden="true"><path class="spark" d="${d}"/><circle class="spark-end" r="2.8" cx="${X(vals.length - 1)}" cy="${Y(vals[vals.length - 1])}"/></svg>`;
}
function delta(vals, rotulo) {
  const ref = vals[Math.max(0, vals.length - 4)];
  const d = Math.round(vals[vals.length - 1] - ref); const c = d > 1 ? "up" : d < -1 ? "down" : "flat";
  return `<span class="dl ${c}">${d > 0 ? "+" : ""}${d} ${esc(rotulo || "em 3 meses")}</span>`;
}
// Comparação entre dois movimentos (ex.: back squat ÷ deadlift) ao longo do tempo:
// cada ponto é uma data, a faixa cinza é o esperado e o último ponto fica em destaque.
function ratioChart(cp) {
  const pts = cp.pontos || [], [elo, ehi] = cp.esperado || [0, 0];
  const vals = pts.map((p) => p.razao).concat(elo ? [elo, ehi] : []);
  const lo = Math.floor((Math.min(...vals) - .04) * 20) / 20, hi = Math.ceil((Math.max(...vals) + .04) * 20) / 20;
  const W = 320, H = 132, L = 36, R = 14, T = 16, B = 22;
  const X = (i) => pts.length === 1 ? (L + W - R) / 2 : L + i / (pts.length - 1) * (W - L - R);
  const Y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  let g = "";
  for (let v = Math.ceil(lo * 20) / 20; v <= hi + 1e-9; v += .05) g += `<line class="gl" x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}"/><text class="ax" x="${L - 6}" y="${Y(v) + 3}" text-anchor="end">${Math.round(v * 100)}%</text>`;
  if (elo) g += `<rect class="band" x="${L}" y="${Y(ehi)}" width="${W - L - R}" height="${Y(elo) - Y(ehi)}" rx="3"/><text class="ax" x="${W - R - 4}" y="${Y(ehi) + 11}" text-anchor="end">esperado ${Math.round(elo * 100)}–${Math.round(ehi * 100)}%</text>`;
  g += `<path class="ln" d="${pts.map((p, i) => (i ? "L" : "M") + X(i).toFixed(1) + " " + Y(p.razao).toFixed(1)).join("")}"/>`;
  pts.forEach((p, i) => {
    const last = i === pts.length - 1, fora = elo && (p.razao < elo || p.razao > ehi);
    g += `<circle class="p${last ? " last" : ""}${fora ? " fora" : ""}" cx="${X(i)}" cy="${Y(p.razao)}" r="${last ? 5.5 : 4}"><title>${dd(deIso(p.data))}: ${Math.round(p.razao * 100)}%</title></circle>`;
    g += `<text class="pl" x="${X(i)}" y="${Y(p.razao) - 9}" text-anchor="${i === 0 && pts.length > 1 ? "start" : last && pts.length > 1 ? "end" : "middle"}">${Math.round(p.razao * 100)}%</text><text class="ax" x="${X(i)}" y="${H - 6}" text-anchor="${i === 0 && pts.length > 1 ? "start" : last && pts.length > 1 ? "end" : "middle"}">${dd(deIso(p.data))}</text>`;
  });
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(cp.titulo || "Comparação")}: ${pts.map((p) => Math.round(p.razao * 100) + "%").join(", ")}">${g}</svg>`;
}
// Os números da comparação, tirados do texto "Back squat 1RM **205 lb** (27/10) = **68%** do deadlift 1RM 300 lb (13/10)".
function comparacaoHtml(cp) {
  const m = String(cp.texto || "").match(/^(.+?) 1RM \*\*(\d+(?:[.,]\d+)?) lb\*\* \((\d\d\/\d\d)\) = \*\*(\d+)%\*\* do (.+?) 1RM (\d+(?:[.,]\d+)?) lb \((\d\d\/\d\d)\)/);
  const [elo, ehi] = cp.esperado || [0, 0];
  let h = "";
  if (m) {
    const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
    const pct = Number(m[4]), lo = Math.round(elo * 100), hi = Math.round(ehi * 100);
    const fora = elo ? (pct < lo ? `${lo - pct} pontos abaixo do esperado` : pct > hi ? `${pct - hi} pontos acima do esperado` : "dentro do esperado") : "";
    const rm = (n, v, d) => `<div class="cmp-rm"><small>${esc(cap(n))} · 1RM</small><b class="tnum">${esc(v)} <span>lb</span></b><span class="tnum">${kg(Number(String(v).replace(",", ".")))} kg · ${esc(d)}</span></div>`;
    h += `<div class="cmp"><div class="cmp-rms">${rm(m[1], m[2], m[3])}<div class="cmp-x">÷</div>${rm(m[5], m[6], m[7])}</div>
      <div class="cmp-res"><div><small>Última · ${esc(m[3])}</small><b class="tnum">${pct}%</b></div><div><small>Esperado</small><b class="tnum">${lo}–${hi}%</b></div>${fora ? `<div class="cmp-fora">${esc(fora)}</div>` : ""}</div></div>`;
  } else if (cp.texto) h += `<div class="a-s">${rico(cp.texto)}</div>`;
  if ((cp.pontos || []).length) h += `<div class="ratio-c">${ratioChart(cp)}</div>`;
  return h;
}

function alertaHtml(o) {
  const T = tipoAlerta(o);
  const ag = o.registrado_em ? ageDays(o.registrado_em) : null;
  const cp = o.comparacao;
  let h = `<div class="alert ${T.lv}${cp ? " ratio" : ""}">${big(ICON[T.ic])}<div style="flex:1;min-width:0"><div class="a-t">${esc(T.tit)}</div>${T.txt ? `<div class="a-s">${rico(T.txt)}</div>` : ""}`;
  // Comparação: só os números e o gráfico. Sem leitura, sem "pode estar relacionada" e sem passos:
  // o app não conclui nem recomenda, o profissional define o que fazer.
  if (cp) h += comparacaoHtml(cp);
  if (o.registrado_em) h += `<div class="a-d">Registrado em ${dd(deIso(o.registrado_em))} (há ${ag} ${ag === 1 ? "dia" : "dias"})</div>`;
  return h + `</div></div>`;
}

// WOD contado em rounds (AMRAP com score rounds+reps): "8" → "8 rounds", "8+7" → "8 rounds + 7 reps", para o número
// não ficar solto (JP, 08/12). Outros scores: o valor como está.
function roundsTxt(r, w) {
  const t = String(r.texto ?? r.valor ?? ""), m = t.match(/^\s*(\d+)\s*(?:\+\s*(\d+))?\s*$/);
  if (!m || norm(w?.unidade) !== "rounds+reps") return `<b>${esc(t)}</b>`;
  return `<b>${m[1]}</b><em class="un">${+m[1] === 1 ? "round" : "rounds"}</em>${m[2] ? `<b>+ ${m[2]}</b><em class="un">reps</em>` : ""}`;
}
// Média de aulas por semana nas 4 semanas antes do dia (lousa). Menos de 4 semanas de dados: divide pelas semanas que há.
function freqSemanal(id, dia) {
  const ini = deIso(dia); ini.setDate(ini.getDate() - 28);
  const todas = (S.dados.aulas || []).map((a) => a.data).filter((d) => d < dia).sort();
  if (!todas.length) return "—";
  const desde = Math.max(ini, deIso(todas[0])), sem = Math.max(1, Math.round((deIso(dia) - desde) / (7 * 864e5)));
  const n = new Set((S.dados.aulas || []).filter((a) => a.data < dia && deIso(a.data) >= desde && (a.alunos || []).some((y) => y.aluno === id)).map((a) => a.data)).size;
  const m = Math.round(n / sem * 10) / 10;
  return `${fmt(m)} ${m === 1 ? "aula" : "aulas"}/semana`;
}
function detail(x, isSheet) {
  const close = isSheet ? `<button class="d-close" data-act="close" aria-label="Fechar">${ICON.x}</button>` : "";
  if (!x.a) {
    return `<div class="detail"><div class="d-head"><div><div class="d-name">${esc(x.nome)}</div><div class="d-nick">Nome lido no check-in, sem cadastro correspondente.</div></div>${close}</div>
      <div class="nada">Inclua o nome na aba alunos da planilha DB para ligar este check-in a um aluno.</div></div>`;
  }
  const a = x.a, e = x.e, fi = x.fi, r = a.resumo || {};
  const v = (val, f) => val == null || val === "" ? "—" : f ? f(val) : esc(val);
  const turmas = [a.turma_habitual, ...(a.turmas_alternativas || [])].filter(Boolean);
  let h = `<div class="detail"><div class="d-head"><div><div class="d-name">${esc(a.nome)}</div>${a.apelido ? `<div class="d-nick">Apelido: <b>${esc(a.apelido)}</b></div>` : ""}</div>${close}</div>
    <dl class="dinfo">
      <div><dt>Turma habitual</dt><dd>${turmas.length ? esc(turmas.join(" e ")) : "—"}</dd></div>
      ${(a.dias_habituais || []).length ? `<div><dt>Dias habituais</dt><dd>${esc(a.dias_habituais.join(", "))}</dd></div>` : ""}
      <div><dt>Nesta aula</dt><dd>${e.resultado || e.modalidade ? (e.modalidade ? esc(MODN[e.modalidade] || e.modalidade) : "Pen") : e.extra ? `<span class="nck">Sem check-in no Tecnofit</span>` : `<span class="ck">Confirmado</span>`}</dd></div>
      <div><dt>Frequência média semanal</dt><dd class="tnum">${freqSemanal(a.id, S.ui.dia)}</dd></div>
      <div><dt>Últimos 30 dias</dt><dd class="tnum">${v(r.aulas_30d, (n) => `${n} ${n === 1 ? "aula" : "aulas"}`)}</dd></div>
      <div><dt>Última aula</dt><dd class="tnum">${v(r.ultima_aula, (s) => { const g = ageDays(s); return `${dd(deIso(s))} (${g === 0 ? "hoje" : `há ${g} ${g === 1 ? "dia" : "dias"}`})`; })}</dd></div>
      <div><dt>Aluno desde</dt><dd class="tnum">${v(r.aluno_desde, (s) => deIso(s).toLocaleDateString("pt-BR", { month: "short", year: "numeric" }).replace(".", ""))}</dd></div>
    </dl>`;
  // Alertas do dia, na ordem de gravidade
  const alertas = (fi.alertas || []).slice().sort((p, q) => SEVRANK[NIVEL[p.nivel] || "info"] - SEVRANK[NIVEL[q.nivel] || "info"]);
  for (const o of alertas) h += alertaHtml(o);
  h += preAulaDetalhe(x);
  if (x.e.extra) h += `<div class="alert info">${big(ICON.swap)}<div><div class="a-t">Costuma vir às ${esc(a.turma_habitual || "?")}</div></div></div>`;

  // Carga sugerida para o treino do dia
  const c = fi.carga;
  if (c && c.faixa_lb) {
    const est = c.origem === "estimado";
    h += `<div class="hero${est ? " est" : ""}"><div class="k">${esc([c.movimento, c.prescricao].filter(Boolean).join(" · "))}</div><div class="c-meta tnum">${srcChip(c)}</div><div class="v tnum">${est ? "≈" : ""}${lbr(c.faixa_lb[0], c.faixa_lb[1])}<small>lb</small></div><div class="kg tnum">${kgr(c.faixa_lb[0], c.faixa_lb[1])}</div>${c.explicacao ? `<div class="why">${rico(c.explicacao)}</div>` : ""}</div>`;
  } else if (c && c.sem_dado) {
    h += `<div class="hero"><div class="k">${esc([c.movimento, c.prescricao].filter(Boolean).join(" · "))}</div><div class="v" style="font-size:26px">Sem carga registrada</div>${c.explicacao ? `<div class="why">${rico(c.explicacao)}</div>` : ""}</div>`;
  }

  // Gráfico de 1RM
  const hc = (a.historico_carga || []).map((p) => ({ date: deIso(p.data), est: p.rm1_lb, fs: !!p.estimado, desc: p.descricao })).filter((p) => p.est > 0).sort((p, q) => p.date - q.date);
  if (hc.length >= 2) {
    const mov = a.historico_carga_movimento || (c && c.movimento) || "1RM";
    const lg = a.historico_carga_legenda || {};
    h += `<div class="chart"><div class="blk-h">${esc(mov)} · 1RM (lb)</div>${lineChart(hc)}<div class="legend">${hc.some((p) => !p.fs) ? `<span><i></i>${esc(lg.registrado || "registrado")}</span>` : ""}${hc.some((p) => p.fs) ? `<span><i class="o"></i>${esc(lg.estimado || "estimado de exercício parecido")}</span>` : ""}</div></div>`;
  }

  // Força por grupo muscular (só em dia com levantamento)
  const diaTemW = wodsDoDia(S.ui.dia).some((w) => (w.estrutura || []).includes("W"));
  const idx = (a.indices_forca || []).filter((m) => (m.serie || []).length >= 2);
  if (idx.length && diaTemW) {
    h += `<div><div class="blk-h">Força por subcategoria de W · índice do modelo</div><div class="metrics">${idx.map((m) => { const s = forcaSub(m); return `<div class="metric"><div><div class="mn">${esc(s ? s.pt : m.nome)}${s ? `<small class="en" lang="en">${esc(s.en)}</small>` : ""}</div><div class="ms">${esc(s ? s.ex : m.exemplos || "")}</div></div>${spark(m.serie)}<div><span class="mv tnum">${Math.round(m.serie[m.serie.length - 1])}</span>${delta(m.serie, m.variacao_rotulo)}</div></div>`; }).join("")}</div></div>`;
  }

  // Bases treinadas: vão para o fim, num bloco que abre e fecha (abaixo de "Últimos treinos executados")
  const blocos = (a.blocos || []).map((b) => ({ ...b, date: deIso(b.data), w: IX.wods[b.wod] })).sort((p, q) => p.date - q.date);
  const b30 = blocos.filter((b) => { const g = ageDays(b.data); return g >= 0 && g <= 30; });

  // Último treino parecido
  const p = fi.parecido;
  if (p) {
    const w = IX.wods[p.wod];
    const st = p.estrutura || w?.estrutura || [];
    h += `<div class="sim"><div class="blk-h">Último treino parecido${st.length ? " · " + structTxt(st) : ""}</div><div class="r tnum">${esc(p.titulo || (w ? w.titulo : ""))}${p.resumo ? ` · ${esc(p.resumo)}` : ""}</div><div class="m">${dd(deIso(p.data))}${w?.formato ? ` · ${esc(w.formato)}` : ""}${p.modalidade ? ` · feito como <b>${esc(MODN[p.modalidade] || p.modalidade)}</b>` : ""}${p.detalhe ? ` · ${esc(p.detalhe)}` : ""}</div></div>`;
  }

  // Últimos resultados na lousa
  const res = (S.dados.aulas || []).flatMap((au) => (au.alunos || []).filter((y) => y.aluno === a.id && y.resultado).map((y) => ({ au, y }))).sort((p, q) => q.au.data.localeCompare(p.au.data)).slice(0, 6);
  if (res.length) {
    const ABR = { Deadlift: "DL", "Back Squat": "BS", "Shoulder Press": "SP", "Front Squat": "FS", "Split Jerk": "SJ" };
    h += `<div><div class="blk-h">Últimos treinos executados</div><div class="ex-l">${res.map(({ au, y }) => {
      const w = (au.wods || diaDe(au.data)?.wods || []).map((i) => IX.wods[i]).filter(Boolean)[0] || wodsDoDia(au.data)[0];
      const est = w?.estrutura || [], forca = est.length === 1 && est[0] === "W" && norm(w?.unidade) === "lb";
      const cat = y.modalidade || (forca ? "Rx" : "Pen");
      const ps = y.analise_forca?.partes || [], mesmo = ps.length > 1 && ps.every((p) => p.movimento === ps[0].movimento);
      // Força: um movimento → o nome no título e o RM antes de cada carga (03/11: 5RM 165 · 4RM 205 · 3RM 243 lb);
      // vários movimentos → a sigla de cada um (DL 375 · BS 325 · SP 195 lb).
      const val = ps.length ? ps.map((p) => `<span class="ex-p"><small>${esc(mesmo ? (p.reps ? p.reps + "RM" : "") : ABR[p.movimento] || p.movimento)}:</small> <b>${esc(String(p.carga_lb ?? p.texto ?? "—"))}</b></span>`).join(`<span class="ex-sep">|</span>`) + `<em>lb</em>`
        : roundsTxt(y.resultado, w);
      const pr = ps.filter((p) => p.pr).map((p) => ABR[p.movimento] || tituloMov(p.movimento));
      const meta = barraAlunoHtml(y, au.data);
      return `<div class="ex-r"><div class="dt tnum">${dd(deIso(au.data))}</div><div class="ex-c"><div class="ex-t"><span class="tt">${esc(w ? [w.formato, mesmo ? tituloMov(ps[0].movimento) : tituloWod(w.titulo) !== "WOD" ? tituloWod(w.titulo) : ""].filter(Boolean).join(" · ") || "WOD" : "WOD")}</span><span class="mod ${esc(cat)}">${esc(cat)}</span></div>
        <div class="ex-m">${est.length ? `<span class="tr-seq">${est.map((c) => `<i class="${c}">${c}</i>`).join("")}</span>` : ""}<span class="ex-v tnum">${val}</span>${pr.length ? `<span class="hd-pr ex-pr">${ICON.star}Novo PR${mesmo ? "" : " · " + esc(pr.join(", "))}</span>` : ""}</div>${meta ? `<div class="ex-meta">${meta}</div>` : ""}</div></div>`;
    }).join("")}</div></div>`;
  }
  if (b30.length) {
    const bal = balance(b30.map((b) => ({ date: b.date, st: b.estrutura || b.w?.estrutura || [] })));
    h += `<details class="tg"><summary><span class="blk-h">Modalidades · últimos 30 dias</span></summary>${mgwTiles(bal, true)}</details>`;
  }

  // Observações que não viraram alerta hoje (resolvidas ou de outra região)
  const mostradas = new Set((fi.alertas || []).map((o) => norm(o.texto)));
  const ocultas = (a.observacoes || []).filter((o) => !mostradas.has(norm(o.texto)));
  if (ocultas.length) {
    const regs = [...new Set(ocultas.map((o) => o.titulo || regiaoTxt(o.regiao)).filter(Boolean))];
    h += `<div class="hidden-obs">${ocultas.length} ${ocultas.length > 1 ? "observações ocultas" : "observação oculta"} por não envolver o treino de hoje${regs.length ? ` (${esc(regs.join(", "))})` : ""}. <button data-act="hid">${S.ui.showHidden ? "esconder" : "mostrar"}</button>
      ${S.ui.showHidden ? `<ul>${ocultas.map((o) => { const t = o.titulo || regiaoTxt(o.regiao); return `<li>${esc(t ? t + ": " : "")}${esc(o.texto)}${o.registrado_em ? ` (${dd(deIso(o.registrado_em))}${o.resolvida ? ", resolvida" : ""})` : ""}</li>`; }).join("")}</ul>` : ""}</div>`;
  }
  return h + `</div>`;
}

// Semana de calendário: segunda a domingo. A unidade treina 6 dias e folga no domingo.
const segunda = (d) => { const x = deIso(isoDia(d)); x.setDate(x.getDate() - (x.getDay() + 6) % 7); return x; };
const maisDias = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const tijolos = (st, cls) => `<span class="tj${cls ? " " + cls : ""}">${st.map((b) => `<i class="b-${b}">${b}</i>`).join("")}</span>`;
const DIAS_SEM = ["seg", "ter", "qua", "qui", "sex", "sáb", "dom"];

function semanasView(ws, ini, fim, mes) {
  const hoje = isoDia(agora());
  const porDia = {};
  for (const w of ws) (porDia[w.data] ||= []).push(w);
  const cab = `<div class="sg-r sg-cab"><span></span>${DIAS_SEM.map((d) => `<span>${d}</span>`).join("")}</div>`;
  let linhas = "";
  for (let s = new Date(ini); s < fim; s = maisDias(s, 7)) {
    let cel = "";
    for (let i = 0; i < 7; i++) {
      const d = maisDias(s, i), iso = isoDia(d), lista = porDia[iso] || [];
      if (mes && iso.slice(0, 7) !== mes) { cel += `<span class="sg-c fora"><small>${pad(d.getDate())}</small></span>`; continue; }
      const tit = lista.map((w) => `${tituloWod(w.titulo)}${w.formato ? " " + w.formato : ""}: ${w.st.join(" | ") || "sem modalidade"}`).join("; ");
      cel += `<span class="sg-c${iso > hoje ? " fut" : ""}${lista.length ? "" : " vazio"}"${lista.length ? ` data-ir="${iso}" role="button" tabindex="0"` : ""} title="${esc(diaTxt(iso) + (tit ? " · " + tit : " · sem WOD nos dados"))}"><small>${pad(d.getDate())}</small>${lista.length ? lista.map((w) => tijolos(w.st)).join("") : `<em>${i === 6 ? "off" : iso > hoje ? "" : "—"}</em>`}</span>`;
    }
    linhas += `<div class="sg-r"><span class="sg-w tnum">${dd(s)}</span>${cel}</div>`;
  }
  const el = [1, 2, 3].map((n) => ws.filter((w) => w.st.length === n).length);
  return `<div class="panel"><div class="blk-h">Programação mensal · modalidades de cada WOD</div>
    <div class="sg">${cab}${linhas}</div>
    <div class="sg-leg"><span>${tijolos(["M"], "mini")} single <b class="tnum">${el[0]}</b></span><span>${tijolos(["M", "G"], "mini")} couplet <b class="tnum">${el[1]}</b></span><span>${tijolos(["M", "G", "W"], "mini")} triplet <b class="tnum">${el[2]}</b></span></div></div>`;
}

function subcatView(ws) {
  const b = S.ui.pat || "M";
  const tog = `<div class="seg" role="group" aria-label="Modalidade">${ORDER.map((x) => `<button data-pat="${x}" aria-pressed="${x === b}"><b>${x}</b><span>${x === "W" ? "Levantamento" : BASES[x]}</span></button>`).join("")}</div>`;
  const conta = (f) => { const hit = ws.filter((w) => (w.movimentos || []).some((m) => m.base === b && f(m))); return { c: hit.length, last: hit.length ? hit[hit.length - 1].date : null }; };
  const rows = TAXONOMIA[b].map((s) => ({ s, ...conta((m) => subcatDe(m) === s.en) }));
  const sem = conta((m) => !subcatDe(m));
  const semNomes = [...new Set(ws.flatMap((w) => (w.movimentos || []).filter((m) => m.base === b && !subcatDe(m)).map((m) => m.nome)))];
  const max = Math.max(...rows.map((r) => r.c), sem.c, 1);
  const linha = (lab, en, r, tags, extra) => `<div class="bar${r.c <= 1 ? " low" : ""}"><span class="lab">${esc(lab)}${en ? `<small class="en" lang="en">${esc(en)}</small>` : ""}</span><span class="n tnum">${r.c}</span><span class="trk"><span class="fil" style="width:${r.c / max * 100}%"></span></span><span class="ls">${r.last ? `último em ${dd(r.last)}` : "nenhum no mês"}${extra || ""}</span>${tags}</div>`;
  const capTags = (cap) => `<span class="caps">${cap.map((c) => `<span class="cap ${CAP_GRUPOS.find((g) => g.caps.includes(c))?.k || ""}" title="${esc(CAP_EN[c] || "")}">${esc(c)}</span>`).join("")}</span>`;
  const corpo = rows.map((r) => linha(r.s.pt, r.s.en, r, capTags(r.s.cap))).join("") + (sem.c ? linha("Sem subcategoria", "", sem, "", ` · ${esc(semNomes.join(", "))}`) : "");
  return `<details class="panel tg" data-tg="pat"${S.ui.fechado.pat ? "" : " open"}><summary class="blk-h">Modalidades · Blocos<span class="chev" aria-hidden="true">${ICON.right}</span></summary>${tog}
    <div class="pat-h"><b>${b}</b><span>${BASES[b]}</span><small class="en" lang="en">${BASES_EN[b]}</small></div><div class="pat">${corpo}</div>
    <div class="bar-note">Laranja: subcategoria com 1 bloco ou nenhum no mês. Um bloco conta em todas as subcategorias que tem. As tags são as capacidades físicas gerais que a subcategoria trabalha (L1 p. 20–21; tabela base W, M, G).</div></details>`;
}

// ---------- estímulo pretendido e capacidades (L1) ----------
// Os 3 grupos das 10 capacidades (L1 p. 20–21): orgânicas, neurológicas e mistas.
const CAP_GRUPOS = [
  { k: "org", nome: "Orgânicas", caps: ["resistência cardiorrespiratória", "resistência muscular", "força", "flexibilidade"] },
  { k: "neu", nome: "Neurológicas", caps: ["coordenação", "agilidade", "equilíbrio", "precisão"] },
  { k: "mix", nome: "Mistas", caps: ["potência", "velocidade"] },
];
const CAP_ORDEM = CAP_GRUPOS.flatMap((g) => g.caps);
// Capacidades de um WOD: as das subcategorias dos seus movimentos, pela tabela base.
function capsDoWod(w) {
  const s = new Set();
  for (const m of w.movimentos || []) {
    const en = subcatDe(m); const sc = en && TAXONOMIA[m.base].find((x) => x.en === en);
    if (sc) sc.cap.forEach((c) => s.add(c));
  }
  return CAP_ORDEM.filter((c) => s.has(c));
}
// Via metabólica dominante pela duração, nos termos do L1. Esforço contínuo: Tabela 1 (p. 20), curto
// ≈10 s fosfagênica, médio ≈120 s glicolítica, longo >120 s oxidativa. Intervalos: Tabela 3 (p. 26), pela
// duração do trabalho: 10–30 s fosfagênica, 30–120 s glicolítica, 120–300 s oxidativa.
// Sem duração clara na lousa, não classifica.
const TEMPO = String.raw`(\d+:\d{2}|\d+\s*(?:min|seg|s\b|'|"))`;
function emSeg(t) {
  t = String(t).trim(); let m;
  if ((m = t.match(/^(\d+):(\d{2})$/))) return +m[1] * 60 + +m[2];
  if ((m = t.match(/^(\d+)\s*(?:min|')/))) return +m[1] * 60;
  if ((m = t.match(/^(\d+)\s*(?:seg|s|")/))) return +m[1];
  return null;
}
const fmtSeg = (s) => s % 60 === 0 ? `${s / 60} min` : s > 60 ? `${Math.floor(s / 60)}:${pad(s % 60)}` : `${s} s`;
function viaDoWod(w) {
  const t = norm([w.titulo, w.formato, w.descricao].join(" ")).replace(/\s+/g, " ");
  let m;
  const porTrabalho = (trab) => trab <= 30 ? "fosfagenica" : trab <= 120 ? "glicolitica" : "oxidativa";
  const prop = (a, b) => { const r = b / a; return Math.abs(r - Math.round(r)) < .15 && Math.round(r) >= 1 ? `1:${Math.round(r)}` : ""; };
  const intervalo = (trab, desc) => ({ via: porTrabalho(trab), base: `Intervalos de ${fmtSeg(trab)} de trabalho e ${fmtSeg(desc)} de descanso${prop(trab, desc) ? ` (${prop(trab, desc)})` : ""}`, ref: "L1, Tabela 3", int: true });
  if (/tabata/.test(t)) return intervalo(20, 10);
  if ((m = t.match(new RegExp(TEMPO + String.raw`\s*on\b[^0-9]*` + TEMPO + String.raw`\s*off\b`)))) { const a = emSeg(m[1]), b = emSeg(m[2]); if (a && b) return intervalo(a, b); }
  if ((m = t.match(new RegExp(String.raw`(?:amrap|trabalho|work)\s*(?:de\s*)?` + TEMPO + String.raw`.{0,200}?(?:rest|descanso|off)\s*(?:de\s*)?` + TEMPO)))) { const a = emSeg(m[1]), b = emSeg(m[2]); if (a && b) return intervalo(a, b); }
  if (/\bemom\b|\be\d+mom\b/.test(t)) return null;
  if ((m = t.match(/\bamrap\s*(\d+)/))) return { via: +m[1] * 60 > 120 ? "oxidativa" : "glicolitica", base: `AMRAP de ${m[1]} min`, ref: "L1, Tabela 1" };
  if ((m = t.match(new RegExp(String.raw`time\s*cap\s*:?\s*` + TEMPO)))) { const s = emSeg(m[1]); if (s) return { via: s > 120 ? "oxidativa" : s > 10 ? "glicolitica" : "fosfagenica", base: `Time cap de ${fmtSeg(s)}`, ref: "L1, Tabela 1" }; }
  if (norm(w.formato) === "forca" || /\b\d+(?:-\d+){2,}\b/.test(t)) return { via: "fosfagenica", base: "Séries curtas e pesadas", ref: "L1, Tabela 1" };
  return null;
}
const VIA_NOME = { fosfagenica: "Fosfagênica", glicolitica: "Glicolítica", oxidativa: "Oxidativa" };
const VIA_DOM = { fosfagenica: "domínio curto, ≈10 s", glicolitica: "domínio médio, ≈120 s", oxidativa: "domínio longo, mais de 120 s" };
const VIA_INT = { fosfagenica: "trabalho de 10 a 30 s", glicolitica: "trabalho de 30 a 120 s", oxidativa: "trabalho de 120 a 300 s" };

// Capacidades do período: quantos blocos trabalharam cada capacidade, nos 3 grupos do L1.
function capView(ws) {
  const cont = Object.fromEntries(CAP_ORDEM.map((c) => [c, 0]));
  for (const w of ws) capsDoWod(w).forEach((c) => cont[c]++);
  const max = Math.max(...Object.values(cont), 1);
  const grupos = CAP_GRUPOS.map((g) => `<div class="cg ${g.k}"><div class="cg-h"><b>${g.nome}</b></div>${g.caps.map((c) => `<div class="cg-b"><span class="lab" title="${esc(CAP_EN[c] || "")}">${esc(c)}</span><span class="trk"><span class="fil" style="width:${cont[c] / max * 100}%"></span></span><span class="n tnum">${cont[c]}</span></div>`).join("")}</div>`).join("");
  return `<details class="panel tg" data-tg="cap"${S.ui.fechado.cap ? "" : " open"}><summary class="blk-h">Capacidades<span class="chev" aria-hidden="true">${ICON.right}</span></summary><div class="cgs">${grupos}</div>
    <div class="bar-note">Quantos blocos do mês trabalharam cada capacidade, pelas subcategorias da tabela base. Um bloco conta em todas as capacidades das suas subcategorias. Grupos do L1 (p. 20–21).</div></details>`;
}

// ---------- visão Treino (treino do dia para o coach) ----------
// A descrição vem da programação do cliente: etiquetas de duração e sequência W/M/G no topo, o WOD,
// e seções ESTIMULO, ENSINO, SKILL WORK, SCALING e SCORE. Treinos sem essas seções mostram o texto todo
// como WOD. Nada é inventado: o que não tem seção não aparece.
const TR_SEC = [[/^estimulo\b/, "meta"], [/^ensino\b/, "ensino"], [/^skill work\b/, "skill"], [/^post[- ]workout challenge\b/, "skill"], [/^scaling\b/, "scaling"], [/^score\b/, "score"]];
const TR_DUR = /^(curto|medio|longo|heavy day|fechado)\b/;
// Grafia certa das etiquetas, venha a programação como vier (MEDIO, MËDIO, Médio…).
const DUR_NOME = { curto: "CURTO", medio: "MÉDIO", longo: "LONGO", "heavy day": "HEAVY DAY", fechado: "FECHADO" };
function lerTreino(w) {
  const ls = String(w.descricao || "").replace(/\r/g, "").split("\n");
  const r = { dur: [], seq: "", wod: [], notas: [], meta: [], ensino: [], skill: [], scaling: [], score: [] };
  let sec = "wod", topo = true, ultimoScore = false;
  for (const bruto of ls) {
    const l = bruto.trim(); const n = norm(l);
    if (!l) { if (sec === "scaling") r.scaling.push(""); ultimoScore = false; continue; }
    if (topo && TR_DUR.test(n)) { r.dur.push(DUR_NOME[n.match(TR_DUR)[1]] || l.replace(/\s*\?+$/, "")); continue; }
    if (topo && /^[wmg]{1,4}$/.test(n)) { if (!r.seq) r.seq = l.toUpperCase(); continue; }
    topo = false;
    const h = TR_SEC.find(([re]) => re.test(n));
    if (h) {
      const resto = l.replace(/^[^:\-–]*[:\-–]?\s*/, "").trim();
      if (h[1] === "score") { r.score.push(resto || l); ultimoScore = true; continue; }
      sec = h[1];
      if (resto && !/^pos[- ]?wod$/.test(norm(resto)) && !/^post/.test(n) && sec !== "scaling") r[sec].push(resto);
      continue;
    }
    if (ultimoScore && /^[a-zà-ú(]/.test(l) && !l.includes(":")) { r.score[r.score.length - 1] += " " + l; continue; }
    ultimoScore = false;
    const tira = l.replace(/^[-–]\s*/, "");
    if (/^[-–]?\s*score\b\s*:?/i.test(l)) { r.score.push(tira.replace(/^score\s*(is\s*)?:?\s*/i, "")); ultimoScore = true; continue; }
    if (sec === "wod" && /^[-–]/.test(l)) {
      if (/^[-–]?\s*(on the|a cada|rest|descanso|i go)\b/.test(n)) r.wod.push(tira);
      else if (/ensino|progress|camada|build-up/.test(n)) r.ensino.push(tira);
      else if (/unbroken|em ate|meta|quebra|por round|sobrar/.test(n)) r.meta.push(tira);
      else r.notas.push(tira);
      continue;
    }
    r[sec].push(sec === "scaling" ? l : tira);
  }
  r.scaling = gruposScaling(r.scaling);
  return r;
}
// Scaling: códigos 1-4 e letras (A, B, X, Y) com a opção; uma linha sem código é o nome do movimento.
function gruposScaling(ls) {
  const gs = []; let g = null;
  const novo = (nome) => { g = { nome, ops: [] }; gs.push(g); };
  for (const l of ls) {
    if (!l) { if (g && g.ops.length) g = null; continue; }
    const m = l.match(/^[-–]?\s*([1-4]|[ABXY])\s*[-:–]\s*(.*)$/);
    if (m) { if (!g) novo(""); g.ops.push({ cod: m[1], txt: m[2].replace(/[,\s]+$/, "") }); }
    else novo(l.replace(/:\s*$/, ""));
  }
  return gs.filter((x) => x.ops.length || x.nome);
}
const UN_LOUSA = { tempo: "Tempo", lb: "Carga (lb)", cal: "Calorias", reps: "Repetições", "rounds+reps": "Rounds + reps", m: "Metros" };
function caracteristicasHtml(w) {
  const v = viaDoWod(w), caps = capsDoWod(w);
  const chave = w.via ? norm(w.via) : v?.via;
  let via;
  if (chave && VIA_NOME[chave]) {
    const why = v && v.via === chave ? `${esc(v.base)} · ${(v.int ? VIA_INT : VIA_DOM)[chave]} (${v.ref})` : "classificação da programação (aba wods)";
    via = `<div class="es-l"><span class="es-k">Via dominante</span><b class="via ${chave}">${VIA_NOME[chave]}</b><span class="es-why">${why}</span></div>`;
  } else via = `<div class="es-l"><span class="es-k">Via dominante</span><span class="es-why">Sem classificação: a programação não deixa clara a duração do trabalho.</span></div>`;
  const cp = caps.length ? `<div class="es-l"><span class="es-k">Capacidades</span><span class="caps">${caps.map((c) => `<span class="cap ${CAP_GRUPOS.find((g) => g.caps.includes(c)).k}" title="${esc(CAP_EN[c] || "")}">${esc(c)}</span>`).join("")}</span></div>` : "";
  return `<div class="estim tr-car">${via}${cp}</div>`;
}
// Linha do WOD que é um exercício: a modalidade sai da tabela base (ou de abreviações comuns da lousa).
const MV_ALIAS = [[/wall ?walks?/, "G"], [/\b(du|d u)\b|double under|single under/, "M"], [/calor|\berg\b|ergometro/, "M"], [/\bohs\b/, "W"], [/\bkbs?\b|kettlebell/, "W"], [/\bbmu\b|\bttb\b|abmat/, "G"]];
function baseLinha(l) {
  const n = palavras(l);
  for (const [re, b] of MV_ALIAS) if (re.test(n)) return b;
  for (const b of ["W", "G", "M"]) if (subcatDe({ base: b, nome: l })) return b;
  return null;
}
const MV_GEN = new Set(["reps", "max", "partner", "atleta", "rounds", "round", "for", "time", "the", "over", "with", "each", "cada"]);
const sing = (x) => x.replace(/s$/, "");
function chavesMov(l) {
  const ws = norm(l).replace(/\(.*?\)/g, " ").split(/[^a-z-]+/).filter((x) => x.length >= 3 && !MV_GEN.has(x) && !/^\d/.test(x)).map(sing);
  const ini = String(l).replace(/\(.*?\)/g, " ").replace(/^[^A-Za-z]+/, "").split(/[^A-Za-z]+/).filter((x) => x && !/^(lb|kg|m)$/i.test(x)).map((x) => x[0].toUpperCase()).join("");
  return { ws, ini };
}
const MV_GA = { dl: /deadlift/, ps: /power snatch/, rc: /rope climb/, ww: /wall ?walk/, erg: /calor|erg/, calories: /calor/, carry: /carry/, burpees: /burpee/, shspu: /hspu/, hspu: /hspu/, ttb: /toes to bar/, du: /double under|\bdu\b/, kbs: /kbs|kettlebell/, rkbs: /kbs|kettlebell/, pc: /power clean/, fs: /front squat/, pu: /pull-?up/, dbwl: /walking lunge/ };
// Um nome curto (TTB, Run, Front Squat:) ou o começo de uma frase de estímulo casa com a linha do exercício?
function casaMov(chave, linha) {
  const k = norm(chave).replace(/[:.]+$/, "").trim(), ln = norm(linha);
  if (!k) return false;
  if (MV_GA[k] && MV_GA[k].test(ln)) return true;
  if (ln.includes(k)) return true;
  const { ws, ini } = chavesMov(linha);
  if (ini.length >= 2 && chave.trim().replace(/[:.]+$/, "").toUpperCase() === ini) return true;
  return ws.some((x) => x.length >= 3 && k.split(/[^a-z-]+/).map(sing).includes(x));
}
// Quais exercícios uma opção de scaling cita (pelas palavras ou pelas iniciais, ex.: "5 PU, 20 DU").
function movsCitados(txt, movs) {
  const n = norm(txt), up = String(txt);
  return movs.filter((m) => { const { ws, ini } = chavesMov(m.l); return ws.some((x) => n.includes(x)) || (ini.length >= 2 && new RegExp(`\\b${ini}\\b`).test(up)); });
}
function montarMovs(t) {
  const linhas = t.wod.map((l) => ({ l, b: baseLinha(l), est: [], ops: [] }));
  const movs = linhas.filter((x) => x.b);
  const gerais = [], metaGeral = [];
  const soltos = [];
  for (const g of t.scaling) {
    if (g.nome) { const m = movs.find((x) => casaMov(g.nome, x.l)); if (m) { m.ops.push(...g.ops); continue; } gerais.push(g); continue; }
    const cit = new Set(g.ops.flatMap((o) => movsCitados(o.txt, movs)));
    if (cit.size === 1) [...cit][0].ops.push(...g.ops);
    else if (cit.size === 0) soltos.push(g);
    else gerais.push(g);
  }
  const livres = movs.filter((m) => !m.ops.length);
  if (soltos.length === 1 && livres.length === 1) livres[0].ops.push(...soltos[0].ops); else gerais.push(...soltos);
  for (const l of t.meta) {
    const pre = l.split(/:|\s[-–]\s|\s(?=unbroken|em at[eé]|leve\b)/i)[0];
    const m = pre && pre.length < l.length && /[a-z]{2}/i.test(pre) ? movs.find((x) => casaMov(pre, x.l)) : null;
    if (m) m.est.push(l.slice(pre.length).replace(/^\s*[:\-–]?\s*/, "")); else metaGeral.push(l.replace(/^meta\s*:?\s*[-–]?\s*/i, ""));
  }
  return { linhas, gerais, metaGeral };
}
const opsHtml = (ops) => `<div class="tr-ops">${ops.map((o) => `<span class="tr-op"><b class="tr-cd">${esc(o.cod)}</b>${o.txt ? esc(o.txt) : `<span class="tr-vz">sem descrição</span>`}</span>`).join("")}</div>`;
// ---------- resultado da lousa contra a meta (colunas meta_minima e meta_alvo da aba wods) ----------
// rounds+reps: "8+10" vale mais que "8" e menos que "9"; maior é melhor. Tempo: "9:00"; menor é melhor e
// quem estourou o cap (CAP…) fica abaixo. Resultado que não dá para ler (Ø, ☹, —) fica fora da conta.
function valorScore(txt, un) {
  const t = String(txt || "").trim(); let m;
  if (un === "rounds+reps") return (m = t.match(/^(\d+)(?:\s*\+\s*(\d+))?$/)) ? +m[1] * 1000 + +(m[2] || 0) : null;
  if (un === "tempo") { if (/^cap/i.test(t)) return Infinity; return (m = t.match(/^(\d{1,2}):(\d{2})$/)) ? +m[1] * 60 + +m[2] : null; }
  return null;
}
const metaTxt = (v, un) => un === "rounds+reps" ? `${v} ${+v === 1 ? "round" : "rounds"}` : v;
// Meta comparável: colunas meta_alvo/meta_minima da aba wods ou, sem elas, a meta_calculada (meta-de-treino.py).
// Rounds: alvo = maxima (ou a mínima, se só ela existe), mínimo = minima.
function metaDe(w) {
  const un = norm(w.unidade);
  if (!["rounds+reps", "tempo"].includes(un)) return null;
  if (w.meta_alvo) return { un, alvoTxt: w.meta_alvo, minTxt: w.meta_minima || null };
  const mc = w.meta_calculada; if (!mc || mc.inconsistente) return null;
  if (un === "tempo") return { un, alvoTxt: mc.minima, minTxt: mc.maxima && mc.maxima !== mc.minima ? mc.maxima : null };
  return { un, alvoTxt: mc.maxima || mc.minima, minTxt: mc.maxima ? mc.minima : null };
}
function placarMeta(w) {
  const M = metaDe(w); if (!M) return null;
  const un = M.un;
  const menor = un === "tempo", alvo = valorScore(M.alvoTxt, un), min = M.minTxt ? valorScore(M.minTxt, un) : null;
  if (alvo == null) return null;
  const melhorOuIgual = (a, b) => menor ? a <= b : a >= b;
  const turmas = [];
  for (const au of (S.dados.aulas || []).filter((x) => x.data === w.data && (!x.wods || x.wods.includes(w.id)))) {
    const c = { turma: au.turma, meta: 0, entre: 0, abaixo: 0, n: 0, cod: 0 };
    for (const e of au.alunos || []) {
      if (/^EX/.test(e.aluno)) continue;
      const v = valorScore(e.resultado?.texto, un); if (v == null) continue;
      c.n++; if (e.codigo || (e.modalidade && e.modalidade !== "Rx")) c.cod++;
      if (melhorOuIgual(v, alvo)) c.meta++; else if (min != null && melhorOuIgual(v, min)) c.entre++; else c.abaixo++;
    }
    if (c.n) turmas.push(c);
  }
  if (!turmas.length) return null;
  turmas.sort((a, b) => minutos(inicioTurma(a.turma)) - minutos(inicioTurma(b.turma)));
  const tot = turmas.reduce((s, c) => ({ meta: s.meta + c.meta, entre: s.entre + c.entre, abaixo: s.abaixo + c.abaixo, n: s.n + c.n, cod: s.cod + c.cod }), { meta: 0, entre: 0, abaixo: 0, n: 0, cod: 0 });
  return { turmas, tot, temMin: min != null, un, menor };
}
const inicioTurma = (t) => { const m = String(t).match(/(\d{1,2})h(\d{2})?/); return m ? `${m[1]}:${m[2] || "00"}` : "0:00"; };
const pctDe = (a, n) => Math.round((a / n) * 100);
const barraMeta = (c, temMin) => `<div class="mt-bar" role="img" aria-label="${c.meta} na meta${temMin ? `, ${c.entre} entre o mínimo e a meta` : ""}, ${c.abaixo} abaixo">${c.meta ? `<i class="mt-m" style="flex:${c.meta}"></i>` : ""}${temMin && c.entre ? `<i class="mt-e" style="flex:${c.entre}"></i>` : ""}${c.abaixo ? `<i class="mt-a" style="flex:${c.abaixo}"></i>` : ""}</div>`;
function metaPartes(w) {
  const P = placarMeta(w); if (!P) return null;
  const { un, menor } = P, M = metaDe(w);
  const leg = `<div class="mt-leg"><span><i class="mt-m"></i>Na meta (${menor ? "até " : ""}${esc(metaTxt(M.alvoTxt, un))}${menor ? "" : " ou mais"})</span>${P.temMin ? `<span><i class="mt-e"></i>Entre o mínimo e a meta</span><span><i class="mt-a"></i>Abaixo do mínimo (${menor ? "acima de " : "menos de "}${esc(metaTxt(M.minTxt, un))})</span>` : `<span><i class="mt-a"></i>Abaixo da meta</span>`}</div>`;
  const linha = (c, nome) => `<div class="mt-row"><div class="mt-k"><b>${esc(nome)}</b><span class="tnum">${c.n} ${c.n === 1 ? "aluno" : "alunos"}</span></div>${barraMeta(c, P.temMin)}<div class="mt-n tnum"><b>${pctDe(c.meta, c.n)}%</b> na meta${P.temMin ? ` · ${pctDe(c.meta + c.entre, c.n)}% chegaram ao mínimo` : ""}</div></div>`;
  const nota = P.tot.cod ? `${P.tot.cod} de ${P.tot.n} com código de scaling na lousa; os outros sem nível.` : "A lousa não traz o nível: a conta vale para a turma inteira.";
  return { P, leg, linha, nota: `${nota} Fica fora quem não tem resultado legível na lousa.` };
}
// WOD por tempo com zona_meta: quantos alunos ficaram abaixo, na meta e acima. A barra vai de 0 a 100% dos alunos
// com tempo legível (sem espaço de cap: é a turma, não um tempo).
function placarTempo(w) {
  const Z = zonaDoWod(w); if (!Z) return null;
  const turmas = [];
  for (const au of (S.dados.aulas || []).filter((x) => x.data === w.data && (!x.wods || x.wods.includes(w.id)))) {
    const c = { turma: au.turma, abaixo: 0, meta: 0, acima: 0, n: 0 };
    for (const e of au.alunos || []) {
      if (/^EX/.test(e.aluno)) continue;
      const v = valorScore(e.resultado?.texto, "tempo"); if (v == null) continue;
      const z = zonaTempo(v, Z); c.n++; c[z === "rapido" ? "abaixo" : z === "ok" ? "meta" : "acima"]++;
    }
    if (c.n) turmas.push(c);
  }
  if (!turmas.length) return null;
  turmas.sort((a, b) => minutos(inicioTurma(a.turma)) - minutos(inicioTurma(b.turma)));
  const tot = turmas.reduce((s, c) => ({ abaixo: s.abaixo + c.abaixo, meta: s.meta + c.meta, acima: s.acima + c.acima, n: s.n + c.n }), { abaixo: 0, meta: 0, acima: 0, n: 0 });
  return { turmas, tot, Z };
}
const barraTempo = (c) => `<div class="pt-bar" role="img" aria-label="${c.abaixo} abaixo da meta, ${c.meta} na meta, ${c.acima} acima da meta">${[["abaixo", "pt-ab"], ["meta", "pt-ok"], ["acima", "pt-ac"]].map(([k, cl]) => c[k] ? `<i class="${cl}" style="flex:${c[k]}"><span>${c[k]}</span></i>` : "").join("")}</div>`;
function linhaTempo(c, nome, Z) {
  return `<div class="pt-row"><div class="pt-k"><b>${esc(nome)}</b><span class="tnum">${c.n} ${c.n === 1 ? "aluno" : "alunos"} com tempo na lousa</span></div>${barraTempo(c)}
    <div class="pt-leg tnum"><span><i class="pt-ab"></i><b>${c.abaixo}</b> abaixo da meta <small>(menos de ${esc(Z.z.piso)})</small></span><span><i class="pt-ok"></i><b>${c.meta}</b> na meta <small>(${esc(Z.z.piso)} a ${esc(Z.z.teto)})</small></span><span><i class="pt-ac"></i><b>${c.acima}</b> acima da meta <small>(mais de ${esc(Z.z.teto)})</small></span></div></div>`;
}
// Na Aula: o geral do dia vai no bloco do Treino; a turma do carrossel vai logo abaixo dos alunos.
function metaGeralHtml(w) {
  const T = placarTempo(w);
  if (T) return `<div class="panel mt"><div class="blk-h">Resultado da lousa × meta · geral do dia</div>${linhaTempo(T.tot, "Todas as turmas", T.Z)}</div>`;
  const X = metaPartes(w); if (!X) return "";
  return `<div class="panel mt"><div class="blk-h">Resultado da lousa × meta · geral do dia</div>${X.linha(X.P.tot, "Todas as turmas")}${X.leg}<p class="note mt-note">${esc(X.nota)}</p></div>`;
}
function metaTurmaHtml(w, tk) {
  const T = placarTempo(w);
  if (T) { const c = T.turmas.find((x) => x.turma === tk); return c ? `<div class="panel mt"><div class="blk-h">Resultado da lousa × meta · <span class="mt-tt">turma das ${esc(tk)}</span></div>${linhaTempo(c, tk, T.Z)}</div>` : ""; }
  const X = metaPartes(w); if (!X) return "";
  const c = X.P.turmas.find((x) => x.turma === tk); if (!c) return "";
  return `<div class="panel mt"><div class="blk-h">Resultado da lousa × meta · <span class="mt-tt">turma das ${esc(tk)}</span></div>${X.linha(c, tk)}${X.leg}</div>`;
}

function treinoCard(w) {
  const t = lerTreino(w);
  const lista = (xs) => `<ul class="tr-ul">${xs.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`;
  const seq = t.seq ? `<span class="tr-seq" aria-label="Sequência ${esc(t.seq)}">${[...t.seq].map((c) => `<i class="${c}">${c}</i>`).join("")}</span>`
    : (w.estrutura || []).length ? `<span class="tr-seq">${w.estrutura.map((c) => `<i class="${c}">${c}</i>`).join("")}</span>` : "";
  const tit = tituloWod(w.titulo);
  const head = `<div class="tr-head">${t.dur.map((d) => `<span class="tr-dur">${esc(d)}</span>`).join("")}${seq}${w.formato ? `<span class="tr-fmt">${esc(w.formato)}</span>` : ""}${w.titulo && tit !== "WOD" ? `<span class="tr-tit">${esc(tit)}</span>` : ""}</div>`;
  const M = montarMovs(t);
  const wod = `<div class="tr-wod">${M.linhas.map((x) => x.b
    ? `<div class="mv"><div class="bar ${x.b}"></div><div><div class="mv-n">${esc(x.l)}</div>${x.est.map((e) => `<div class="mv-e">${esc(e)}</div>`).join("")}${x.ops.length ? opsHtml(x.ops) : ""}</div></div>`
    : `<div class="tr-st">${esc(x.l)}</div>`).join("")}</div>${t.notas.length ? `<ul class="tr-ul tr-notas">${t.notas.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}`;
  const sc = M.gerais.length ? `<div class="tr-sec"><div class="blk-h">Scaling</div>${M.gerais.map((g) => `<div class="tr-sg">${g.nome ? `<div class="tr-sn">${esc(g.nome)}</div>` : ""}${opsHtml(g.ops)}</div>`).join("")}</div>` : "";
  const meta = M.metaGeral.length ? `<div class="tr-meta">${M.metaGeral.map((x) => `<div class="kv"><b>Meta</b>${esc(x)}</div>`).join("")}</div>` : "";
  const car = `<div class="panel"><div class="blk-h">Características do WOD</div>${caracteristicasHtml(w)}</div>`;
  const ens = t.ensino.length ? `<div class="panel"><div class="blk-h">Ensino</div>${lista(t.ensino)}</div>` : "";
  const sk = t.skill.length ? `<div class="panel"><div class="blk-h">Skill work · depois do WOD</div>${lista(t.skill)}</div>` : "";
  const un = UN_LOUSA[norm(w.unidade)] || "";
  const regra = t.score.length ? t.score.join(" · ") : un;
  const lousa = `<div class="tr-lousa"><span class="k">Lousa</span>${regra ? `<b>Score: ${esc(regra)}</b>${t.score.length && un ? `<span class="u">${esc(un)}</span>` : ""}` : `<span class="u">A programação não diz como o score é registrado.</span>`}</div>`;
  return `<div class="panel tr-main">${head}${wod}${sc}${meta}</div>${car}${ens}${sk}${lousa}${metaGeralHtml(w)}`;
}

// Meta do score, das colunas meta_minima e meta_alvo da aba wods (já na unidade do score).
// Tempo: menor é melhor, "10:30 a 12:00"; se o mínimo é o próprio cap, marca "(cap)". Rounds: "8 a 10 rounds".
function metaScoreTxt(w) {
  const un = norm(w.unidade), a = w.meta_alvo, m = w.meta_minima;
  if (!a) return "";
  if (un === "tempo") {
    const c = String(w.descricao || "").match(/\bcap\s*:?\s*(\d+)\s*(?:min|')/i), cap = c ? `${c[1]}:00` : "";
    if (!m || m === a) return `até ${a}${a === cap ? " (cap)" : ""}`;
    return `${a} a ${m}${m === cap ? " (cap)" : ""}`;
  }
  if (un === "rounds+reps") return m ? `${m} a ${a} rounds` : `${a} rounds ou mais`;
  return m ? `${m} a ${a}` : String(a);
}
// Panorama: o WOD como no Treino, sem as opções de scaling; a linha da meta ganha a barra do geral do dia.
function blocoResumo(w) {
  const t = lerTreino(w), M = montarMovs(t);
  // Só o que se faz no WOD: sem estímulo; o cap sobe para o cabeçalho, ao lado do formato.
  const ehCap = (x) => !x.b && /^(time\s*)?cap\b/i.test(x.l.trim());
  const caps = M.linhas.filter(ehCap).map((x) => "Cap " + x.l.trim().replace(/^(time\s*)?cap\s*:?\s*/i, ""));
  const seq = t.seq ? `<span class="tr-seq">${[...t.seq].map((c) => `<i class="${c}">${c}</i>`).join("")}</span>`
    : (w.estrutura || []).length ? `<span class="tr-seq">${w.estrutura.map((c) => `<i class="${c}">${c}</i>`).join("")}</span>` : "";
  const head = `<div class="tr-head">${t.dur.map((d) => `<span class="tr-dur">${esc(d)}</span>`).join("")}${seq}${w.formato || caps.length ? `<span class="tr-fmt">${esc([w.formato, ...caps].filter(Boolean).join(" | "))}</span>` : ""}<button class="vt" data-treino="${esc(w.data)}">Ver treino ${ICON.right}</button></div>`;
  const wod = `<div class="tr-wod">${M.linhas.filter((x) => !ehCap(x)).map((x) => x.b
    ? `<div class="mv"><div class="bar ${x.b}"></div><div><div class="mv-n">${esc(x.l)}</div></div></div>`
    : `<div class="tr-st">${esc(x.l)}</div>`).join("")}</div>`;
  const P = placarMeta(w), T = placarTempo(w);
  const barra = T ? `<div class="bl-mt">${barraTempo(T.tot)}<span class="mt-n tnum"><b>${T.tot.meta}</b> de ${T.tot.n} alunos na meta (${esc(T.Z.z.piso)} a ${esc(T.Z.z.teto)})</span></div>` : P ? `<div class="bl-mt">${barraMeta(P.tot, P.temMin)}<span class="mt-n tnum"><b>${pctDe(P.tot.meta, P.tot.n)}%</b> na meta${P.temMin ? ` · ${pctDe(P.tot.meta + P.tot.entre, P.tot.n)}% chegaram ao mínimo` : ""} · ${P.tot.n} alunos</span></div>` : "";
  // Só meta pontuável: a calculada por scripts/analises/meta-de-treino.py (meta_calculada) ou, sem ela, a das
  // colunas meta_minima/meta_alvo. As instruções de execução (unbroken, quebras) ficam só no Treino.
  const mc = w.meta_calculada, ms = mc ? mc.texto : metaScoreTxt(w);
  const conta = mc ? `<div class="mt-conta">${esc(mc.conta)}</div>` : "";
  const aviso = mc?.inconsistente ? `<div class="mt-aviso" role="note"><b>Inconsistência</b>${esc(mc.aviso)}</div>` : "";
  const meta = ms || barra ? `<div class="tr-meta${mc?.inconsistente ? " mt-inc" : ""}">${ms ? `<div class="kv"><b>Meta</b>${esc(ms)}</div>${conta}` : ""}${aviso}${barra}</div>` : "";
  return `<div class="bl">${head}${wod}${meta}</div>`;
}
const MES_NOME = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];
function mesesPanorama(todos) {
  if (!todos.length) return [isoDia(agora()).slice(0, 7)];
  const out = []; let d = deIso(todos[0].data.slice(0, 7) + "-01"); const ult = todos[todos.length - 1].data.slice(0, 7);
  while (isoDia(d).slice(0, 7) <= ult) { out.push(isoDia(d).slice(0, 7)); d = new Date(d.getFullYear(), d.getMonth() + 1, 1); }
  return out;
}
function periodoView() {
  const k = kind();
  const hoje = agora();
  const todos = (S.dados.wods || []).map((w) => ({ ...w, date: deIso(w.data), st: w.estrutura || [] })).sort((a, b) => a.date - b.date);
  // Mês de calendário, como a programação é feita. Navega entre o mês do primeiro e o do último WOD.
  const ms = mesesPanorama(todos);
  if (!S.ui.mes || !ms.includes(S.ui.mes)) S.ui.mes = ms.includes(isoDia(hoje).slice(0, 7)) ? isoDia(hoje).slice(0, 7) : ms[ms.length - 1];
  const mes = S.ui.mes, im = ms.indexOf(mes);
  const p1 = deIso(mes + "-01"), pf = new Date(p1.getFullYear(), p1.getMonth() + 1, 1);
  const ini = segunda(p1), fim = maisDias(segunda(maisDias(pf, -1)), 7);
  const ws = todos.filter((w) => w.data.slice(0, 7) === mes);
  const top = `<div class="topbar">${topo(k)}</div>`;
  const chips = `<div class="mesnav" role="group" aria-label="Mês"><button data-act="mes-" aria-label="Mês anterior" ${im > 0 ? "" : "disabled"}>${ICON.left}</button><span class="tnum">${MES_NOME[p1.getMonth()]} ${p1.getFullYear()}</span><button data-act="mes+" aria-label="Próximo mês" ${im < ms.length - 1 ? "" : "disabled"}>${ICON.right}</button></div>`;
  const faixa = `${MES_NOME[p1.getMonth()]} de ${p1.getFullYear()}`;
  if (!ws.length) return `<div class="app ${k}">${top}<div class="per"><div class="per-head"><div><div class="per-title">Bases da programação</div><div class="per-sub">${faixa} · nenhum WOD neste mês nos dados carregados.</div></div>${chips}</div></div></div>`;
  const days = new Set(ws.map((w) => w.data)).size;
  const bal = balance(ws.map((w) => ({ date: w.date, st: w.st })));
  const head = `<div class="per-head"><div><div class="per-title">Bases da programação</div><div class="per-sub">${faixa} · ${ws.length} ${ws.length === 1 ? "bloco" : "blocos"} em ${days} ${days === 1 ? "dia" : "dias"}</div></div>${chips}</div>`;
  const mgw = `<div class="panel"><div class="blk-h">Modalidades no mês</div>${mgwTiles(bal, true)}</div>`;
  const list = `<div class="panel"><div class="blk-h">Blocos do mês · ${ws.length}</div><div class="wodlist">${ws.map((w) => {
    return `<div class="wl" id="bl-${esc(w.data)}"><div class="dt tnum">${dd(w.date)}<small>${DOW[w.date.getDay()]}</small></div><div>${blocoResumo(w)}</div></div>`;
  }).join("")}</div></div>`;
  return `<div class="app ${k}">${top}<div class="per">${head}${mgw}${semanasView(ws, ini, fim, mes)}${subcatView(ws)}${capView(ws)}${list}</div></div>`;
}

// ---------- eventos ----------
// Entrada escondida do modo DEV: 5 toques no logo em até 3 segundos.
// A partir do 3º toque o app avisa quantos faltam.
const TOQUES_DEV = 5;
let toquesLogo = [];
function toqueLogo() {
  if (DEV) return;
  const t = Date.now();
  toquesLogo = toquesLogo.filter((x) => t - x < 3000).concat(t);
  const faltam = TOQUES_DEV - toquesLogo.length;
  if (faltam <= 0) { toquesLogo = []; M.trocar("dev"); return; }
  if (toquesLogo.length >= 3) toast(`Mais ${faltam} ${faltam === 1 ? "toque" : "toques"} para o modo DEV`);
}

let toastTimer = null;
function toast(t) { S.ui.toast = t; render(); clearTimeout(toastTimer); toastTimer = setTimeout(() => { S.ui.toast = null; render(); }, 2400); }

root.addEventListener("click", (e) => {
  const t = e.target.closest("[data-act],[data-id],[data-add],[data-tab],[data-win],[data-pat],[data-treino],[data-ir],[data-tema]"); if (!t || !root.contains(t)) return;
  if (t.dataset.ir) { const r = root.querySelector(`#bl-${t.dataset.ir}`), per = root.querySelector(".per"); if (r && per) { per.scrollTo({ top: r.getBoundingClientRect().top - per.getBoundingClientRect().top + per.scrollTop - 8, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }); r.classList.add("realce"); setTimeout(() => r.classList.remove("realce"), 1600); } return; }
  if (t.dataset.treino) { e.preventDefault(); e.stopPropagation(); S.ui.tab = S.ui.rolar = "treino"; S.ui.dia = t.dataset.treino; S.ui.off = offPrimeiraTurma(S.ui.dia); S.ui.sel = null; S.ui.q = ""; render(); return; }
  if (t.dataset.tab) { S.ui.tab = t.dataset.tab; S.ui.rolar = S.ui.tab === "periodo" ? null : S.ui.tab; S.ui.q = ""; render(); return; }
  if (t.dataset.win) { S.ui.win = Number(t.dataset.win); render(); return; }
  if (t.dataset.pat) { S.ui.pat = t.dataset.pat; render(); return; }
  if (t.dataset.add) { addStudent(t.dataset.add); return; }
  if (t.dataset.tema) { trocarTema(t.dataset.tema); return; }
  if (t.dataset.id) { S.ui.sel = t.dataset.id; S.ui.showHidden = false; render(); return; }
  const a = t.dataset.act, u = S.ui;
  if (a === "dev") { S.ui.menu = false; render(); abrirDev(); return; }
  if (a === "sair") { S.ui.menu = false; render(); sair(); return; }
  if (a === "menu") { S.ui.menu = !S.ui.menu; render(); return; }
  if (a === "modo") { M.trocar(DEV ? "producao" : "dev"); return; }
  if (a === "logo") { toqueLogo(); return; }
  if (a === "instalar") { instalar(); return; }
  if (a === "instalar-ios") { S.ui.menu = false; S.ui.ios = true; render(); return; }
  if (a === "fechar-ios") { S.ui.ios = false; render(); return; }
  if (a === "atualizar-app") { atualizarApp(); return; }
  if (a === "recarregar") { location.reload(); return; }
  if (a === "prev") { u.off--; u.sel = null; u.q = ""; }
  else if (a === "next") { u.off++; u.sel = null; u.q = ""; }
  else if (a === "now") { u.off = 0; u.sel = null; }
  else if (a === "mes-" || a === "mes+") { const ms = mesesPanorama((S.dados.wods || []).slice().sort((x, y) => x.data < y.data ? -1 : 1)); const n = ms[ms.indexOf(u.mes) + (a === "mes+" ? 1 : -1)]; if (n) u.mes = n; }
  else if (a === "hoje") { u.dia = diaPadrao(); u.off = 0; u.sel = null; }
  else if (a === "dia-" || a === "dia+") { const i = IX.datas.indexOf(u.dia) + (a === "dia+" ? 1 : -1); if (IX.datas[i]) { u.dia = IX.datas[i]; u.sel = null; } }
  else if (a === "filt") u.onlyAlert = !u.onlyAlert;
  else if (a === "close") u.sel = null;
  else if (a === "hid") u.showHidden = !u.showHidden;
  render();
});
function addStudent(id) {
  const tk = horDo(S.ui.dia)[turmaIdx().idx].turma; const key = S.ui.dia + "|" + tk;
  (S.ui.added[key] ||= []).push(id);
  S.ui.q = ""; S.ui.acIdx = 0; S.ui.sel = id;
  toast(`${label(IX.alunos[id])} adicionado à turma das ${tk}`);
}
// Abrir e fechar o WOD é do próprio <details> (sem redesenhar a tela). Só guardamos o estado
// para ele continuar aberto quando a tela for redesenhada por outro motivo.
root.addEventListener("toggle", (e) => { const d = e.target; if (d.dataset && d.dataset.wd) S.ui.wodAberto[d.dataset.wd] = d.open; if (d.dataset && d.dataset.tg) S.ui.fechado[d.dataset.tg] = !d.open; }, true);
root.addEventListener("input", (e) => { if (e.target.id === "q") { S.ui.q = e.target.value; S.ui.acIdx = 0; render(); } });
root.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && S.ui.menu) { S.ui.menu = false; render(); return; }
  if (e.key === "Escape" && S.ui.ios) { S.ui.ios = false; render(); return; }
  if (e.target.id !== "q") return;
  const opts = root.querySelectorAll("[data-add]");
  if (e.key === "ArrowDown" && opts.length) { e.preventDefault(); S.ui.acIdx = (S.ui.acIdx + 1) % opts.length; render(); }
  else if (e.key === "ArrowUp" && opts.length) { e.preventDefault(); S.ui.acIdx = (S.ui.acIdx - 1 + opts.length) % opts.length; render(); }
  else if (e.key === "Enter" && opts.length) { e.preventDefault(); addStudent(opts[S.ui.acIdx].dataset.add); }
  else if (e.key === "Escape") { S.ui.q = ""; render(); }
});
root.addEventListener("submit", async (e) => {
  if (e.target.id !== "login") return;
  e.preventDefault();
  const btn = e.target.querySelector("button[type=submit]");
  btn.disabled = true; btn.textContent = "Abrindo…";
  try { await entrar(e.target.senha.value); }
  catch (err) { S.erro = err.message || String(err); render(); }
});
let sx = null;
root.addEventListener("touchstart", (e) => { if (e.target.closest(".sess")) sx = e.touches[0].clientX; }, { passive: true });
root.addEventListener("touchend", (e) => {
  if (sx == null) return; const dx = e.changedTouches[0].clientX - sx; sx = null;
  if (Math.abs(dx) > 50) { const T = turmaIdx(); if (dx < 0 && T.idx < horDo(S.ui.dia).length - 1) S.ui.off++; else if (dx > 0 && T.idx > 0) S.ui.off--; S.ui.sel = null; render(); }
});
let ultimoKind = kind();
window.addEventListener("resize", () => { if (kind() !== ultimoKind) { ultimoKind = kind(); render(); } });

// ---------- dados: rede, cache, senha ----------
async function baixar(url) {
  const r = await fetch(url, { cache: "no-cache" });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`HTTP ${r.status} ao buscar ${url}`);
  return new Uint8Array(await r.arrayBuffer());
}

function usarDados(obj, origem) {
  if (!ehDados(obj)) throw new C.ErroDados("formato", `Esperava ${FORMATO_DADOS}, veio ${obj && obj.formato}.`);
  const primeira = !S.dados;
  S.dados = obj; S.origem = origem; IX = indexar(obj);
  if (primeira || !IX.datas.includes(S.ui.dia)) { S.ui.dia = diaPadrao(); S.ui.off = 0; }
  S.tela = "app";
}
function usarCheckins(obj) {
  if (ehCheckins(obj)) S.checkins = obj;
}

async function entrar(senha) {
  let buf;
  try { buf = await baixar(CFG.URL_DADOS); }
  catch { throw new Error("Sem conexão para baixar os dados. Tente de novo com internet."); }
  if (!buf) throw new Error("Ainda não há arquivo de dados publicado.");
  const h = C.lerCabecalho(buf);
  const chave = await C.derivarChave(senha, h.salt, h.iter);
  const obj = await C.decriptar(buf, chave); // lança "Senha incorreta."
  S.chave = { salt: h.salt, iter: h.iter, chave };
  await A.gravarBruto("chave", S.chave).catch(() => {});
  S.hashDados = await C.resumo(buf);
  S.erro = "";
  usarDados(obj, "rede");
  await A.gravarDados("dados", { hash: S.hashDados, recebido_em: new Date().toISOString(), obj }).catch(() => {});
  render();
  conferirCheckins(true);
}

// Confere se o arquivo mudou; se mudou, decifra, guarda e mostra.
async function conferirDados() {
  if (!S.chave || S.origem === "dev") return;
  S.ultimaConf.dados = Date.now();
  let buf;
  try { buf = await baixar(CFG.URL_DADOS); S.offline = false; }
  catch { S.offline = true; render(); return; }
  if (!buf) return;
  const hash = await C.resumo(buf);
  if (hash === S.hashDados) { render(); return; }
  const h = C.lerCabecalho(buf);
  if (!C.mesmoSalt(h.salt, S.chave.salt) || h.iter !== S.chave.iter) {
    // A senha do box foi trocada: pede de novo.
    await A.apagar("chave"); S.chave = null; S.erro = "A senha do box mudou. Digite a nova senha.";
    S.tela = "login"; render(); return;
  }
  try {
    const obj = await C.decriptar(buf, S.chave.chave);
    const tinha = !!S.dados;
    usarDados(obj, "rede"); S.hashDados = hash;
    await A.gravarDados("dados", { hash, recebido_em: new Date().toISOString(), obj }).catch(() => {});
    if (tinha) toast("Dados atualizados"); else render();
  } catch (e) {
    if (e.tipo === "senha") { await A.apagar("chave"); S.chave = null; S.erro = "A senha do box mudou. Digite a nova senha."; S.tela = "login"; render(); }
  }
}

async function conferirCheckins(forcar) {
  if (!S.chave || S.origem === "dev") return;
  S.ultimaConf.checkins = Date.now();
  let buf;
  try { buf = await baixar(CFG.URL_CHECKINS); } catch { return; }
  if (!buf) return;
  const hash = await C.resumo(buf);
  if (hash === S.hashCheckins && !forcar) return;
  try {
    const h = C.lerCabecalho(buf);
    if (!C.mesmoSalt(h.salt, S.chave.salt)) return;
    const obj = await C.decriptar(buf, S.chave.chave);
    usarCheckins(obj); S.hashCheckins = hash;
    await A.gravarBruto("checkins", { hash, recebido_em: new Date().toISOString(), obj }).catch(() => {});
    if (S.tela === "app") render();
  } catch { /* arquivo de check-ins inválido: segue com a lista de `dados` */ }
}

function pertoDeAula() {
  if (!IX) return false;
  const n = agora().getHours() * 60 + agora().getMinutes();
  return horDo(isoDia(agora())).some((h) => n >= minutos(h.inicio) - CFG.JANELA_CHECKINS_MIN && n <= minutos(h.fim));
}

setInterval(() => {
  if (document.hidden) return;
  const t = Date.now();
  if (t - S.ultimaConf.dados >= CFG.CONFERIR_DADOS_MIN * 60e3) conferirDados();
  const passoCk = (pertoDeAula() ? CFG.CONFERIR_CHECKINS_MIN : CFG.CONFERIR_DADOS_MIN) * 60e3;
  if (t - S.ultimaConf.checkins >= passoCk) conferirCheckins();
  if (S.tela === "app" && !(document.activeElement && document.activeElement.id === "q")) render(); // relógio e turma atual
}, 30e3);
document.addEventListener("visibilitychange", () => { if (!document.hidden) { conferirDados(); conferirCheckins(); } });

async function sair() {
  if (!confirm("Sair apaga a senha e os dados guardados neste aparelho. Continuar?")) return;
  await A.apagar("chave", "dados", "checkins", "dev");
  location.reload();
}

async function iniciar() {
  render();
  simularPelaUrl();
  if (DEV) {
    const dev = await A.ler("dev");
    if (dev && dev.dados) {
      S.agoraSalvo = dev.agora || null;
      if (dev.agora && !S.simDaUrl) S.agoraSim = new Date(dev.agora); // a da URL tem precedência
      usarDados(dev.dados, "dev"); usarCheckins(dev.checkins);
      render(); return;
    }
  }
  S.chave = await A.ler("chave");
  const cache = await A.ler("dados");
  const ck = await A.ler("checkins");
  if (S.chave && cache && cache.obj) {
    try {
      usarDados(cache.obj, "cache"); S.hashDados = cache.hash;
      if (ck && ck.obj) { usarCheckins(ck.obj); S.hashCheckins = ck.hash; }
      render();
    } catch { /* cópia local inválida: segue para a rede */ }
    conferirDados(); conferirCheckins();
    return;
  }
  if (S.chave) {
    await conferirDados();
    if (!S.dados) { S.tela = S.chave ? "erro" : "login"; S.erro = "Não foi possível baixar os dados e não há cópia neste aparelho."; render(); }
    else conferirCheckins();
    return;
  }
  S.tela = "login"; render();
}

// ---------- ferramentas de desenvolvimento ----------
// Aparecem só em localhost ou com ?dev na URL. Permitem carregar um dados.json (ou o
// arquivo criptografado) do computador, simular data e hora e gerar um arquivo `dados`.
// Data simulada: "AAAA-MM-DD HH:mm", hora de 0 a 23, no fuso do aparelho.
const fmtSim = (d) => `${isoDia(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
function lerSim(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/.exec(v);
  if (!m) return null;
  const [y, mo, da, h, mi] = m.slice(1).map(Number);
  const d = new Date(y, mo - 1, da, h, mi);
  // recusa datas que o Date "corrige" (31/02, 25:00…)
  return d.getFullYear() === y && d.getMonth() === mo - 1 && d.getDate() === da && d.getHours() === h && d.getMinutes() === mi ? d : null;
}

// Simulação pela URL, ao abrir o app (só no modo DEV, como a da tela DEV):
//   ?data=2026-11-03&hora=6:10   ?data=2026-11-03&hora=6   ?data=2026-11-03 (hora atual do relógio)
//   ?data=2026-11-03%2006:10     (o formato da tela DEV também vale em `data`)
// `hora` aceita 6, 06, 6:10, 06:10, 6h e 6h10. Vale só neste carregamento e tem precedência
// sobre a simulação guardada na tela DEV, que não é apagada. Valor inválido: ignora e avisa.
const PARAMS_SIM = ["data", "hora"];
function lerSimUrl(data, hora) {
  data = (data || "").trim(); hora = (hora || "").trim();
  if (!data) return null;
  if (/[ T]\d/.test(data)) return hora ? null : lerSim(data);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(data)) return null;
  let h, mi;
  if (hora) {
    const m = /^(\d{1,2})(?:[:hH](\d{2})?)?$/.exec(hora);
    if (!m) return null;
    h = Number(m[1]); mi = Number(m[2] || 0);
  } else { const r = new Date(); h = r.getHours(); mi = r.getMinutes(); }
  return lerSim(`${data} ${pad(h)}:${pad(mi)}`);
}
function simularPelaUrl() {
  const q = new URLSearchParams(location.search);
  if (!q.has("data") && !q.has("hora")) return;
  const txt = PARAMS_SIM.filter((p) => q.has(p)).map((p) => `${p}=${q.get(p)}`).join("&");
  if (!DEV) { toast("Simular data e hora pela URL só vale no modo DEV (acrescente ?dev)"); return; }
  const d = lerSimUrl(q.get("data"), q.get("hora"));
  if (!d) { toast(`Simulação ignorada: "${txt}" inválido. Use data=AAAA-MM-DD e hora=HH:mm`); return; }
  S.agoraSim = d; S.simDaUrl = txt;
  if (IX) { S.ui.dia = diaPadrao(); S.ui.off = 0; }
}
// Tira data/hora da URL quando a simulação é trocada na tela DEV (senão volta ao recarregar).
function esquecerSimUrl() {
  if (!S.simDaUrl) return;
  S.simDaUrl = null;
  const u = new URL(location.href);
  for (const p of PARAMS_SIM) u.searchParams.delete(p);
  history.replaceState(history.state, "", u.toString());
}

function abrirDev() {
  const el = document.createElement("div");
  el.className = "devp";
  const simVal = S.agoraSim ? fmtSim(S.agoraSim) : "";
  el.innerHTML = `<div class="box" role="dialog" aria-label="Ferramentas de desenvolvimento">
    <h2>Desenvolvimento <span>·</span></h2>
    <p>Origem atual: <b>${S.dados ? ({ rede: "arquivo publicado", cache: "cópia local", dev: "arquivo carregado aqui" }[S.origem]) : "nenhum dado"}</b>${S.dados ? ` · gerado em ${esc(fmtGerado(S.dados.gerado_em))} · ${(S.dados.aulas || []).length} aulas, ${(S.dados.alunos || []).length} alunos` : ""}${S.checkins ? ` · check-ins de ${esc(fmtGerado(S.checkins.gerado_em))}` : ""}</p>
    <fieldset><legend>Carregar arquivo</legend>
      <p>Aceita <code>dados.json</code>, <code>checkins.json</code> ou os arquivos criptografados <code>dados</code> e <code>checkins</code>. Fica guardado neste navegador até você voltar aos dados publicados.</p>
      <input type="file" id="dv-arq" accept=".json,application/json,application/octet-stream,*/*" multiple>
      <input type="password" id="dv-senha" placeholder="Senha (só para arquivo criptografado)">
    </fieldset>
    <fieldset><legend>Simular data e hora</legend>
      ${S.simDaUrl ? `<p class="dv-url"><b>Definida pela URL</b> (<code>?${esc(S.simDaUrl)}</code>) e não guardada${S.agoraSalvo ? `; a guardada aqui continua ${esc(fmtSim(new Date(S.agoraSalvo)))}` : ""}. Aplicar ou Relógio real troca e tira da URL.</p>` : ""}
      <div class="row"><input type="text" id="dv-agora" value="${simVal}" placeholder="AAAA-MM-DD HH:mm" autocomplete="off" spellcheck="false" pattern="\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}" aria-describedby="dv-agora-h" size="16"></div><p id="dv-agora-h">Formato <code>AAAA-MM-DD HH:mm</code>, hora de 0 a 23. Exemplo: <code>2026-11-03 06:10</code>.</p><div class="row"><button class="btn" id="dv-agora-ok">Aplicar</button><button class="btn" id="dv-agora-x">Relógio real</button></div>
    </fieldset>
    <fieldset><legend>Gerar arquivo criptografado</legend>
      <p>Cifra os dados carregados com uma senha, no mesmo formato do <code>cfmaster.py</code>, e baixa o arquivo <code>dados</code>. Útil para testar a tela de senha.</p>
      <div class="row"><input type="password" id="dv-gsenha" placeholder="Senha"><button class="btn" id="dv-gerar" ${S.dados ? "" : "disabled"}>Gerar e baixar</button></div>
    </fieldset>
    <div class="msg" id="dv-msg" role="status"></div>
    <div class="row"><button class="btn" id="dv-limpar">Voltar aos dados publicados</button><button class="btn" id="dv-fechar" style="margin-left:auto">Fechar</button></div>
  </div>`;
  document.body.appendChild(el);
  const $ = (id) => el.querySelector("#" + id);
  const msg = (t) => { $("dv-msg").textContent = t; };
  const fechar = () => el.remove();
  el.addEventListener("click", (e) => { if (e.target === el) fechar(); });
  $("dv-fechar").onclick = fechar;
  // Enquanto vale a simulação da URL, guarda a que já estava guardada (a da URL não fica).
  const salvarDev = () => {
    const agora = S.simDaUrl ? S.agoraSalvo : (S.agoraSim ? S.agoraSim.toISOString() : null);
    S.agoraSalvo = agora;
    return A.gravarBruto("dev", { dados: S.dados, checkins: S.checkins, agora }).catch(() => {});
  };
  $("dv-arq").onchange = async (e) => {
    try {
      const nomes = [];
      for (const f of e.target.files) {
        const buf = new Uint8Array(await f.arrayBuffer());
        let obj;
        if (C.ehCriptografado(buf)) {
          const h = C.lerCabecalho(buf);
          const s = $("dv-senha").value;
          const chave = s ? await C.derivarChave(s, h.salt, h.iter) : (S.chave && C.mesmoSalt(h.salt, S.chave.salt) ? S.chave.chave : null);
          if (!chave) throw new Error(`${f.name}: digite a senha para abrir o arquivo criptografado.`);
          obj = await C.decriptar(buf, chave);
        } else obj = JSON.parse(new TextDecoder().decode(buf));
        if (ehDados(obj)) { S.dados = null; usarDados(obj, "dev"); }
        else if (ehCheckins(obj)) { if (!S.dados) throw new Error("Carregue os dados antes dos check-ins."); usarCheckins(obj); S.origem = "dev"; }
        else throw new Error(`${f.name}: formato "${obj.formato}" desconhecido.`);
        nomes.push(f.name);
      }
      await salvarDev();
      S.ui.sel = null; render();
      msg(`Carregado: ${nomes.join(", ")}`);
    } catch (err) { msg(err.message || String(err)); }
  };
  $("dv-agora-ok").onclick = async () => {
    const v = $("dv-agora").value.trim(); if (!v) return;
    const d = lerSim(v);
    if (!d) { msg(`"${v}" não está no formato AAAA-MM-DD HH:mm (ex.: 2026-11-03 06:10).`); return; }
    S.agoraSim = d; esquecerSimUrl(); if (IX) { S.ui.dia = diaPadrao(); S.ui.off = 0; }
    if (S.origem === "dev") await salvarDev();
    el.querySelector(".dv-url")?.remove();
    render(); msg(`Simulando ${fmtSim(d)}`);
  };
  $("dv-agora-x").onclick = async () => { S.agoraSim = null; esquecerSimUrl(); el.querySelector(".dv-url")?.remove(); if (IX) { S.ui.dia = diaPadrao(); S.ui.off = 0; } if (S.origem === "dev") await salvarDev(); render(); msg("Usando o relógio do aparelho"); };
  $("dv-gerar").onclick = async () => {
    const s = $("dv-gsenha").value; if (!s) { msg("Digite uma senha."); return; }
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const chave = await C.derivarChave(s, salt, 310000);
    const out = await C.encriptar(S.dados, chave, salt, 310000);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([out], { type: "application/octet-stream" }));
    a.download = "dados"; a.click(); URL.revokeObjectURL(a.href);
    msg(`Arquivo dados gerado (${out.length} bytes).`);
  };
  $("dv-limpar").onclick = async () => { await A.apagar("dev"); location.reload(); };
}

// ---------- PWA: instalação, funcionamento offline e atualização ----------
const PWA = {
  prompt: null,
  instalado: matchMedia("(display-mode: standalone)").matches || navigator.standalone === true,
  ios: /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1),
  atualizacao: null,   // service worker novo esperando
};
// Instalado, o manifest já trava em pé; isto cobre aparelhos que só travam pelo script
// (Android em tela cheia). Onde não dá (navegador comum, iPhone), vale o aviso do CSS.
if (PWA.instalado) screen.orientation?.lock?.("portrait").catch(() => {});
window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); PWA.prompt = e; if (S.ui.menu) render(); });
window.addEventListener("appinstalled", () => { PWA.prompt = null; PWA.instalado = true; toast("App instalado"); });
async function instalar() {
  if (!PWA.prompt) return;
  PWA.prompt.prompt();
  const r = await PWA.prompt.userChoice.catch(() => null);
  PWA.prompt = null; S.ui.menu = false;
  if (r && r.outcome === "accepted") PWA.instalado = true;
  render();
}
function atualizarApp() {
  if (PWA.atualizacao) PWA.atualizacao.postMessage("pular-espera");
  else location.reload();
}
if ("serviceWorker" in navigator && (location.protocol === "https:" || M.LOCAL)) {
  let recarregando = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => { if (!recarregando && PWA.atualizacao) { recarregando = true; location.reload(); } });
  window.addEventListener("load", async () => {
    try {
      const reg = await navigator.serviceWorker.register("sw.js");
      const avisar = (w) => { PWA.atualizacao = w; if (S.tela === "app") toast("Versão nova do app: abra o menu e toque em Atualizar"); };
      if (reg.waiting && navigator.serviceWorker.controller) avisar(reg.waiting);
      reg.addEventListener("updatefound", () => {
        const w = reg.installing;
        w?.addEventListener("statechange", () => { if (w.state === "installed" && navigator.serviceWorker.controller) avisar(w); });
      });
      document.addEventListener("visibilitychange", () => { if (!document.hidden) reg.update().catch(() => {}); });
    } catch { /* sem service worker: o app funciona, só não abre offline */ }
  });
}

iniciar();
