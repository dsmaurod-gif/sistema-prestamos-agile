import {
  errorDni,
  errorRuc,
  limpiarBusquedaCliente,
  limpiarOperacion,
  errorTelefono,
  limpiarMonto,
  limpiarNombre,
  limpiarTelefono,
  limpiarTexto,
  sinTildes,
  soloDigitos,
} from './validaciones';

describe('validaciones de formularios', () => {
  it('soloDigitos deja dígitos y corta al largo', () => {
    expect(soloDigitos('7a0-00 0001x9', 8)).toBe('70000001');
  });

  it('limpiarTelefono descarta el prefijo +51', () => {
    expect(limpiarTelefono('+51 987 654 321')).toBe('987654321');
  });

  it('limpiarNombre quita números y espacios dobles', () => {
    expect(limpiarNombre('  José  Ñ2uñez')).toBe('José Ñuñez');
  });

  it('limpiarTexto conserva la "s" inicial y quita espacios y controles del inicio', () => {
    expect(limpiarTexto('San Martín 123', 100)).toBe('San Martín 123');
    expect(limpiarTexto('santa rosa 5', 100)).toBe('santa rosa 5');
    expect(limpiarTexto('  \tsector 4', 100)).toBe('sector 4');
  });

  it('limpiarMonto admite montos pequeños con dos decimales y la coma como punto', () => {
    expect(limpiarMonto('0,5')).toBe('0.5');
    expect(limpiarMonto('0.019')).toBe('0.01');
    expect(limpiarMonto('12a3.4.5')).toBe('123.45');
  });

  it('limpiarBusquedaCliente: sin guiones ni símbolos; documento solo dígitos; nombre solo letras', () => {
    expect(limpiarBusquedaCliente('-------')).toBe('');
    expect(limpiarBusquedaCliente("o'brien-ñ.")).toBe('obrienñ');
    expect(limpiarBusquedaCliente('Ana  María!#')).toBe('Ana María');
    expect(limpiarBusquedaCliente('45a-67 8912')).toBe('45678912');
    expect(limpiarBusquedaCliente('20601030013999')).toBe('20601030013');
    expect(limpiarBusquedaCliente('Pérez 99')).toBe('Pérez ');
  });

  it('limpiarOperacion', () => {
    expect(limpiarOperacion(' 48-29 17_36! ')).toBe('48291736');
    expect(limpiarOperacion('a'.repeat(60))).toHaveLength(40);
  });

  it('errorRuc', () => {
    expect(errorRuc('')).toBeNull();
    expect(errorRuc('30')).toMatch(/10 o 20/);
    expect(errorRuc('2060')).toMatch(/11 dígitos/);
    expect(errorRuc('20601030013')).toBeNull();
  });

  it('errorDni y errorTelefono', () => {
    expect(errorDni('1234')).toMatch(/8 dígitos/);
    expect(errorDni('12345678')).toBeNull();
    expect(errorTelefono('812345678')).toMatch(/empezar con 9/);
    expect(errorTelefono('912345678')).toBeNull();
  });

  it('sinTildes quita tildes y diéresis pero conserva la ñ', () => {
    expect(sinTildes('Sebastián Güémez')).toBe('Sebastian Guemez');
    expect(sinTildes('PEÑA Muñoz')).toBe('PEÑA Muñoz');
  });
});
