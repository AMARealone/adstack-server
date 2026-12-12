// ava-claude-v1 (12 déc. 2026) : Ava (page de vente et AdBoard) répond avec Claude quand ANTHROPIC_API_KEY
// est présente sur le serveur. Gemini reste le secours : si Claude échoue, la route appelle Vertex comme avant.
// Reçoit exactement ce que les routes préparaient pour Gemini (prompt système + contents) et rend le texte.
const MODELE = process.env.AVA_MODELE_CLAUDE || 'claude-haiku-5-5';

// contents Gemini ({ role: 'user'|'model', parts:[{text}] }) -> messages Anthropic, qui doivent alterner
// et commencer par l'utilisateur.
function versMessages(contents) {
  const out = [];
  for (const c of contents || []) {
    const role = c.role === 'model' || c.role === 'assistant' ? 'assistant' : 'user';
    const text = (c.parts || []).map((p) => p.text || '').join('\n').trim();
    if (!text) continue;
    if (out.length && out[out.length - 1].role === role) out[out.length - 1].content += '\n\n' + text;
    else out.push({ role, content: text });
  }
  while (out.length && out[0].role !== 'user') out.shift();
  return out;
}

async function repondre({ system, contents, cle, maxTokens = 900, timeoutMs = 25000 }) {
  const messages = versMessages(contents);
  if (!messages.length) throw new Error('aucun message');
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': cle, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: MODELE, max_tokens: maxTokens, system, messages }), // pas de temperature : refusée par les modèles récents
      signal: ctrl.signal,
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`HTTP ${r.status} ${JSON.stringify(data).slice(0, 200)}`);
    const text = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
    if (!text) throw new Error('réponse vide');
    return text;
  } finally {
    clearTimeout(t);
  }
}

module.exports = { repondre, versMessages, MODELE };
