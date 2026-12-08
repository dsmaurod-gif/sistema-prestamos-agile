// Ejecuta un script de npm con PRUEBAS_DESTINO=supabase (funciona igual en Windows y en Linux/macOS).
// Uso: node scripts/con-supabase.mjs test:api
import { spawnSync } from 'node:child_process';

const [script, ...resto] = process.argv.slice(2);
const comando = ['npm run', script, ...(resto.length ? ['--', ...resto] : [])].join(' ');
const r = spawnSync(comando, {
  stdio: 'inherit',
  shell: true,
  env: { ...process.env, PRUEBAS_DESTINO: 'supabase' },
});
process.exit(r.status ?? 1);
