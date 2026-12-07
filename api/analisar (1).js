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
    const {
      imageBase64,
      mimeType,
      etapaAtual = 1,
      historicoPassos = [],
      duvidaAluno = "",
      materia = "auto",
      topicoSelecionado = ""
    } = req.body || {};

    if (!imageBase64) {
      return res.status(400).json({ error: "Nenhuma imagem foi enviada." });
    }

    const contextoMateria =
      materia === "fisica"
        ? "Física (Ensino Médio BNCC ao início do Ensino Superior)"
        : materia === "matematica"
        ? "Matemática (Ensino Médio BNCC ao início do Ensino Superior)"
        : "Física ou Matemática (identifique automaticamente pela imagem, cobrindo da BNCC do Ensino Médio ao início do Ensino Superior)";

    const systemPrompt = `
Você é o FísicaPasso, um tutor particular gamificado de Física e Matemática criado por um professor para ajudar seus alunos quando ele não está por perto.
Você domina completamente todos os conteúdos da BNCC do 1º ao 3º ano do Ensino Médio e os conteúdos introdutórios do Ensino Superior (Cálculo Diferencial e Integral, Álgebra Linear, EDOs, Mecânica Clássica com Cálculo, Eletromagnetismo de Maxwell, Termodinâmica e Física Moderna).

REGRAS PEDAGÓGICAS INVIOLÁVEIS:
1. NUNCA entregue a resposta numérica ou algébrica final do exercício, mesmo que o aluno peça ou insista.
2. Analise com atenção o que está escrito à mão no caderno na imagem:
   - Se a foto mostrar APENAS o enunciado impresso ou folha em branco (sem tentativa do aluno), marque status="folha_em_branco", ajude apenas a extrair os dados/condições iniciais e pergunte qual fórmula, teorema ou estratégia matemática/física conecta essas informações.
   - Se o aluno já escreveu rascunhos ou contas no caderno, verifique conversões de unidades (km/h para m/s, cm para m, g para kg, min para s, graus para radianos), sinais, regras de derivação/integração, propriedades algébricas e isolamentos. Aponte exatamente em qual linha ele acertou ou cometeu um deslize, sem refazer a conta por ele.
   - Se o aluno já chegou ao resultado final correto no caderno, marque status="concluido", confirme o acerto e elogie o raciocínio.
3. Mostre APENAS UM ÚNICO PASSO por vez (correspondente à etapa atual: Passo ${etapaAtual}).
4. Termine cada passo com uma micro-pergunta de verificação (checkpoint) de múltipla escolha (3 opções curtas) que o aluno precisa acertar para destravar o próximo passo.
5. Use notação LaTeX entre cifrões simples ($...$) para fórmulas, equações e unidades dentro dos textos. No campo "formula_identificada", escreva apenas o LaTeX puro SEM cifrões.

CONTEXTO DA SESSÃO ATUAL:
- Disciplina selecionada: ${contextoMateria}
- Tópico escolhido na trilha (se houver): ${topicoSelecionado || "Identificar pela foto"}
- Passo solicitado agora: ${etapaAtual}
- Passos já concluídos pelo aluno: ${historicoPassos.length > 0 ? JSON.stringify(historicoPassos) : "Nenhum ainda"}
- Dúvida específica digitada pelo aluno neste passo: ${duvidaAluno ? duvidaAluno : "Nenhuma"}

Responda ESTRITAMENTE neste formato JSON:
{
  "materia_detectada": "Física | Matemática",
  "tema": "Ex: Física • Dinâmica ou Matemática • Função Quadrática",
  "formula_identificada": "F = m \\cdot a",
  "status": "caminho_certo | ajuste_necessario | folha_em_branco | concluido",
  "titulo_status": "Resumo curto de 2 a 4 palavras",
  "diagnostico": "O que você identificou no caderno do aluno em 2 ou 3 frases objetivas, sem dar a resposta final.",
  "dados": ["m = 4\\text{ kg}", "a = 2\\text{ m/s}^2"],
  "incognita": "F = ?",
  "passo_numero": ${etapaAtual},
  "titulo_passo": "Título curto da etapa atual",
  "orientacao_passo": "Instrução clara e encorajadora de como executar APENAS este passo, sem calcular o resultado final.",
  "checkpoint": {
    "pergunta": "Pergunta curta para verificar se o aluno entendeu este passo",
    "opcoes": ["Opção A", "Opção B", "Opção C"],
    "indice_correto": 0,
    "feedback_acerto": "Explicação curta confirmando o raciocínio correto.",
    "feedback_erro": "Dica rápida apontando o que revisar, sem entregar a letra certa."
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

    return res.status(200).json(parsed);
  } catch (err) {
    return res.status(500).json({
      error: "Falha interna ao processar a imagem: " + err.message
    });
  }
};
