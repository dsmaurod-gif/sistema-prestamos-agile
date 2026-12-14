// Sondeo de Gemini para leer vouchers. La key se lee de GEMINI_API_KEY (nunca se imprime ni se guarda).
// Uso (PowerShell):
//   $env:GEMINI_API_KEY = Read-Host "key"
//   node scripts/local/probar-gemini.mjs ruta\voucher.jpg [modelo] [interactions|generate]
// Modelo por defecto: gemini-3.5-flash-lite. Formato por defecto: interactions (el de la documentación actual).
import { readFileSync } from 'node:fs';
import { extname } from 'node:path';

const key = process.env.GEMINI_API_KEY;
if (!key) { console.error('Falta la variable de entorno GEMINI_API_KEY.'); process.exit(1); }
const [, , archivo, modelo = 'gemini-3.5-flash-lite', formato = 'interactions'] = process.argv;
if (!archivo) { console.error('Uso: node probar-gemini.mjs <archivo> [modelo] [interactions|generate]'); process.exit(1); }

const MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.pdf': 'application/pdf' };
const mime = MIME[extname(archivo).toLowerCase()];
if (!mime) { console.error('Extensión no soportada.'); process.exit(1); }
const datos = readFileSync(archivo).toString('base64');

const instruccion = 'Eres un lector de comprobantes de pago peruanos (Yape, Plin, transferencias, depósitos en agente). ' +
  'Extrae SOLO lo que se ve en la imagen; si un dato no aparece, usa null. No inventes. ' +
  'Indica además si la imagen parece un comprobante de pago genuino o muestra señales de edición (fuentes distintas, alineación rara, recortes).';
const esquema = {
  type: 'object',
  properties: {
    es_comprobante: { type: 'boolean' },
    tipo: { type: 'string', description: 'yape | plin | transferencia | deposito_agente | otro' },
    banco: { type: ['string', 'null'] },
    monto: { type: ['number', 'null'] },
    moneda: { type: ['string', 'null'] },
    fecha: { type: ['string', 'null'], description: 'AAAA-MM-DD' },
    hora: { type: ['string', 'null'] },
    numero_operacion: { type: ['string', 'null'] },
    destinatario: { type: ['string', 'null'] },
    remitente: { type: ['string', 'null'] },
    senales_edicion: { type: 'array', items: { type: 'string' } },
    confianza: { type: 'number', description: '0 a 1' },
  },
  required: ['es_comprobante', 'tipo', 'monto', 'fecha', 'numero_operacion', 'destinatario', 'senales_edicion', 'confianza'],
};

let url, cuerpo;
const cabeceras = { 'x-goog-api-key': key, 'Content-Type': 'application/json' };
if (formato === 'generate') {
  url = `https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent`;
  cuerpo = {
    contents: [{ parts: [{ inline_data: { mime_type: mime, data: datos } }, { text: instruccion }] }],
    generationConfig: { responseMimeType: 'application/json', responseJsonSchema: esquema },
  };
} else {
  url = 'https://generativelanguage.googleapis.com/v1beta/interactions';
  cabeceras['Api-Revision'] = '2026-05-20';
  cuerpo = {
    model: modelo,
    input: [
      { type: 'text', text: instruccion },
      { type: 'image', data: datos, mime_type: mime },
    ],
    response_format: { type: 'text', mime_type: 'application/json', schema: esquema },
  };
}

const t0 = Date.now();
const r = await fetch(url, { method: 'POST', headers: cabeceras, body: JSON.stringify(cuerpo) });
const texto = await r.text();
console.log(`HTTP ${r.status} · ${Date.now() - t0} ms · formato ${formato} · modelo ${modelo}`);
try { console.log(JSON.stringify(JSON.parse(texto), null, 2).slice(0, 4000)); } catch { console.log(texto.slice(0, 2000)); }
