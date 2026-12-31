// Recebe o formulário da conversa e repassa ao Colmeia. O endereço de destino fica só no ambiente da Vercel.
// Nunca escreve no log o que a pessoa preencheu.
const LIMITE = { nome: 80, telefone: 24, empresa: 140, travou: 240, pagina: 200 };
const limpo = (v, n) => typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, n) : "";

module.exports = async (req, res) => {
  const fim = (codigo, ok) => { res.setHeader("Cache-Control", "no-store"); res.statusCode = codigo; res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify({ ok })); };
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return fim(405, false); }
  // só aceita envio feito pela própria página
  let origem = ""; try { origem = new URL(req.headers.origin || "").host; } catch (e) {}
  if (!origem || origem !== (req.headers["x-forwarded-host"] || req.headers.host)) return fim(403, false);
  if (Number(req.headers["content-length"] || 0) > 4000) return fim(413, false);
  let d; try { d = req.body; if (typeof d === "string") d = JSON.parse(d); } catch (e) { return fim(400, false); }
  if (!d || typeof d !== "object" || Array.isArray(d)) return fim(400, false);
  if (d.recado) return fim(400, false); // campo escondido: gente não vê, robô preenche
  const v = {}; for (const k in LIMITE) v[k] = limpo(d[k], LIMITE[k]);
  if (!v.nome || !v.empresa || !v.travou || !/^\+[1-9]\d{7,14}$/.test(v.telefone)) return fim(400, false);
  if (!process.env.COLMEIA_ENTRADA) { console.error("contato: falta o destino"); return fim(503, false); }
  const cabecalho = { "Content-Type": "application/json" };
  if (process.env.COLMEIA_CHAVE) cabecalho["X-Webhook-Secret"] = process.env.COLMEIA_CHAVE;
  try {
    const r = await fetch(process.env.COLMEIA_ENTRADA, { method: "POST", headers: cabecalho, body: JSON.stringify(v), redirect: "error", signal: AbortSignal.timeout(8000) });
    if (!r.ok) console.error("contato: o Colmeia respondeu", r.status);
    return fim(r.ok ? 200 : 502, r.ok);
  } catch (e) { console.error("contato: o Colmeia não respondeu", e && e.name); return fim(502, false); }
};
