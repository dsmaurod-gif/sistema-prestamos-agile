// Tipos de docs/CONTRATO_API.md. Si cambia una función SQL, se corrige aquí y en su servicio.

export type Rol = 'TRABAJADOR' | 'ASESOR' | 'ADMIN';
export type EstadoCliente = 'AL_DIA' | 'MOROSO' | 'EXTRAJUDICIAL';
export type EstadoPrestamo = 'VIGENTE' | 'CANCELADO';
export type EstadoCuota = 'PENDIENTE' | 'PAGADA' | 'VENCIDA';

/** Fecha 'AAAA-MM-DD' tal como la envía y recibe la base de datos. */
export type FechaISO = string;
export type Uuid = string;

// ---------- Funciones (RPC) ----------

export interface RegistrarClienteParams {
  p_dni: string;
  p_nombres: string;
  p_apellidos: string;
  p_telefono: string;
  p_direccion: string | null;
  p_dni_caducidad: FechaISO;
}

export interface EvaluarPrestamoParams {
  p_cliente: Uuid;
  p_monto: number;
  p_plazo: number;
  /** Puede ser un día pasado; nunca futuro. Sin valor = fecha del sistema. */
  p_fecha_desembolso?: FechaISO | null;
}

export interface EvaluacionPrestamo {
  aprobable: boolean;
  motivos: string[];
  estado_cliente: EstadoCliente;
  capital_vigente: number;
  disponible: number;
  monto_maximo: number;
  primera_cuota: number | null;
  total_a_pagar: number | null;
  total_intereses: number | null;
  primer_vencimiento: FechaISO | null;
}

export interface AprobarPrestamoParams {
  p_cliente: Uuid;
  p_monto: number;
  p_plazo: number;
  p_cliente_conforme: boolean;
  p_fecha_desembolso?: FechaISO | null;
}

export interface ClienteParams {
  p_cliente: Uuid;
}

export interface DeudaCliente {
  cuotas_vencidas: number;
  deuda_vencida: number;
  mora: number;
  total_a_regularizar: number;
  dias_atraso: number;
  vencimiento_mas_antiguo: FechaISO | null;
}

export interface ActualizarEstadosParams {
  p_cliente: Uuid | null;
}

export type MedioPago = 'EFECTIVO' | 'YAPE' | 'TRANSFERENCIA';
export type TipoPago = 'PAGO_TOTAL' | 'AMORTIZACION';

export interface RegistrarPagoParams {
  p_prestamo: Uuid;
  p_monto: number;
  p_medio: MedioPago;
}

/** Cuota con su mora y lo que falta pagar, calculados a la fecha del sistema (fn_cuotas_prestamo). */
export interface CuotaCalculada {
  id: Uuid;
  numero: number;
  fecha_vencimiento: FechaISO;
  cuota: number;
  estado: EstadoCuota;
  pagado: number;
  saldo_cuota: number;
  mora: number;
  mora_pendiente: number;
  total_pendiente: number;
  dias_atraso: number;
  mora_congelada_hasta: FechaISO | null;
}

/** Comprobante de pago (fn_comprobante). */
export interface Comprobante {
  id: Uuid;
  numero: number;
  fecha: FechaISO;
  registrado_en: string;
  sede: string;
  trabajador: string;
  cliente: { nombres: string; apellidos: string; dni: string };
  prestamo: { id: Uuid; monto: number; plazo_meses: number; fecha_desembolso: FechaISO };
  tipo: TipoPago;
  medio: MedioPago;
  monto: number;
  capital: number;
  interes: number;
  mora: number;
  saldo_pendiente: number;
  cancelado: boolean;
  cuotas: { numero: number; capital: number; interes: number; mora: number }[];
}

export type ColorCartera = 'ROJO' | 'AMARILLO' | 'VERDE' | 'NEUTRO';

/** Fila de la pantalla principal (fn_cartera_inicio). */
export interface FilaCartera {
  bloque: 'MES' | 'MOROSO';
  color: ColorCartera;
  prestamo_id: Uuid;
  cliente_id: Uuid;
  dni: string;
  nombres: string;
  apellidos: string;
  sede_id: number;
  sede: string;
  cuota_numero: number;
  fecha_vencimiento: FechaISO;
  dias_atraso: number;
  monto_exigible: number;
}

export interface CarteraParams {
  p_sede?: number | null;
  p_todas?: boolean;
}

