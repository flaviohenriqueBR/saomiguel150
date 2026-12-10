/* São Miguel 150+ | respostas do Bate-bola da memória (Cloudflare Pages Functions)
   Mesmo funcionamento da versão do Vercel (api/batebola.js), no mesmo banco Upstash.
   Variáveis em Settings > Variables and Secrets: as do banco (iguais às das curtidas)
   e BATEBOLA_SENHA (senha da página moderar.html).

   GET  /api/batebola?q=id1,id2        -> { id: { total, respostas: [{ id, t }] } }
   POST /api/batebola { respostas: [{ q, pergunta, texto }] } -> { ok, guardadas }
   Moderação, com a senha no cabeçalho "x-senha":
   GET  /api/batebola?moderar=1        -> { perguntas: [...] }
   POST /api/batebola { acao: "ocultar" | "mostrar", id } */

function credenciais(env) {
  let url = env.UPSTASH_REDIS_REST_URL || env.KV_REST_API_URL;
  let token = env.UPSTASH_REDIS_REST_TOKEN || env.KV_REST_API_TOKEN;
  if (!url || !token) {
    const chave = Object.keys(env).find((k) => /(KV_REST_API_URL|REDIS_REST_URL)$/.test(k));
    if (chave) { url = env[chave]; token = env[chave.replace(/URL$/, 'TOKEN')]; }
  }
  return url && token ? { url: String(url).replace(/\/$/, ''), token } : null;
}
async function redis(c, comandos) {
  const r = await fetch(c.url + '/pipeline', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + c.token, 'Content-Type': 'application/json' },
    body: JSON.stringify(comandos)
  });
  if (!r.ok) throw new Error('redis ' + r.status);
  return (await r.json()).map((x) => x.result);
}
async function sha256(texto) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(texto));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
}
function aleatorio() {
  return [...crypto.getRandomValues(new Uint8Array(6))].map((x) => x.toString(16).padStart(2, '0')).join('');
}
function json(dados, status) {
  return new Response(JSON.stringify(dados), {
    status: status || 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
  });
}

const ID_PERGUNTA = /^q[a-z0-9]{3,16}$/;
const MAX_LISTA = 1000;
const MOSTRAR = 20;

function norm(t) { return String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase(); }
const PALAVROES = ['porra', 'caralho', 'krl', 'merda', 'bosta', 'puta', 'puto', 'putaria', 'buceta', 'boceta',
  'cacete', 'foder', 'fode', 'fodase', 'foda-se', 'fdp', 'pqp', 'vsf', 'tnc', 'viado', 'cu', 'cuzao', 'arrombado',
  'arrombada', 'corno', 'otario', 'vagabundo', 'vagabunda', 'piranha', 'rapariga', 'babaca', 'idiota', 'imbecil'];
function temPalavrao(t) { return norm(t).split(/[^a-z0-9-]+/).some((p) => PALAVROES.indexOf(p) >= 0); }
async function senhaOk(request, env) {
  const senha = env.BATEBOLA_SENHA || '';
  const enviada = request.headers.get('x-senha') || '';
  if (!senha || !enviada) return false;
  const a = await sha256(senha), b = await sha256(enviada);
  let dif = 0;
  for (let i = 0; i < a.length; i++) dif |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return dif === 0;
}
function lerItem(txt) { try { return JSON.parse(txt); } catch (e) { return null; } }

