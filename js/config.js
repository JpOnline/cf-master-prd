// Configuração do box (white label) e de onde o app busca os dados.
// Para outro box: troque BOX, os arquivos em marca/ e icones/ e o manifest.webmanifest.

export const BOX = {
  nome: "CrossFit Rio Preto",
  logo: "marca/logo.png",          // fundo claro: o app mostra numa moldura branca
};
export const PRODUTO = "CF Master"; // nome do app, mostrado só em segundo plano (rodapé e "sobre")

// Onde o app busca os arquivos criptografados. Caminhos relativos à página.
// No GitHub Pages os dois ficam na raiz do site publicado (cf-master-stg ou cf-master-prd).
export const URL_DADOS = "dados";
export const URL_CHECKINS = "checkins";

// Turmas mostradas na aba Aula. As outras só aparecem em STG (ou localhost) no modo DEV, nunca em PRD.
// Vazio = todas.
export const HORARIOS_VISIVEIS = ["06h", "07h"];

// O que mostrar numa turma sem check-in nem lousa: ["estimativa"] (turma habitual) ou vazio = turma sem alunos.
export const LISTA_SEM_CHECKIN = ["estimativa"];

// Com que frequência o app confere se os arquivos mudaram (com a tela aberta).
export const CONFERIR_DADOS_MIN = 5;
export const CONFERIR_CHECKINS_MIN = 1;   // perto do horário das aulas
export const JANELA_CHECKINS_MIN = 15;    // "perto" = de 15 min antes do início até o fim da aula

// Frequência (JP, 10/12/2026). A base é a lousa: as contas vão até a última data com lousa antes do dia.
// Turmas de segunda a sexta que contam para a turma habitual (as 5 últimas aulas nessas turmas).
export const TURMAS_DO_BOX = ["05h", "06h", "07h", "09h", "11h30", "16h30", "17h30", "18h30", "19h30"];
// Frequência média semanal = aulas das últimas 2 semanas ÷ FREQ_SEMANAL_DIVISOR.
// 2 = sempre por 2 (como no mockup aprovado); "semanas_com_lousa" = pelas semanas do período que têm lousa (mín. 1).
export const FREQ_SEMANAL_DIVISOR = 2;
