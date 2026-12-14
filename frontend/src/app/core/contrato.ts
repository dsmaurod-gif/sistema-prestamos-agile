// Tipos de docs/CONTRATO_API.md. Si cambia una función SQL, se corrige aquí y en su servicio.

/** ASESOR_SEDE: asesor de una sucursal (solo su sede). ASESOR_GENERAL y ADMIN: todas las sedes. */
export type Rol = 'ASESOR_SEDE' | 'ASESOR_GENERAL' | 'ADMIN';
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
  /** true = nombres y apellidos traídos de RENIEC (quedan bloqueados). */
  p_verificado?: boolean;
  p_ruc?: string | null;
  p_razon_social?: string | null;
}

/** Edge Function consultar-dni (RENIEC). */
export type RespuestaConsultaDni = { existe: true; nombres: string; apellidos: string } | { existe: false };

/** Edge Function consultar-ruc (SUNAT). */
export type RespuestaConsultaRuc =
  | { existe: true; ruc: string; razon_social: string; estado: string; condicion: string }
  | { existe: false };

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
  /** Fecha del voucher (Yape o transferencia hechos antes de registrar el pago); sql/16_pago_con_voucher.sql. */
  p_fecha_operacion?: FechaISO | null;
  /** N.° de operación del voucher. */
  p_referencia?: string | null;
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
  /** N.° de operación del voucher; solo en pagos registrados con la fecha de su voucher. */
  referencia?: string | null;
  /** Si el pago viene de una transferencia confirmada (sql/18): su canal y el tipo de su voucher. */
  transferencia?: { id: Uuid; canal: CanalTransferencia; estado: EstadoTransferencia; voucher_mime: string; verificado_ia?: boolean | null } | null;
  /** Solo lo trae fn_boleta (sql/15_boleta.sql): emisor y reparto tributario del pago. */
  boleta?: DatosBoleta;
}

export interface DatosBoleta {
  razon_social: string;
  nombre_comercial: string;
  ruc: string;
  direccion: string;
  serie: string;
  igv_porcentaje: number;
  op_gravada: number;
  igv: number;
  op_inafecta: number;
  importe_total: number;
}

