// Consulta de DNI (RENIEC) y RUC (SUNAT) vía decolecta. El token vive solo como secret PERU_API_TOKEN.
// Sin Deno ni red: el proveedor se inyecta, así la lógica se prueba con respuestas simuladas.

const URL_DNI = 'https://api.decolecta.com/v1/reniec/dni';
const URL_RUC = 'https://api.decolecta.com/v1/sunat/ruc';
const ESPERA_MS = 8000;

export class ErrorIdentidad extends Error {
  constructor(mensaje: string, readonly estadoHttp = 400) {
    super(mensaje);
  }
}

export interface DependenciasIdentidad {
  fetch: typeof fetch;
  token: string | undefined;
  esperaMs?: number;
}

export type RespuestaDni = { existe: true; nombres: string; apellidos: string } | { existe: false };
export type RespuestaRuc =
  | { existe: true; ruc: string; razon_social: string; estado: string; condicion: string }
  | { existe: false };

const texto = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
const mayusculas = (...partes: unknown[]): string => texto(partes.map(texto).join(' ')).toUpperCase();

/** GET al proveedor. 400/404/422 = el documento no existe; cualquier otro fallo = servicio no disponible (502). */
async function consultar(url: string, numero: string, nombre: string, d: DependenciasIdentidad): Promise<Record<string, unknown> | null> {
  if (!d.token) {
    console.error(`${nombre}: falta el secret PERU_API_TOKEN`);
    throw new ErrorIdentidad(`Servicio de consulta de ${nombre} no disponible`, 502);
  }
  const control = new AbortController();
  const reloj = setTimeout(() => control.abort(), d.esperaMs ?? ESPERA_MS);
  try {
    const r = await d.fetch(`${url}?numero=${numero}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${d.token}`, 'Content-Type': 'application/json' },
      signal: control.signal,
    });
    if ([400, 404, 422].includes(r.status)) return null;
    if (!r.ok) {
      console.error(`${nombre}: el proveedor respondió ${r.status}`);
      throw new ErrorIdentidad(`Servicio de consulta de ${nombre} no disponible`, 502);
    }
    return (await r.json()) as Record<string, unknown>;
  } catch (e) {
    if (e instanceof ErrorIdentidad) throw e;
    console.error(`${nombre}: ${e instanceof DOMException ? e.name : 'error de red'}`);
    throw new ErrorIdentidad(`Servicio de consulta de ${nombre} no disponible`, 502);
  } finally {
    clearTimeout(reloj);
  }
}

export async function consultarDni(cuerpo: Record<string, unknown>, d: DependenciasIdentidad): Promise<RespuestaDni> {
  const dni = cuerpo['dni'];
  if (typeof dni !== 'string' || !/^\d{8}$/.test(dni)) throw new ErrorIdentidad('El DNI debe tener exactamente 8 dígitos numéricos.');
  const datos = await consultar(URL_DNI, dni, 'DNI', d);
  const nombres = mayusculas(datos?.['first_name']);
  const apellidos = mayusculas(datos?.['first_last_name'], datos?.['second_last_name']);
  return nombres && apellidos ? { existe: true, nombres, apellidos } : { existe: false };
}

export async function consultarRuc(cuerpo: Record<string, unknown>, d: DependenciasIdentidad): Promise<RespuestaRuc> {
  const ruc = cuerpo['ruc'];
  if (typeof ruc !== 'string' || !/^\d{11}$/.test(ruc)) throw new ErrorIdentidad('El RUC debe tener exactamente 11 dígitos numéricos.');
  const datos = await consultar(URL_RUC, ruc, 'RUC', d);
  const razon = texto(datos?.['razon_social']);
  if (!razon) return { existe: false };
  return { existe: true, ruc, razon_social: razon, estado: texto(datos?.['estado']), condicion: texto(datos?.['condicion']) };
}
