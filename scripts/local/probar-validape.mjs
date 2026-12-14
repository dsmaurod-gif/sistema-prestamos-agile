// Sondeo de ValidAPE: la documentación pública no trae el esquema de respuesta ni la lista de modelKey.
// Uso (PowerShell):
//   $env:VALIDAPE_API_KEY = Read-Host "key"      # no queda en el historial ni en el repo
//   node scripts/local/probar-validape.mjs modelos
//   node scripts/local/probar-validape.mjs validar ruta\voucher.png yape 158.16 [configId]
// Imprime la respuesta tal cual (sin la key) para poder escribir la integración con datos reales.
import { readFileSync } from 'node:fs';

const key = process.env.VALIDAPE_API_KEY;
if (!key) {
  console.error('Falta la variable de entorno VALIDAPE_API_KEY.');
  process.exit(1);
}
const BASE = 'https://apivalidape.com/api/v1/voucher';
const [, , orden, archivo, modelo, monto, configId] = process.argv;

async function llamar(url, opciones = {}) {
  const r = await fetch(url, { ...opciones, headers: { 'X-API-Key': key, 'Content-Type': 'application/json' } });
  const texto = await r.text();
  console.log(`HTTP ${r.status}`);
  try { console.log(JSON.stringify(JSON.parse(texto), null, 2)); } catch { console.log(texto.slice(0, 1500)); }
}

if (orden === 'modelos') {
  await llamar(`${BASE}/models`);
} else if (orden === 'validar' && archivo && modelo) {
  const cuerpo = { image: readFileSync(archivo).toString('base64'), modelKey: modelo };
  if (monto) cuerpo.expectedAmount = Number(monto);
  if (configId) cuerpo.configId = configId;
  await llamar(`${BASE}/validate`, { method: 'POST', body: JSON.stringify(cuerpo) });
} else {
  console.error('Uso: modelos | validar <archivo> <modelKey> [monto] [configId]');
  process.exit(1);
}