export async function onRequest({ request, env }) {
  const c = credenciais(env);
  if (!c) return json({ erro: 'banco não conectado' }, 503);
  const query = new URL(request.url).searchParams;

  try {
    /* ---------- Moderação ---------- */
    if (request.method === 'GET' && query.get('moderar')) {
      if (!env.BATEBOLA_SENHA) return json({ erro: 'Defina a variável BATEBOLA_SENHA no Cloudflare.' }, 403);
      if (!(await senhaOk(request, env))) return json({ erro: 'Senha incorreta.' }, 401);
      const [mapa, ocultas] = await redis(c, [['HGETALL', 'bbq'], ['SMEMBERS', 'bb:ocultas']]);
      const ids = [], textos = {};
      for (let i = 0; i + 1 < (mapa || []).length; i += 2) { ids.push(mapa[i]); textos[mapa[i]] = mapa[i + 1]; }
      const listas = ids.length ? await redis(c, ids.map((q) => ['LRANGE', 'bb:' + q, 0, MAX_LISTA - 1])) : [];
      const esc = new Set(ocultas || []);
      const perguntas = ids.map((q, i) => ({
        q, pergunta: textos[q],
        respostas: (listas[i] || []).map(lerItem).filter(Boolean).map((r) => ({ id: r.id, t: r.t, d: r.d, oculta: esc.has(r.id) }))
      }));
      return json({ perguntas });
    }

    if (request.method === 'POST') {
      let corpo = {};
      try { corpo = await request.json(); } catch (e) { corpo = {}; }
      corpo = corpo || {};

      if (corpo.acao === 'ocultar' || corpo.acao === 'mostrar') {
        if (!(await senhaOk(request, env))) return json({ erro: 'Senha incorreta.' }, 401);
        const id = String(corpo.id || '');
        if (!/^[a-z0-9]{6,20}$/.test(id)) return json({ erro: 'id inválido' }, 400);
        await redis(c, [[corpo.acao === 'ocultar' ? 'SADD' : 'SREM', 'bb:ocultas', id]]);
        return json({ ok: true });
      }

      /* ---------- Novas respostas do jogo ---------- */
      const lista = Array.isArray(corpo.respostas) ? corpo.respostas.slice(0, 12) : [];
      const validas = lista.map((r) => ({
        q: String((r && r.q) || ''),
        pergunta: String((r && r.pergunta) || '').trim().slice(0, 220),
        texto: String((r && r.texto) || '').replace(/\s+/g, ' ').trim().slice(0, 300)
      })).filter((r) => ID_PERGUNTA.test(r.q) && r.pergunta && r.texto.length >= 2);
      if (!validas.length) return json({ erro: 'nada para guardar' }, 400);

      const ip = request.headers.get('cf-connecting-ip') || '';
      const quem = (await sha256(ip + '|' + (request.headers.get('user-agent') || '') + '|sm150bb')).slice(0, 24);
      const [usadas] = await redis(c, [['INCRBY', 'bbrl:' + quem, validas.length], ['EXPIRE', 'bbrl:' + quem, 3600]]);
      if (Number(usadas) > 60) return json({ erro: 'muitas respostas, tente mais tarde' }, 429);

      const comandos = [], guardadas = [];
      validas.forEach((r) => {
        const id = aleatorio();
        comandos.push(['HSET', 'bbq', r.q, r.pergunta]);
        comandos.push(['LPUSH', 'bb:' + r.q, JSON.stringify({ id, t: r.texto, d: Date.now() })]);
        comandos.push(['LTRIM', 'bb:' + r.q, 0, MAX_LISTA - 1]);
        if (temPalavrao(r.texto)) comandos.push(['SADD', 'bb:ocultas', id]);
        guardadas.push({ q: r.q, id });
      });
      await redis(c, comandos);
      return json({ ok: true, guardadas });
    }

    /* ---------- Respostas de outras pessoas ---------- */
    if (request.method === 'GET') {
      const ids = String(query.get('q') || '').split(',').map((s) => s.trim()).filter((s) => ID_PERGUNTA.test(s)).slice(0, 12);
      if (!ids.length) return json({});
      const comandos = [['SMEMBERS', 'bb:ocultas']];
      ids.forEach((q) => { comandos.push(['LRANGE', 'bb:' + q, 0, 79]); comandos.push(['LLEN', 'bb:' + q]); });
      const r = await redis(c, comandos);
      const ocultas = new Set(r[0] || []);
      const saida = {};
      ids.forEach((q, i) => {
        const itens = (r[1 + i * 2] || []).map(lerItem).filter((x) => x && !ocultas.has(x.id));
        saida[q] = { total: Math.max(0, Number(r[2 + i * 2]) || 0), respostas: itens.slice(0, MOSTRAR).map((x) => ({ id: x.id, t: x.t })) };
      });
      return json(saida);
    }

    return new Response(JSON.stringify({ erro: 'método não aceito' }), { status: 405, headers: { Allow: 'GET, POST' } });
  } catch (e) {
    return json({ erro: 'falha ao falar com o banco' }, 500);
  }
}