/** Fila del historial de pagos de un préstamo (tabla pagos). */
export interface PagoHistorial {
  id: Uuid;
  numero: number;
  fecha: FechaISO;
  tipo: TipoPago;
  medio: MedioPago;
  monto: number;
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
  /** Mes a consultar ('AAAA-MM-DD', cualquier día del mes); sin valor, el mes actual. */
  p_mes?: string | null;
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

// ---------- Cobro con QR de Yape o con tarjeta (sql/13_cobros_yape.sql, sql/14_cobros_tarjeta.sql y Edge Functions) ----------

/** Medio de un cobro con QR: Yape, o tarjeta (se registra como Transferencia). */
export type MedioCobro = 'YAPE' | 'TRANSFERENCIA';

/** Lo que paga cada cuota que toca un pago (mora → interés → capital, la deuda más antigua primero). */
export interface DetallePagoCuota {
  numero: number;
  /** true si el pago deja la cuota pagada por completo (con su mora). */
  completa: boolean;
  mora: number;
  interes: number;
  capital: number;
}

/** De qué se compone un pago antes de hacerlo (sql/21_detalle_cobro.sql); lo calcula la base de datos. */
export interface DetallePago {
  mora: number;
  interes: number;
  capital: number;
  cuotas: DetallePagoCuota[];
}

/** Cobro recién creado: el QR lleva /pagar/{token}; el monto lo fijó el servidor. */
export interface CobroCreado {
  id: Uuid;
  numero: number;
  token: string;
  monto: number;
  vence_en: string;
  /** null en bases anteriores a sql/21. */
  detalle?: DetallePago | null;
}

/** Lo que ve el cliente al abrir el QR (sin sesión). */
export interface CobroPublico {
  id: Uuid;
  numero: number;
  monto: number;
  estado: 'PENDIENTE' | 'REGISTRADO' | 'CANCELADO' | 'EXPIRADO';
  vence_en: string;
  mp_payment_id: string | null;
  medio: MedioCobro;
  /** Lo que cubre este cobro; null en bases anteriores a sql/21. */
  detalle?: DetallePago | null;
}

/** Respuesta de la Edge Function estado-cobro (la consulta la pantalla del trabajador). */
export interface EstadoCobro {
  estado: 'PENDIENTE' | 'REGISTRADO' | 'CANCELADO' | 'EXPIRADO';
  pago_id?: Uuid;
  intento?: 'RECHAZADO' | 'EN_PROCESO';
  mensaje?: string;
}

/** Respuesta de la Edge Function pagar-cobro (la usa la página del cliente). */
export interface ResultadoPagoCobro {
  estado: 'APROBADO' | 'RECHAZADO' | 'EN_PROCESO';
  mensaje: string;
}

export interface PagarCobroParams {
  token: string;
  celular: string;
  otp: string;
  email: string;
}

/** Lo que entrega el formulario seguro de Mercado Pago: un token de un solo uso, nunca el número de la tarjeta. */
export interface PagarTarjetaParams {
  token: string;
  email: string;
  tarjeta: {
    token: string;
    payment_method_id: string;
    issuer_id?: string;
    identificacion_tipo?: string;
    identificacion_numero?: string;
  };
}

/** Llave pública de Mercado Pago (pública por diseño) y monto fijo para armar el formulario de tarjeta. */
export interface ConfiguracionPagoTarjeta {
  publicKey: string;
  monto: number;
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
  /** EXPERIMENTO (sql/28_igv_en_cuota.sql). */
  fn_igv_vigente: { params: Record<string, never>; respuesta: number };
  /** Solo ADMIN: fija la fecha simulada ('' = fecha real) y devuelve el valor guardado. */
  fn_fijar_fecha_referencia: { params: { p_fecha: string }; respuesta: string };
  fn_cuotas_prestamo: { params: { p_prestamo: Uuid }; respuesta: CuotaCalculada[] };
  /** Registra el pago (prelación: deuda más antigua primero) y devuelve el id del pago. */
  fn_registrar_pago: { params: RegistrarPagoParams; respuesta: Uuid };
  fn_comprobante: { params: { p_pago: Uuid }; respuesta: Comprobante };
  /** Boleta de demostración (sql/15_boleta.sql). La segunda la ve sin sesión quien pagó con QR. */
  fn_boleta: { params: { p_pago: Uuid }; respuesta: Comprobante };
  fn_cobro_boleta: { params: { p_token: string }; respuesta: Comprobante | null };
  fn_cartera_inicio: { params: CarteraParams; respuesta: FilaCartera[] };
  fn_buscar_prestamos: { params: BuscarPrestamosParams; respuesta: PrestamoHistorial[] };
  /** Crea un cobro con QR de Yape o de tarjeta (monto fijado por el servidor, vigencia de 15 minutos). */
  fn_crear_cobro: { params: { p_prestamo: Uuid; p_monto: number; p_medio?: MedioCobro }; respuesta: CobroCreado[] };
  /** Lo que ve el cliente por el token del QR; sin sesión. */
  fn_cobro_publico: { params: { p_token: string }; respuesta: CobroPublico[] };
  fn_cobro_cancelar: { params: { p_cobro: Uuid }; respuesta: null };
  /** Cómo se repartiría un monto entre mora, interés y capital (solo lectura; sql/21_detalle_cobro.sql). */
  fn_detalle_pago: { params: { p_prestamo: Uuid; p_monto: number }; respuesta: DetallePago | null };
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
  /** true = nombres y apellidos de RENIEC, bloqueados. */
  nombre_verificado: boolean;
  ruc: string | null;
  razon_social: string | null;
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
  /** EXPERIMENTO (sql/28): IGV cobrado sobre el interés de cada cuota; 0 o ausente = sin IGV en la cuota. */
  igv_tasa?: number;
  fecha_desembolso: FechaISO;
  estado: EstadoPrestamo;
}

export interface PrestamoConCuotas extends Prestamo {
  cuotas: Cuota[];
}

export interface PrestamoDetalle extends PrestamoConCuotas {
  clientes: Cliente;
}

export interface Parametro {
  clave: string;
  valor: string;
  nota: string | null;
}

/** Transferencia o depósito en agente: se registra como pago con su voucher (sql/18 a 20). */
export type CanalTransferencia = 'AGENTE' | 'APP_BANCO' | 'OTRO';
export type EstadoTransferencia = 'PENDIENTE' | 'REALIZADO' | 'RECHAZADO';

/** VERIFICADO: todo coincide. REVISAR: hay diferencias o algo no se pudo comprobar. SIN_VERIFICAR: no se pudo leer. */
export type VeredictoIA = 'VERIFICADO' | 'REVISAR' | 'SIN_VERIFICAR';

/** Respuesta de la Edge Function verificar-voucher: se pide ANTES de registrar la transferencia. */
export interface ResultadoVerificacion {
  verificacion_id: Uuid;
  veredicto: VeredictoIA;
  motivos: string[];
  /** Lo que la IA leyó del voucher. */
  leido: { monto?: number | null; fecha?: string | null; numero_operacion?: string | null; destinatario?: string | null } | null;
}

/** fn_config_lectura_ia: si la IA debe verificar el voucher antes de registrar la transferencia. */
export interface ConfigLecturaIA {
  activa: boolean;
}
