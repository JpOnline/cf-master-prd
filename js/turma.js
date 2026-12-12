// Quem está na turma: escolhe a fonte da lista e casa os nomes do Tecnofit com o cadastro. Sem DOM (navegador e Node).
// Ordem das fontes: dia passado: lousa > check-in final > prévia; hoje e futuro: check-in final > prévia;
// por último, o que estiver em `semCheckin` (js/config.js; hoje nada).

import { TURMAS_DO_BOX, FREQ_SEMANAL_DIVISOR } from "./config.js";

export const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
export const nomeExibicao = (a) => a.nome_exibicao || (a.apelido ? `${a.nome} (${a.apelido})` : a.nome);

const primeiroUltimo = (n) => { const p = norm(n).split(" "); return p.length > 1 ? `${p[0]} ${p[p.length - 1]}` : ""; };
const por = (mapa, chave, a) => { if (chave && !mapa.get(chave)?.includes(a)) mapa.set(chave, [...(mapa.get(chave) || []), a]); };

export function indiceNomes(alunos) {
  const i = { completo: new Map(), pontas: new Map(), outros: new Map() };
  for (const a of alunos || []) {
    por(i.completo, norm(a.nome_completo), a);
    por(i.pontas, primeiroUltimo(a.nome_completo), a);
    for (const n of [a.nome_exibicao, a.nome, a.apelido, ...(a.nomes_busca || [])]) por(i.outros, norm(n), a);
  }
  return i;
}

// id do aluno, ou null quando não dá para ter certeza (perfil privado, sem cadastro, nome ambíguo).
export function casarNome(i, nome, turma) {
  const limpo = String(nome || "").replace(/\s*\(\d+\)\s*$/, ""); // "Perfil Privado (2)": sufixo do coletor
  const n = norm(limpo);
  if (!n || n === "perfil privado") return null;
  // Mesmo nome completo em mais de um cadastro = cadastro repetido da mesma pessoa: o desta turma, senão o que tem turma.
  const c = i.completo.get(n);
  if (c) return (c.find((a) => a.turma_habitual === turma) || c.find((a) => a.turma_habitual) || c[0]).id;
  for (const ls of [i.pontas.get(primeiroUltimo(limpo)), i.outros.get(n)]) if (ls?.length === 1) return ls[0].id;
  return null;
}

