// prospecteur-ia-v1 (11 déc. 2026) — l'IA du prospecteur passe par le serveur AdStack.
// Le prospecteur envoie exactement la requête qu'il envoyait à l'API Claude (system, messages, max_tokens, images en base64) ;
// elle est servie ici par Gemini, avec les identifiants Google du serveur, et la réponse repart dans la même forme
// (content[].text, usage.input_tokens / output_tokens, stop_reason). Le prospecteur n'a donc plus besoin d'aucune clé d'IA à lui.
// Branché dans serveur.js : route POST /prospector/ia, protégée par la clé du CRM (crmAdminOk), comme /prospector/leads-ads.
// Modèle : celui des petites tâches du serveur (MODELES.utilitaire, un Gemini Flash), ou PROSPECTEUR_MODELE sur Render pour en changer sans toucher au code.
// L'appel passe par le routeur de modèles du serveur (vertexRequest) : si un modèle est retiré du projet Google, il bascule seul sur le suivant.
const TAILLE_MAX = 14 * 1024 * 1024   // une requête avec quelques images de produit en base64

function versGemini(p, penser) {
  const parts = []
  const contenu = (p && Array.isArray(p.messages) && p.messages[0] && p.messages[0].content) || ''
  const blocs = Array.isArray(contenu) ? contenu : [{ type: 'text', text: String(contenu) }]
  for (const b of blocs) {
    if (!b) continue
    if (b.type === 'text' && b.text) parts.push({ text: String(b.text) })
    else if (b.type === 'image' && b.source && b.source.data) parts.push({ inlineData: { mimeType: b.source.media_type || 'image/jpeg', data: b.source.data } })
  }
  if (!parts.length) return null
  const max = Math.min(Math.max(parseInt(p.max_tokens, 10) || 1024, 1024), 16000)
  const corps = { contents: [{ role: 'user', parts }], generationConfig: { temperature: 0.2, maxOutputTokens: max } }
  if (p.system) corps.system_instruction = { parts: [{ text: String(p.system) }] }
  if (!penser) corps.generationConfig.thinkingConfig = { thinkingBudget: 0 }   // réponses courtes (une lettre, un nom) : pas de réflexion facturée
  return corps
}

function versClaude(data, modele) {
  const cand = data && data.candidates && data.candidates[0]
  const texte = ((cand && cand.content && cand.content.parts) || []).filter((x) => x && x.text && !x.thought).map((x) => x.text).join('')
  const u = (data && data.usageMetadata) || {}
  return {
    type: 'message', role: 'assistant', model: modele,
    content: [{ type: 'text', text: texte }],
    stop_reason: cand && cand.finishReason === 'MAX_TOKENS' ? 'max_tokens' : 'end_turn',
    usage: { input_tokens: u.promptTokenCount || 0, output_tokens: (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0) },
  }
}

function traiter(req, res, deps) {
  const rep = (code, o) => { if (res.headersSent) return; res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)) }
  const erreur = (code, message) => rep(code, { type: 'error', error: { type: code === 400 ? 'invalid_request_error' : 'api_error', message: String(message).slice(0, 300) } })
  let body = '', trop = false
  req.setEncoding('utf8')
  req.on('data', (c) => { if (trop) return; body += c; if (body.length > TAILLE_MAX) { trop = true; erreur(400, 'requête trop grosse') } })
  req.on('error', () => erreur(400, 'requête interrompue'))
  req.on('end', async () => {
    if (trop) return
    let p
    try { p = JSON.parse(body) } catch (e) { return erreur(400, 'JSON illisible') }
    if (!versGemini(p, true)) return erreur(400, 'contenu vide')
    const modele = process.env.PROSPECTEUR_MODELE || deps.modele || 'gemini-3-flash'
    try {
      const token = await deps.getToken()
      const data = await deps.vertexRequest(token, modele, versGemini(p, false), 140000, 'prospecteur')
      rep(200, versClaude(data, modele))
    } catch (e) {
      const s = e && e.statusCode
      // 429 et 5xx : le prospecteur patiente puis refait le même appel. Un refus d'accès côté Google part en 502 (ce n'est pas la clé du prospecteur qui est en cause).
      const code = (e && e.isRateLimit) ? 429 : (s === 400 ? 400 : (s >= 500 && s < 600 ? s : 502))
      console.log('   ⚠ [prospecteur-ia] ' + String((e && e.message) || e).slice(0, 200))
      erreur(code, (e && e.message) || 'erreur Gemini')
    }
  })
}

// Qui a le droit d'appeler : le prospecteur du serveur loué s'identifie avec le jeton qu'il a déjà (celui de son journal relié au CRM,
// table prospecteur_cloud_secret, lisible seulement avec la clé de service). Le jeton est gardé 10 min en mémoire.
let _jeton = { v: '', t: 0 }
async function jetonOk(req, sb) {
  const recu = String((req.headers && req.headers['x-api-key']) || '').trim()
  if (recu.length < 16 || !sb || !sb.url || !sb.cle) return false
  try {
    if (!_jeton.v || Date.now() - _jeton.t > 600000) {
      const r = await fetch(sb.url + '/rest/v1/prospecteur_cloud_secret?cle=eq.token&select=valeur', { headers: { apikey: sb.cle, Authorization: 'Bearer ' + sb.cle }, signal: AbortSignal.timeout(8000) })
      const j = r.ok ? await r.json() : []
      if (Array.isArray(j) && j[0] && j[0].valeur) _jeton = { v: String(j[0].valeur), t: Date.now() }
    }
  } catch (e) { console.log('   ⚠ [prospecteur-ia] jeton illisible : ' + e.message) }
  if (!_jeton.v || recu.length !== _jeton.v.length) return false
  return require('crypto').timingSafeEqual(Buffer.from(recu), Buffer.from(_jeton.v))
}

module.exports = { traiter, jetonOk, versGemini, versClaude }
