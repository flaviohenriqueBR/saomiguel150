/* São Miguel 150+ | curtidas das lembranças (Cloudflare Pages Functions)
   Mesmo funcionamento da versão do Vercel (api/curtidas.js), usando o banco
   Upstash Redis. As variáveis ficam em Settings > Variables and Secrets:
   UPSTASH_REDIS_REST_URL e UPSTASH_REDIS_REST_TOKEN (ou KV_REST_API_URL e KV_REST_API_TOKEN).

   GET  /api/curtidas              -> { "<id>": total, ... }
   POST /api/curtidas {id, curtir} -> { id, total } */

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
function json(dados, status) {
  return new Response(JSON.stringify(dados), {
    status: status || 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
  });
}

export async function onRequest({ request, env }) {
  const c = credenciais(env);
  if (!c) return json({ erro: 'banco não conectado' }, 503);

  try {
    if (request.method === 'GET') {
      const [lista] = await redis(c, [['HGETALL', 'curtidas']]);
      const totais = {};
      for (let i = 0; i + 1 < (lista || []).length; i += 2) totais[lista[i]] = Math.max(0, Number(lista[i + 1]) || 0);
      return json(totais);
    }

    if (request.method === 'POST') {
      let corpo = {};
      try { corpo = await request.json(); } catch (e) { corpo = {}; }
      const id = String((corpo && corpo.id) || '');
      const curtir = !(corpo && corpo.curtir === false);
      if (!/^[A-Za-z0-9-]{4,64}$/.test(id)) return json({ erro: 'id inválido' }, 400);

      const ip = request.headers.get('cf-connecting-ip') || '';
      const quem = (await sha256(ip + '|' + (request.headers.get('user-agent') || '') + '|sm150')).slice(0, 24);

      const [mudou] = await redis(c, [[curtir ? 'SADD' : 'SREM', 'curtiu:' + id, quem]]);
      const [total] = mudou
        ? await redis(c, [['HINCRBY', 'curtidas', id, curtir ? 1 : -1]])
        : await redis(c, [['HGET', 'curtidas', id]]);
      return json({ id, total: Math.max(0, Number(total) || 0) });
    }

    return new Response(JSON.stringify({ erro: 'método não aceito' }), { status: 405, headers: { Allow: 'GET, POST' } });
  } catch (e) {
    return json({ erro: 'falha ao falar com o banco' }, 500);
  }
}
