// Recebe o formulário da conversa e repassa ao Colmeia, em duas etapas:
//   1) contato: cria o lead na hora e devolve um passe para a segunda etapa
//   2) respostas: completa o mesmo card quando há chave da API; sem ela, ou se falhar, cria outro card do mesmo contato
// COLMEIA_ENTRADA (endereço) e COLMEIA_API (chave, opcional) ficam só no ambiente da Vercel. Nunca escreve no log o que a pessoa preencheu.
const { createHmac, timingSafeEqual } = require("crypto");
const LIMITE = { nome: 80, telefone: 24, email: 120, pagina: 200, passe: 160 };
// nomes fixos, um por linha no card, para os dados das respostas ficarem comparáveis. Várias respostas saem separadas por "; "
const RESPOSTAS = { precisa: ["Precisa agora", 320], travou: ["Onde o negócio travou", 320], empresa: ["Empresa", 140], nicho: ["Nicho", 80], tentou: ["O que já tentou na empresa", 360], decide: ["Quem decide na empresa", 60] };
const ANTIGA = ["travou", "empresa", "tentou", "decide"]; // página de antes, sem nicho nem "Precisa agora", que alguém ainda pode ter aberta
const DECIDE = ["Eu decido", "Decido com sócio ou família"];
const UUID = /^[0-9a-f-]{36}$/i, DIA = 864e5, API = "https://app.usecolmeia.com/api/v1/deals/";
const limpo = (v, n) => typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, n) : "";
const selo = t => createHmac("sha256", process.env.COLMEIA_ENTRADA).update("etapa2:" + t).digest("base64url");
const daPasse = (id, fone) => { const t = id + "." + (Date.now() + DIA).toString(36); return t + "." + selo(t + fone); };
const lePasse = (p, fone) => {
  const [id, ate, s] = String(p).split("."); if (!s) return "";
  const a = Buffer.from(s), b = Buffer.from(selo(id + "." + ate + fone));
  return a.length === b.length && timingSafeEqual(a, b) && parseInt(ate, 36) > Date.now() && (UUID.test(id) || id === "sem") ? id : "";
};
const nota = r => { const pede = r.precisa || r.nicho ? Object.keys(RESPOSTAS) : ANTIGA; return !Object.keys(r).length ? "novo" : pede.every(k => r[k]) && DECIDE.includes(r.decide) ? "quente" : "morno"; };

module.exports = async (req, res) => {
  const fim = (codigo, ok, mais) => { res.setHeader("Cache-Control", "no-store"); res.statusCode = codigo; res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify({ ok, ...mais })); };
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return fim(405, false); }
  // só aceita envio feito pela própria página
  let origem = ""; try { origem = new URL(req.headers.origin || "").host; } catch (e) {}
  if (!origem || origem !== (req.headers["x-forwarded-host"] || req.headers.host)) return fim(403, false);
  if (Number(req.headers["content-length"] || 0) > 6000) return fim(413, false);
  let d; try { d = req.body; if (typeof d === "string") d = JSON.parse(d); } catch (e) { return fim(400, false); }
  if (!d || typeof d !== "object" || Array.isArray(d)) return fim(400, false);
  if (d.recado) return fim(400, false); // campo escondido: gente não vê, robô preenche
  const v = {}; for (const k in LIMITE) v[k] = limpo(d[k], LIMITE[k]);
  if (!v.nome || !/^\+[1-9]\d{7,14}$/.test(v.telefone)) return fim(400, false);
  if (v.email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.email)) return fim(400, false);
  if (!process.env.COLMEIA_ENTRADA) { console.error("contato: falta o destino"); return fim(503, false); }

  const r = {}; let card = "";
  // na etapa 1 as respostas só vêm de quem ainda está com a versão antiga da página aberta
  const x = d.etapa !== 2 ? d : d.respostas && typeof d.respostas === "object" ? d.respostas : {};
  for (const k in RESPOSTAS) { const l = Array.isArray(x[k]) ? x[k].slice(0, 5).map(y => limpo(y, 220)).filter(Boolean).join("; ") : x[k], t = limpo(l, RESPOSTAS[k][1]).replace(/[\s.]+$/, ""); if (t) r[k] = t; }
  if (d.etapa === 2) {
    if (!Object.keys(r).length) return fim(400, false);
    card = lePasse(v.passe, v.telefone); if (!card) return fim(403, false);
  }
  const n = nota(r), titulo = `Site: ${v.nome} (${n})`;
  const resumo = [`Nota: ${n}.`, ...Object.keys(r).map(k => `${RESPOSTAS[k][0]}: ${r[k]}.`)].join("\n");

  const pede = async (url, metodo, cabecalho, corpo) => {
    try {
      const q = await fetch(url, { method: metodo, headers: { "Content-Type": "application/json", ...cabecalho }, body: JSON.stringify(corpo), redirect: "error", signal: AbortSignal.timeout(7000) });
      const j = await q.json().catch(() => null);
      if (q.ok && j && j.success === true) return j; // o Colmeia pode responder 200 sem ter gravado
      console.error("contato: o Colmeia não gravou", metodo, q.status);
    } catch (e) { console.error("contato: o Colmeia não respondeu", metodo, e && e.name); }
    return null;
  };
  if (UUID.test(card) && process.env.COLMEIA_API) {
    const j = await pede(API + card, "PUT", { Authorization: "Bearer " + process.env.COLMEIA_API }, { title: titulo, description: resumo, priority: n === "quente" ? "alta" : "media" });
    if (j) return fim(200, true);
  }
  const corpo = { nome: v.nome, telefone: v.telefone, titulo, resumo, pagina: v.pagina };
  if (v.email) corpo.email = v.email;
  if (r.empresa) corpo.empresa = r.empresa;
  const j = await pede(process.env.COLMEIA_ENTRADA, "POST", process.env.COLMEIA_CHAVE ? { "X-Webhook-Secret": process.env.COLMEIA_CHAVE } : {}, corpo);
  if (!j) return fim(502, false);
  return fim(200, true, card ? {} : { passe: daPasse(UUID.test(j.entity_id) ? j.entity_id : "sem", v.telefone) });
};
