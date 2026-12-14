module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Método não permitido." });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({
      error: "Chave GEMINI_API_KEY não configurada nas variáveis de ambiente da Vercel."
    });
  }

  try {
    const body = req.body || {};
    const modo = body.modo || "analisar_caderno";

    // =========================================================================
    // MODO 1: GERADOR DE QUESTÕES INÉDITAS PARA O ALUNO COPIAR NO CADERNO
    // =========================================================================
    if (modo === "gerar_questao") {
      const { materia = "fisica", nivel = "1em", topico = "Cinemática" } = body;
      const mapaNivel = {
        "1em": "1º Ano do Ensino Médio (BNCC)",
        "2em": "2º Ano do Ensino Médio (BNCC)",
        "3em": "3º Ano do Ensino Médio (BNCC)",
        "superior": "Início do Ensino Superior (Cálculo / Física Universitária Básica)"
      };
      const nomeMateria = materia === "matematica" ? "Matemática" : "Física";
      const nomeNivel = mapaNivel[nivel] || "Ensino Médio (BNCC)";

      const promptQuestao = `
Você é um professor de ${nomeMateria} elaborando uma questão didática inédita para o aluno copiar no caderno e tentar resolver sozinho.
- Disciplina: ${nomeMateria}
- Nível: ${nomeNivel}
- Tópico: ${topico}

REGRAS:
1. Crie um enunciado claro, contextualizado e com números bem escolhidos para resolver no caderno.
2. NUNCA inclua a resposta final nem a resolução pronta.
3. Use cifrões simples ($...$) para fórmulas, números com unidades e expressões matemáticas em LaTeX.
4. Responda ESTRITAMENTE em JSON válido:
{
  "titulo_questao": "Título curto do exercício",
  "enunciado": "Texto completo da questão com dados claros e LaTeX entre $...$",
  "formula_sugerida": "Fórmula principal em LaTeX puro SEM cifrões",
  "dica_inicial": "Uma orientação curta de por onde começar (ex: quais dados extrair ou qual unidade converter), sem dar conta pronta."
}
`;

      const respQ = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(apiKey.trim())}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: promptQuestao }] }],
            generationConfig: {
              temperature: 0.65,
              responseMimeType: "application/json"
            }
          })
        }
      );

      const textQ = await respQ.text();
      if (!textQ) {
        return res.status(502).json({ error: "Resposta vazia ao gerar questão." });
      }
      const dataQ = JSON.parse(textQ);
      if (!respQ.ok) {
        return res.status(respQ.status).json({ error: dataQ?.error?.message || "Erro na API do Gemini." });
      }
      const rawQ = dataQ?.candidates?.[0]?.content?.parts?.[0]?.text || "";
      const cleanQ = rawQ.replace(/^```json\s*/i, "").replace(/^```\s*/i, "").replace(/\s*```$/i, "").trim();
      const parsedQ = JSON.parse(cleanQ);
      return res.status(200).json(parsedQ);
    }

    // =========================================================================
    // MODO 2: TUTOR PASSO A PASSO DO CADERNO (ANTI-REPETIÇÃO E SEM COLA PRONTA)
    // =========================================================================
    const {
      imageBase64,
      mimeType,
      etapaAtual = 1,
      historicoPassos = [],
      duvidaAluno = "",
      materia = "auto",
      topicoSelecionado = "",
      questaoGeradaContexto = ""
    } = body;

    if (!imageBase64) {
      return res.status(400).json({ error: "Nenhuma imagem foi enviada." });
    }

    const contextoMateria =
      materia === "fisica"
        ? "Física (Ensino Médio BNCC ao início do Ensino Superior)"
        : materia === "matematica"
        ? "Matemática (Ensino Médio BNCC ao início do Ensino Superior)"
        : "Física ou Matemática (identifique automaticamente pela imagem, cobrindo da BNCC do Ensino Médio ao início do Ensino Superior)";

    const resumoHistorico =
      historicoPassos.length > 0
        ? historicoPassos
            .map(
              (h) =>
                `- Passo ${h.passo} (${h.titulo}): já foi explicado "${h.orientacao_dada}" e o aluno já acertou o desafio "${h.checkpoint_vencido}".`
            )
            .join("\n")
        : "Nenhum passo concluído ainda (este é o primeiro contato com a questão).";

    const systemPrompt = `
Você é o FísicaPasso, um monitor particular de Física e Matemática criado por um professor para guiar alunos passo a passo no caderno.
Domínio completo: BNCC do 1º ao 3º ano do Ensino Médio até o início do Ensino Superior (Limites, Derivadas, Integrais, Álgebra Linear, EDOs, Mecânica com Cálculo, Eletromagnetismo de Maxwell, Termodinâmica e Física Moderna).

REGRAS PEDAGÓGICAS INVIOLÁVEIS:
1. NUNCA entregue a resposta numérica ou algébrica final do exercício, mesmo que o aluno peça ou insista.
2. NUNCA REPITA UM PASSO ANTERIOR:
   - Leia com atenção o histórico de passos já concluídos abaixo.
   - É ESTRITAMENTE PROIBIDO repetir a mesma explicação, mesma verificação de unidade ou mesma pergunta de um passo que já está no histórico.
   - Cada novo passo (${etapaAtual}) DEVE avançar na sequência lógica da resolução:
     * Passo 1: Leitura dos dados, identificação da incógnita e verificação/conversão de unidades (ou apontar erro específico na linha escrita pelo aluno).
     * Passo 2: Escolha da equação/teorema adequado e isolamento algébrico da incógnita (sem substituir valores ainda).
     * Passo 3: Substituição correta dos valores na equação isolada, deixando apenas a conta aritmética final para o aluno executar no caderno.
     * Passo 4 (ou antes, se o problema for curto de 2 ou 3 passos): Encerramento! Marque status="concluido" e concluido=true, faça um checklist final do que o aluno deve conferir na última conta no caderno (sinal e unidade de medida) e parabenize-o.
   - Se o aluno JÁ escreveu a resposta final correta na foto do caderno, marque imediatamente status="concluido" e concluido=true.
3. Analise o que está escrito na imagem:
   - Se houver APENAS o enunciado (sem tentativa escrita à mão), marque status="folha_em_branco", liste os dados e no Passo 1 pergunte qual fórmula ou estratégia conecta essas grandezas.
   - Se houver contas manuscritas, verifique unidades (km/h -> m/s, cm -> m, g -> kg, min -> s, graus -> rad), sinais, regras de derivação/integração e álgebra. Aponte exatamente onde está certo ou onde há deslize.
4. Termine todo passo NÃO concluído com um checkpoint de 3 opções curtas (A, B, C) para destravar o próximo passo.
5. Use cifrões simples ($...$) para LaTeX dentro dos textos. No campo "formula_identificada", escreva apenas o LaTeX puro SEM cifrões.

CONTEXTO DA SESSÃO ATUAL:
- Disciplina: ${contextoMateria}
- Tópico selecionado: ${topicoSelecionado || "Identificar pela imagem"}
${questaoGeradaContexto ? `- Enunciado gerado pelo app que o aluno copiou: ${questaoGeradaContexto}` : ""}
- Etapa atual solicitada: Passo ${etapaAtual}
- Histórico de passos JÁ CONCLUÍDOS (NÃO REPITA ESTES):
${resumoHistorico}
- Dúvida específica do aluno neste passo: ${duvidaAluno ? duvidaAluno : "Nenhuma"}

Responda ESTRITAMENTE neste formato JSON:
{
  "materia_detectada": "Física | Matemática",
  "tema": "Ex: Física • Dinâmica ou Matemática • Função Quadrática",
  "formula_identificada": "F = m \\cdot a",
  "status": "caminho_certo | ajuste_necessario | folha_em_branco | concluido",
  "titulo_status": "Resumo curto de 2 a 4 palavras",
  "diagnostico": "Diagnóstico objetivo do caderno em 2 ou 3 frases, sem entregar a resposta final.",
  "dados": ["m = 4\\text{ kg}", "a = 2\\text{ m/s}^2"],
  "incognita": "F = ?",
  "total_passos_estimados": 3,
  "passo_numero": ${etapaAtual},
  "titulo_passo": "Título inédito da etapa ${etapaAtual}",
  "orientacao_passo": "Orientação nova e específica APENAS para o Passo ${etapaAtual}, avançando além dos passos anteriores sem dar o resultado final.",
  "checkpoint": {
    "pergunta": "Pergunta inédita de verificação para o Passo ${etapaAtual}",
    "opcoes": ["Opção A", "Opção B", "Opção C"],
    "indice_correto": 0,
    "feedback_acerto": "Confirmação curta do raciocínio.",
    "feedback_erro": "Dica objetiva sem revelar a alternativa correta."
  },
  "concluido": false
}
`;

    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(apiKey.trim())}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                { text: systemPrompt },
                {
                  inline_data: {
                    mime_type: mimeType || "image/jpeg",
                    data: imageBase64
                  }
                }
              ]
            }
          ],
          generationConfig: {
            temperature: 0.25,
            responseMimeType: "application/json"
          }
        })
      }
    );

    const responseBodyText = await response.text();
    if (!responseBodyText) {
      return res.status(502).json({
        error: `A API do Gemini retornou uma resposta vazia (HTTP ${response.status}).`
      });
    }

    let data;
    try {
      data = JSON.parse(responseBodyText);
    } catch (e) {
      return res.status(502).json({
        error: `Resposta inesperada da API (HTTP ${response.status}): ${responseBodyText.slice(0, 180)}`
      });
    }

    if (!response.ok) {
      return res.status(response.status).json({
        error: data?.error?.message || "Erro ao consultar a API do Gemini."
      });
    }

    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawText) {
      return res.status(502).json({ error: "A IA não retornou texto na análise. Tente fotografar mais de perto." });
    }

    const cleanedText = rawText
      .replace(/^```json\s*/i, "")
      .replace(/^```\s*/i, "")
      .replace(/\s*```$/i, "")
      .trim();

    let parsed;
    try {
      parsed = JSON.parse(cleanedText);
    } catch (e) {
      return res.status(502).json({
        error: "A IA devolveu um formato incompleto. Toque em 'Tentar novamente'."
      });
    }

    // Blindagem anti-loop e normalização de campos
    parsed.passo_numero = Number(etapaAtual) || 1;
    const totalEstimado = Math.min(5, Math.max(2, Number(parsed.total_passos_estimados) || 3));
    parsed.total_passos_estimados = totalEstimado;

    if (parsed.passo_numero >= 5 || parsed.status === "concluido") {
      parsed.concluido = true;
      parsed.status = "concluido";
    }

    if (parsed.checkpoint && Array.isArray(parsed.checkpoint.opcoes)) {
      const maxIdx = parsed.checkpoint.opcoes.length - 1;
      const idx = Number(parsed.checkpoint.indice_correto);
      parsed.checkpoint.indice_correto = Number.isFinite(idx) && idx >= 0 && idx <= maxIdx ? idx : 0;
    }

    return res.status(200).json(parsed);
  } catch (err) {
    return res.status(500).json({
      error: "Falha interna ao processar a imagem: " + err.message
    });
  }
};
