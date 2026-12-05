// leashgate-v1 (4 déc. 2026) — Leashgate devant chaque appel IA et chaque action risquée.
// 1. Appels de modèles (Vertex AI) : même chemin Google, mais l'adresse devient la passerelle Leashgate.
//    Le jeton Google (compte de service) part tel quel ; la clé Leashgate et le nom de l'agent voyagent en EN-TÊTES
//    (x-leash-key / x-leash-agent), jamais dans l'adresse : une adresse finit souvent dans un journal, un en-tête non.
// 2. Actions risquées hors modèle (vidéo Veo, audio ElevenLabs, jobs Cloud Run payants, emails en masse, suppressions,
//    bot d'appel) : POST /v1/actions/check avant de lancer. L'action ne part que sur « allow ».
// Sans LEASHGATE_API_KEY, tout marche comme avant (adresses Google directes, actions non vérifiées, une ligne au journal).
'use strict'

const GW = 'gw.leashgate.com'
const cle = () => String(process.env.LEASHGATE_API_KEY || '').trim()
const actif = () => !!cle()
const nomAgent = (a) => String(a || 'adstack').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'adstack'

// ── Vertex AI : { hostname, path, url, headers } à utiliser à la place de l'hôte Google ──
function vertex(hoteGoogle, chemin, agent) {
  if (!actif()) return { hostname: hoteGoogle, path: chemin, url: `https://${hoteGoogle}${chemin}`, headers: {} }
  const p = '/p/vertex' + chemin
  return { hostname: GW, path: p, url: `https://${GW}${p}`, headers: { 'x-leash-key': cle(), 'x-leash-agent': nomAgent(agent) } }
}

// Erreur propre à Leashgate (budget atteint, agent en quarantaine, boucle) : ne JAMAIS réessayer ni changer de modèle.
const CODES = /budget_exceeded|agent_quarantined|loop_detected|invalid_key|upstream_missing/
function erreurPasserelle(statut, corps) {
  if (!actif()) return null
  const e = corps && corps.error
  const code = (typeof e === 'string' ? e : (e && (e.code || e.type || e.status))) || (corps && corps.code) || ''
  if (!CODES.test(String(code))) return null
  const err = new Error(`Leashgate a refusé l'appel (${code}${e && e.message ? ' : ' + e.message : ''})`)
  err.leashgate = true; err.statusCode = statut; err.code = String(code); err.isRateLimit = false
  return err
}

// ── Action risquée : vérifie, puis renvoie la réponse si « allow », sinon lance une erreur (jamais de réessai) ──
async function verifier(agent, action, params) {
  if (!actif()) { console.log(`[leashgate] LEASHGATE_API_KEY absente : « ${action} » part sans vérification`); return { decision: 'allow', non_verifie: true } }
  const corps = { agent: nomAgent(agent), action: String(action), params: params || {} }
  let r, j
  try {
    r = await fetch(`https://${GW}/v1/actions/check`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${cle()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(corps),
      signal: AbortSignal.timeout(15000)
    })
    j = await r.json().catch(() => ({}))
  } catch (e) {
    // Passerelle injoignable : on ne lance PAS l'action (elle coûte de l'argent ou ne se rattrape pas).
    const err = new Error(`Leashgate injoignable (${e.message}) : « ${action} » non lancée`); err.leashgate = true; err.decision = 'injoignable'; throw err
  }
  const decision = String(j.decision || '')
  if (r.ok && decision === 'allow') return j
  const err = new Error(
    decision === 'approval_required' ? `« ${action} » attend une approbation Leashgate (approval_id ${j.approval_id || '?'})`
      : decision ? `« ${action} » refusée par Leashgate (${decision}${j.rule ? ', règle ' + j.rule : ''}${j.reason ? ' : ' + j.reason : ''})`
        : `Leashgate a répondu HTTP ${r.status} pour « ${action} » (${(j.error && (j.error.code || j.error)) || 'sans détail'})`)
  err.leashgate = true; err.decision = decision || 'erreur'; err.approvalId = j.approval_id || null; err.statusCode = r.status
  console.log('[leashgate] ' + err.message)
  throw err
}

module.exports = { actif, nomAgent, vertex, erreurPasserelle, verifier }
