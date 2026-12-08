// Arranca el despliegue local (npm run local) antes de las pruebas de API y lo detiene al final.
// Con PRUEBAS_DESTINO=supabase no arranca nada: se usa el Supabase de Docker.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { ES_SUPABASE } from '../destino.mjs';

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

export default async function setup() {
  if (ES_SUPABASE) return undefined; // el Supabase de Docker ya está en marcha y preparado
  const proceso = spawn(process.execPath, [join(RAIZ, 'scripts', 'local', 'entorno-local.mjs')], { stdio: ['ignore', 'pipe', 'inherit', 'ipc'] });
  await new Promise((ok, falla) => {
    const limite = setTimeout(() => falla(new Error('El entorno local no arrancó a tiempo')), 180_000);
    proceso.stdout.on('data', (d) => {
      if (String(d).includes('[entorno-local] listo')) {
        clearTimeout(limite);
        ok();
      }
    });
    proceso.on('exit', (c) => falla(new Error(`El entorno local terminó con código ${c}`)));
  });
  return () =>
    new Promise((ok) => {
      proceso.on('exit', ok);
      proceso.send('detener');
      setTimeout(ok, 15_000);
    });
}