// ---------- frequência pela lousa (JP, 10/12/2026) ----------
// Referência = última data com lousa antes do dia olhado. Presença = aula (dia + turma) em que o aluno está na lousa.
// - turma habitual: a mais frequente entre as 5 últimas aulas de segunda a sexta nas TURMAS_DO_BOX; empate: a mais recente;
// - ativo: foi à turma habitual nas últimas 2 semanas (14 dias corridos até a referência);
// - média semanal: aulas das últimas 2 semanas ÷ FREQ_SEMANAL_DIVISOR (null = nenhuma aula: o app mostra um aviso);
// - aulas30d: aulas de referência − 30 dias até a referência.
const EXEMPLO = /^EX\d+$/;
const deIso = (s) => new Date(s + "T12:00:00");
const somaDias = (s, n) => { const d = deIso(s); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const segunda = (s) => somaDias(s, -((deIso(s).getDay() + 6) % 7));
const PRES = new WeakMap(), FREQ = new WeakMap();
function presencas(dados) {
  let c = PRES.get(dados);
  if (c) return c;
  const por = {}, datas = new Set();
  for (const au of dados.aulas || []) {
    const reais = (au.alunos || []).filter((e) => e.aluno && !EXEMPLO.test(e.aluno));
    if (!reais.length) continue;
    datas.add(au.data);
    for (const e of reais) (por[e.aluno] ||= []).push({ data: au.data, turma: au.turma });
  }
  const ord = (t) => { const [h, m] = String(t).split("h"); return +h * 60 + (+m || 0); };
  for (const k in por) por[k].sort((a, b) => a.data.localeCompare(b.data) || ord(a.turma) - ord(b.turma));
  c = { por, datas: [...datas].sort() };
  PRES.set(dados, c);
  return c;
}
export function frequencia(dados, id, dia) {
  let porDia = FREQ.get(dados);
  if (!porDia) FREQ.set(dados, (porDia = new Map()));
  const k = dia + "|" + id;
  if (porDia.has(k)) return porDia.get(k);
  const { por, datas } = presencas(dados);
  const ref = datas.filter((d) => d < dia).pop() || null;
  const ls = ref ? (por[id] || []).filter((p) => p.data <= ref) : [];
  const ultimas = ls.filter((p) => { const w = deIso(p.data).getDay(); return w >= 1 && w <= 5 && TURMAS_DO_BOX.includes(p.turma); }).slice(-5).reverse();
  const n = {};
  for (const p of ultimas) n[p.turma] = (n[p.turma] || 0) + 1;
  const topo = Math.max(0, ...Object.values(n));
  const habitual = ultimas.find((p) => n[p.turma] === topo)?.turma || null; // ultimas vem da mais recente
  const ini2 = ref && somaDias(ref, -13), ini30 = ref && somaDias(ref, -30);
  const em2 = ref ? ls.filter((p) => p.data >= ini2) : [];
  const semanas = FREQ_SEMANAL_DIVISOR === "semanas_com_lousa"
    ? Math.max(1, new Set(datas.filter((d) => d >= ini2 && d <= ref).map(segunda)).size) : FREQ_SEMANAL_DIVISOR;
  const f = {
    ref, habitual, ultimas, ativo: !!habitual && em2.some((p) => p.turma === habitual),
    aulas2sem: em2.length, mediaSemanal: em2.length ? em2.length / semanas : null,
    aulas30d: ref ? ls.filter((p) => p.data >= ini30).length : null, ini2, ini30,
  };
  porDia.set(k, f);
  return f;
}

// Melhor leitura de check-in: final > prévia, e a mais recente.
export function leituraCheckin(checkins, data, turma) {
  const ls = (checkins?.aulas || []).filter((a) => a.data === data && a.turma === turma);
  ls.sort((a, b) => (a.leitura === "final") - (b.leitura === "final") || String(a.lida_em || "").localeCompare(String(b.lida_em || "")));
  return ls[ls.length - 1] || null;
}

// { fonte: "final" | "previa" | "lousa" | "estimativa" | null, itens: [{aluno, …} | {semCadastro, nome}] }
export function montarTurma({ dados, checkins, nomes, data, turma, hoje = null, semCheckin = [] }) {
  const base = (dados.aulas || []).find((a) => a.data === data && a.turma === turma);
  const porId = Object.fromEntries((base?.alunos || []).map((e) => [e.aluno, e]));
  const existe = new Set((dados.alunos || []).map((a) => a.id));
  const lousa = hoje && data < hoje ? (base?.alunos || []).filter((e) => existe.has(e.aluno)) : [];
  if (lousa.length) return { fonte: "lousa", itens: lousa };
  const ck = leituraCheckin(checkins, data, turma);
  if (ck) {
    const ja = new Set();
    const itens = [];
    for (const x of ck.alunos || []) {
      const id = x.aluno && existe.has(x.aluno) ? x.aluno : casarNome(nomes, x.nome, turma);
      if (id && !ja.has(id)) { ja.add(id); itens.push({ ...(porId[id] || {}), aluno: id }); }
      else itens.push({ semCadastro: true, nome: x.nome }); // nunca some: perfil privado, sem cadastro ou nome repetido
    }
    return { fonte: ck.leitura === "final" ? "final" : "previa", itens };
  }
  if (!semCheckin.includes("estimativa")) return { fonte: null, itens: [] };
  const semana = new Date(data + "T12:00:00").getDay();
  if (semana === 0 || semana === 6) return { fonte: null, itens: [] }; // a turma habitual é a de segunda a sexta
  // Só quem tem esta turma como habitual (5 últimas aulas) e foi a ela nas últimas 2 semanas.
  const itens = (dados.alunos || []).filter((a) => !EXEMPLO.test(a.id) && ((f) => f.habitual === turma && f.ativo)(frequencia(dados, a.id, data))).map((a) => ({ aluno: a.id }));
  return { fonte: itens.length ? "estimativa" : null, itens };
}

// dias[data].fichas completo: as fichas de `dados` mais `presencas: [{turma, fonte}]` de cada aluno listado no dia.
export function fichasDoDia({ dados, checkins, nomes, data, turmas, hoje, semCheckin }) {
  const guardadas = (dados.dias || []).find((x) => x.data === data)?.fichas || {};
  const fichas = Object.fromEntries(Object.entries(guardadas).map(([id, f]) => [id, { ...f, presencas: [] }]));
  for (const turma of turmas) {
    const { fonte, itens } = montarTurma({ dados, checkins, nomes, data, turma, hoje, semCheckin });
    for (const e of itens) if (e.aluno) (fichas[e.aluno] ||= { presencas: [] }).presencas.push({ turma, fonte });
  }
  return fichas;
}