export type EstadoCartera = 'VIGENTE' | 'MOROSO' | 'PAGADO' | 'JUDICIAL';

export interface BuscarPrestamosParams {
  p_cliente?: Uuid | null;
  p_estado?: EstadoCartera | null;
  p_sede?: number | null;
  p_tipo_fecha?: 'DESEMBOLSO' | 'VENCIMIENTO';
  p_desde?: FechaISO | null;
  p_hasta?: FechaISO | null;
  p_limite?: number;
}

/** Fila del historial /prestamos (fn_buscar_prestamos). */
export interface PrestamoHistorial {
  id: Uuid;
  cliente_id: Uuid;
  dni: string;
  nombres: string;
  apellidos: string;
  sede_id: number;
  sede: string;
  monto: number;
  plazo_meses: number;
  fecha_desembolso: FechaISO;
  estado: EstadoCartera;
}

/** Cada función del contrato con sus parámetros y su respuesta. */
export interface FuncionesRpc {
  fn_registrar_cliente: { params: RegistrarClienteParams; respuesta: Uuid };
  fn_evaluar_prestamo: { params: EvaluarPrestamoParams; respuesta: EvaluacionPrestamo };
  fn_aprobar_prestamo: { params: AprobarPrestamoParams; respuesta: Uuid };
  fn_deuda_cliente: { params: ClienteParams; respuesta: DeudaCliente[] };
  fn_actualizar_estados: { params: ActualizarEstadosParams; respuesta: null };
  fn_capital_vigente: { params: ClienteParams; respuesta: number };
  /** Fecha operativa del sistema (America/Lima o la fecha simulada). */
  fn_fecha_hoy: { params: Record<string, never>; respuesta: FechaISO };
  /** Solo ADMIN: fija la fecha simulada ('' = fecha real) y devuelve el valor guardado. */
  fn_fijar_fecha_referencia: { params: { p_fecha: string }; respuesta: string };
  fn_cuotas_prestamo: { params: { p_prestamo: Uuid }; respuesta: CuotaCalculada[] };
  /** Registra el pago (prelación: deuda más antigua primero) y devuelve el id del pago. */
  fn_registrar_pago: { params: RegistrarPagoParams; respuesta: Uuid };
  fn_comprobante: { params: { p_pago: Uuid }; respuesta: Comprobante };
  fn_cartera_inicio: { params: CarteraParams; respuesta: FilaCartera[] };
  fn_buscar_prestamos: { params: BuscarPrestamosParams; respuesta: PrestamoHistorial[] };
}

// ---------- Tablas (solo lectura, salvo parametros en modo demo) ----------

export interface Sede {
  id: number;
  nombre: string;
  ciudad: string;
}

export interface TrabajadorSesion {
  id: Uuid;
  nombre: string;
  rol: Rol;
  sede_id: number;
  sedes: Pick<Sede, 'nombre'> | null;
}

export interface Cliente {
  id: Uuid;
  dni: string;
  dni_caducidad: FechaISO;
  nombres: string;
  apellidos: string;
  telefono: string;
  direccion: string | null;
  estado: EstadoCliente;
  fecha_moroso: FechaISO | null;
  fecha_extrajudicial: FechaISO | null;
  sede_registro_id: number;
}

export interface Cuota {
  id: Uuid;
  prestamo_id: Uuid;
  numero: number;
  fecha_vencimiento: FechaISO;
  cuota: number;
  capital: number;
  interes: number;
  saldo: number;
  estado: EstadoCuota;
  fecha_pago: FechaISO | null;
}

export interface Prestamo {
  id: Uuid;
  cliente_id: Uuid;
  sede_id: number;
  trabajador_id: Uuid;
  monto: number;
  plazo_meses: number;
  tea: number;
  fecha_desembolso: FechaISO;
  estado: EstadoPrestamo;
}

export interface PrestamoConCuotas extends Prestamo {
  cuotas: Cuota[];
}

export interface PrestamoDetalle extends PrestamoConCuotas {
  clientes: Cliente;
}

/** Préstamo con su cliente y la sede, para el listado (HU-10). */
export interface PrestamoListado extends Prestamo {
  clientes: Cliente;
  sedes: Pick<Sede, 'nombre'> | null;
}

export interface Parametro {
  clave: string;
  valor: string;
  nota: string | null;
}
