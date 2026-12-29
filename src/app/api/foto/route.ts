// Foto de referencia: un modelo con visión mira la foto y elige del catálogo el mueble, medidas y colores
// para replicarlo. El cálculo de cortes y precios lo sigue haciendo el motor, sin IA.

import Anthropic from "@anthropic-ai/sdk";
import { extraerJson, promptReferencia, validarPropuesta } from "@/lib/referencia";

const PEDIDO = "Replica este mueble.";

export const runtime = "nodejs";
export const maxDuration = 45;

export async function POST(req: Request) {
  const clave = process.env.OPENROUTER_API_KEY;
  if (!clave && !process.env.ANTHROPIC_API_KEY) return Response.json({ error: "La lectura de fotos no está configurada todavía." }, { status: 503 });

  let cuerpo: { imagen?: unknown; nota?: unknown };
  try {
    cuerpo = await req.json();
  } catch {
    return Response.json({ error: "No llegó la foto." }, { status: 400 });
  }
  const imagen = typeof cuerpo.imagen === "string" ? cuerpo.imagen : "";
  if (!/^data:image\/(jpeg|png|webp);base64,/.test(imagen)) return Response.json({ error: "No llegó la foto." }, { status: 400 });
  if (imagen.length > 3_000_000) return Response.json({ error: "La foto es muy pesada." }, { status: 413 });
  const nota = typeof cuerpo.nota === "string" ? cuerpo.nota.trim().slice(0, 400) : "";

  try {
    const pedido = nota ? `Nota del carpintero: ${nota}` : PEDIDO;
    const texto = process.env.ANTHROPIC_API_KEY ? await conClaude(imagen, pedido) : await conOpenRouter(clave!, imagen, pedido);
    const crudo = extraerJson(texto);
    const propuesta = validarPropuesta(crudo);
    if (!propuesta) {
      const motivo = crudo && typeof crudo === "object" && typeof (crudo as { explicacion?: unknown }).explicacion === "string" ? (crudo as { explicacion: string }).explicacion : "";
      return Response.json({ error: `No encontré un mueble que replicar en la foto.${motivo ? ` (${motivo.slice(0, 200)})` : ""}` }, { status: 422 });
    }
    return Response.json({ propuesta });
  } catch (e) {
    console.error("Error foto de referencia", (e as Error).message.slice(0, 500));
    return Response.json({ error: "No se pudo leer la foto. Intenta de nuevo." }, { status: 502 });
  }
}

/** Claude Haiku 5.5 con los créditos de la API de Anthropic (el modelo más barato con visión). CLAUDE_MODEL lo cambia. */
async function conClaude(imagen: string, pedido: string): Promise<string> {
  const [, tipo, datos] = /^data:(image\/(?:jpeg|png|webp));base64,([\s\S]*)$/.exec(imagen) ?? [];
  const r = await new Anthropic().messages.create({
    model: process.env.CLAUDE_MODEL || "claude-haiku-5-5",
    max_tokens: 3000,
    output_config: { effort: "low" },
    system: promptReferencia(),
    messages: [{ role: "user", content: [
      { type: "image", source: { type: "base64", media_type: tipo as "image/jpeg" | "image/png" | "image/webp", data: datos } },
      { type: "text", text: `${pedido}\nResponde solo con el JSON.` },
    ] }],
  });
  if (r.stop_reason === "refusal") throw new Error("Claude no quiso leer la foto");
  return r.content.map((b) => (b.type === "text" ? b.text : "")).join("");
}

async function conOpenRouter(clave: string, imagen: string, pedido: string): Promise<string> {
    const r = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${clave}`, "Content-Type": "application/json", "X-Title": "INNER Muebles" },
      body: JSON.stringify({
        model: process.env.OPENROUTER_VISION_MODEL || "google/gemini-2.5-flash",
        temperature: 0.2,
        max_tokens: 1200,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: promptReferencia() },
          {
            role: "user",
            content: [
              { type: "text", text: pedido },
              { type: "image_url", image_url: { url: imagen } },
            ],
          },
        ],
      }),
    });
    if (!r.ok) throw new Error(`OpenRouter ${r.status}: ${(await r.text().catch(() => "")).slice(0, 300)}`);
    const datos = (await r.json()) as { choices?: { message?: { content?: string | { text?: string }[] } }[]; error?: { message?: string } };
    if (datos.error) throw new Error(`OpenRouter: ${datos.error.message}`);
    const c = datos.choices?.[0]?.message?.content;
    return typeof c === "string" ? c : (c ?? []).map((x) => x.text ?? "").join("");
}
