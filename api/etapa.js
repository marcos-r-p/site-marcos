// A Vera avisa que a pessoa respondeu no WhatsApp, e o card dela anda no funil Comercial do Colmeia. Só isso:
//   só para a frente (Novo > Contato Feito > Qualificado); Proposta, Ganho e Perdido ficam na mão do Marcos.
// A chave da API continua só na Vercel (COLMEIA_API). A Vera assina o pedido com o endereço da entrada (COLMEIA_ENTRADA), que os dois já têm.
// Nunca devolve nem registra nome, telefone ou o que está no card.
const { createHmac, timingSafeEqual } = require("crypto");
const PROJETO = "21eb3525-5477-4aee-894f-b65d198d8d18", FUNIL = "a6b00eb4-a707-4c5c-9da7-4ae3504e6975";
const API = "https://app.usecolmeia.com/api/v1", ORDEM = ["novo", "contato", "qualificado"];
const so = v => String(v ?? "").replace(/\D/g, "");
// Celular brasileiro com e sem o 9 é o mesmo número.
const base = v => { let d = so(v); if (d.length >= 12 && d.startsWith("55")) d = d.slice(2); return d.length === 11 && d[2] === "9" ? d.slice(0, 2) + d.slice(3) : d; };

module.exports = async (req, res) => {
  const fim = (codigo, corpo) => { res.setHeader("Cache-Control", "no-store"); res.statusCode = codigo; res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(corpo)); };
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return fim(405, { ok: false }); }
  if (!process.env.COLMEIA_ENTRADA || !process.env.COLMEIA_API) { console.error("etapa: falta a ligação com o Colmeia"); return fim(503, { ok: false }); }
  if (Number(req.headers["content-length"] || 0) > 1000) return fim(413, { ok: false });
  let d; try { d = req.body; if (typeof d === "string") d = JSON.parse(d); } catch (e) { return fim(400, { ok: false }); }
  if (!d || typeof d !== "object" || typeof d.pedido !== "string" || typeof d.selo !== "string") return fim(400, { ok: false });
  const a = Buffer.from(d.selo), b = Buffer.from(createHmac("sha256", process.env.COLMEIA_ENTRADA.trim()).update("etapa:" + d.pedido).digest("base64url"));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return fim(403, { ok: false });
  let p; try { p = JSON.parse(d.pedido); } catch (e) { return fim(400, { ok: false }); }
  if (!(Math.abs(Date.now() - p.quando) < 6e5)) return fim(403, { ok: false }); // pedido velho não vale de novo
  const telefones = [...new Set((Array.isArray(p.telefones) ? p.telefones : []).slice(0, 2).map(base))].filter(t => t.length >= 8 && t.length <= 15);
  if (!telefones.length || !["contato", "qualificado"].includes(p.fase)) return fim(400, { ok: false });

  const pede = async (caminho, metodo = "GET", corpo) => {
    const r = await fetch(API + caminho, { method: metodo, headers: { Authorization: "Bearer " + process.env.COLMEIA_API, ...(corpo ? { "Content-Type": "application/json" } : {}) }, body: corpo && JSON.stringify(corpo), redirect: "error", signal: AbortSignal.timeout(6000) });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j || j.success !== true) throw new Error(metodo + " " + r.status + " " + String((j && j.error && j.error.code) || "").replace(/\W/g, ""));
    return j.data;
  };
  try {
    // O mesmo telefone pode ter mais de um contato, e o contato mais de um card: vale o card aberto mais novo.
    const pessoas = new Set();
    for (const t of telefones) for (const x of (await pede(`/projects/${PROJETO}/leads?limit=100&search=${t.slice(-8)}`)) || []) if (telefones.includes(base(x.phone))) pessoas.add(x.id);
    const cards = (await Promise.all([...pessoas].slice(0, 5).map(id => pede(`/deals?project_id=${PROJETO}&pipeline_id=${FUNIL}&lead_id=${id}&status=ativo&limit=100`)))).flat()
      .filter(c => c && c.status === "ativo" && !c.is_customer && c.pipeline_id === FUNIL).sort((x, y) => String(y.created_at).localeCompare(String(x.created_at)));
    const card = cards[0]; if (!card) return fim(200, { ok: true, card: false });
    const de = ORDEM.indexOf(card.phase), para = ORDEM.indexOf(p.fase);
    if (de < 0 || de >= para) return fim(200, { ok: true, card: true, fase: card.phase, mudou: false }); // já está lá ou adiante
    if (p.olhar === true) return fim(200, { ok: true, card: true, fase: card.phase, mudou: false, iria: p.fase }); // conferência: diz o que faria e não mexe
    await pede("/deals/" + card.id + `?project_id=${PROJETO}`, "PUT", { phase: p.fase });
    return fim(200, { ok: true, card: true, fase: p.fase, mudou: true });
  } catch (e) { console.error("etapa: o Colmeia não respondeu como devia", e && e.name, e && e.name === "Error" ? e.message : ""); return fim(502, { ok: false }); }
};
